import { invoke } from "@tauri-apps/api/core";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;
const assets = new URL(`${import.meta.env.BASE_URL}pdf-assets/`, document.baseURI).href;

/** Render one page at a time so long documents don't allocate a canvas for every page. */
export class PdfReader {
  private document?: PDFDocumentProxy;
  private loading?: PDFDocumentLoadingTask;
  private rendering?: RenderTask;
  private generation = 0;
  private disposed = false;
  private page = 1;
  private pageInput = document.createElement("input");
  private pageCount = document.createElement("span");
  private zoom = document.createElement("select");
  private viewport = document.createElement("div");
  private status = document.createElement("div");
  private previous = document.createElement("button");
  private next = document.createElement("button");
  private observer: ResizeObserver;

  constructor(body: HTMLElement, path: string, private remote?: string) {
    const root = document.createElement("div");
    root.className = "pdf-reader";
    const toolbar = document.createElement("div");
    toolbar.className = "editor-toolbar pdf-controls";
    this.previous.textContent = "上一页";
    this.next.textContent = "下一页";
    this.previous.onclick = () => this.go(this.page - 1);
    this.next.onclick = () => this.go(this.page + 1);
    this.pageInput.type = "number";
    this.pageInput.min = "1";
    this.pageInput.setAttribute("aria-label", "PDF 页码");
    this.pageInput.onchange = () => this.go(this.pageInput.valueAsNumber);
    this.zoom.setAttribute("aria-label", "PDF 缩放");
    this.zoom.add(new Option("适合宽度", "fit"));
    for (const percent of [50, 75, 100, 125, 150, 200]) this.zoom.add(new Option(`${percent}%`, String(percent / 100)));
    this.zoom.onchange = () => void this.render();
    toolbar.append(this.previous, this.pageInput, this.pageCount, this.next, this.zoom);
    this.status.setAttribute("role", "status");
    this.status.textContent = "正在读取 PDF…";
    this.viewport.className = "pdf-viewport";
    root.append(toolbar, this.status, this.viewport);
    body.append(root);
    this.updateControls();
    let lastWidth = 0;
    this.observer = new ResizeObserver(() => {
      const width = this.viewport.clientWidth;
      if (width && width !== lastWidth) {
        lastWidth = width;
        void this.render();
      }
    });
    this.observer.observe(this.viewport);
    void this.open(path);
  }

  private async open(path: string) {
    try {
      const bytes = await invoke<ArrayBuffer>(this.remote ? "remote_pdf" : "read_pdf", { remote: this.remote, path });
      if (this.disposed) return;
      this.loading = getDocument({ data: new Uint8Array(bytes), cMapUrl: assets + "cmaps/", cMapPacked: true,
        standardFontDataUrl: assets + "standard_fonts/", wasmUrl: assets + "wasm/", iccUrl: assets + "iccs/" });
      const doc = await this.loading.promise;
      if (this.disposed) return;
      this.document = doc;
      this.updateControls();
      await this.render();
    } catch (error) {
      if (!this.disposed) this.status.textContent = `无法打开 PDF：${error}`;
    }
  }

  private updateControls() {
    const count = this.document?.numPages ?? 0;
    this.pageInput.disabled = this.zoom.disabled = !count;
    this.previous.disabled = this.page <= 1;
    this.next.disabled = this.page >= count;
    this.pageInput.max = String(count);
    this.pageInput.value = count ? String(this.page) : "";
    this.pageCount.textContent = `/ ${count}`;
  }

  private go(value: number) {
    if (!this.document) return;
    const page = Number.isInteger(value) ? Math.max(1, Math.min(value, this.document.numPages)) : this.page;
    const changed = this.page !== page;
    this.page = page;
    this.updateControls();
    if (changed) {
      this.viewport.scrollTo(0, 0);
      void this.render();
    }
  }

  private async render() {
    if (this.disposed || !this.document || !this.viewport.clientWidth) return;
    const generation = ++this.generation;
    this.rendering?.cancel();
    try {
      const page = await this.document.getPage(this.page);
      if (generation !== this.generation) return;
      const base = page.getViewport({ scale: 1 });
      const scale = this.zoom.value === "fit" ? this.viewport.clientWidth / base.width : Number(this.zoom.value) * 96 / 72;
      const view = page.getViewport({ scale });
      // Limit backing-store memory even for oversized engineering drawings.
      const density = Math.min(window.devicePixelRatio || 1, Math.sqrt(12_000_000 / (view.width * view.height)), 8192 / Math.max(view.width, view.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(view.width * density));
      canvas.height = Math.max(1, Math.floor(view.height * density));
      canvas.style.width = `${view.width}px`;
      canvas.style.height = `${view.height}px`;
      canvas.setAttribute("aria-label", `PDF 第 ${this.page} 页`);
      this.status.textContent = "正在绘制页面…";
      this.viewport.replaceChildren(canvas);
      this.rendering = page.render({ canvas, viewport: view, transform: [density, 0, 0, density, 0, 0] });
      await this.rendering.promise;
      if (generation === this.generation) this.status.textContent = "";
    } catch (error) {
      if (generation === this.generation) this.status.textContent = `页面显示失败：${error}`;
    }
  }

  dispose() {
    this.disposed = true;
    ++this.generation;
    this.observer.disconnect();
    this.rendering?.cancel();
    void this.loading?.destroy().catch(() => {});
  }
}
