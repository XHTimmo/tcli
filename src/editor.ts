import { splitter } from "./splitter";
import { base as fileName, displayPath } from "./paths";
import { shortcutLabel } from "./settings";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Text } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { languages } from "@codemirror/language-data";
import { oneDark } from "@codemirror/theme-one-dark";

export { fileName };

export interface FileDocument {
  path: string; kind: "text" | "image" | "pdf"; content: string; revision: string; format: string;
}
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = "") => {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
};

export class FileEditor {
  readonly el = element("div", "pane file-pane hidden");
  readonly path: string;
  private doc: FileDocument;
  private view?: EditorView;
  private pdf?: import("./pdf-reader").PdfReader;
  private savedDoc?: Text;
  private saveTarget?: Text;
  private language = new Compartment();
  private editable = new Compartment();
  private saveButton = element("button", "", "保存");
  private reloadButton = element("button", "", "重新读取");
  private status = element("span", "editor-status");
  private position = element("span", "editor-position");
  private message = element("div", "editor-message");
  private body = element("div", "editor-body");
  private modes = element("div", "md-modes");
  private mode: "编辑" | "分屏" | "预览" = "编辑";
  private preview = element("article", "md-preview");
  private previewTimer?: number;
  private saving: Promise<boolean> | null = null;
  private loading = false;
  private disposed = false;
  private updateShortcutHint = () => {
    this.saveButton.title = `保存${shortcutLabel("saveFile") ? ` (${shortcutLabel("saveFile")})` : ""}`;
  };

  constructor(doc: FileDocument, private changed: () => void, private remote?: string) {
    this.doc = doc;
    this.el.tabIndex = -1;
    this.path = doc.path;
    const toolbar = element("div", "editor-toolbar");
    const path = element("span", "editor-path", displayPath(doc.path));
    path.title = displayPath(doc.path);
    this.saveButton.title = "保存";
    this.saveButton.onclick = () => void this.save();
    this.reloadButton.onclick = () => void this.reload();
    const revealButton = element("button", "", "资源管理器");
    revealButton.title = "在系统资源管理器中显示此文件";
    revealButton.onclick = async () => {
      try { await invoke("open_in_explorer", { path: this.path }); }
      catch (error) { this.notify(`无法打开资源管理器：${error}`, true); }
    };
    revealButton.hidden = !!remote;
    for (const mode of ["编辑", "分屏", "预览"] as const) {
      const button = element("button", "", mode);
      button.onclick = () => { this.mode = mode; this.applyMode(); this.focus(); };
      this.modes.append(button);
    }
    this.preview.tabIndex = 0;
    this.preview.setAttribute("aria-label", "Markdown 预览");
    this.preview.onclick = event => {
      const url = (event.target as Element).closest<HTMLButtonElement>("button[data-url]")?.dataset.url;
      if (url) void invoke("open_web_url", { url }).catch(error => this.notify(`无法打开链接：${error}`, true));
    };
    toolbar.append(path, this.modes, revealButton, this.reloadButton, this.saveButton);
    this.message.setAttribute("role", "status");
    this.message.hidden = true;
    const footer = element("div", "editor-footer");
    footer.append(this.status, this.position);
    this.el.append(toolbar, this.message, this.body, footer);
    this.mount();
    window.addEventListener("shortcuts-changed", this.updateShortcutHint);
  }

  get dirty() { return !!this.view && !this.savedDoc?.eq(this.view.state.doc); }
  get busy() { return !!this.saving || this.loading; }

  private notify(message = "", error = false) {
    this.message.textContent = message;
    this.message.hidden = !message;
    this.message.classList.toggle("error", error);
  }

  private update() {
    this.saveButton.hidden = this.doc.kind !== "text";
    this.updateShortcutHint();
    const dirty = this.dirty;
    this.saveButton.disabled = this.loading || !this.view || (this.saveTarget?.eq(this.view.state.doc) ?? !dirty);
    this.saveButton.textContent = this.saving ? (this.saveButton.disabled ? "保存中…" : "保存新修改") : "保存";
    this.reloadButton.disabled = this.busy;
    this.reloadButton.textContent = this.loading ? "读取中…" : "重新读取";
    this.status.textContent = `${this.doc.format}${dirty ? " · 未保存" : ""}`;
    this.updatePosition();
    this.changed();
  }

  private updatePosition() {
    if (this.view) {
      const pos = this.view.state.selection.main.head;
      const line = this.view.state.doc.lineAt(pos);
      this.position.textContent = `行 ${line.number}，列 ${pos - line.from + 1}`;
    }
  }

  private applyMode() {
    clearTimeout(this.previewTimer);
    for (const button of this.modes.children) {
      button.setAttribute("aria-pressed", String(button.textContent === this.mode));
    }
    this.body.classList.toggle("md-split", this.mode === "分屏");
    this.body.classList.toggle("md-only", this.mode === "预览");
    this.preview.hidden = this.mode === "编辑";
    if (!this.preview.hidden) void this.renderPreview();
  }

  private async renderPreview() {
    const view = this.view;
    if (!view || this.preview.hidden || this.disposed) return;
    try {
      const { renderMarkdown } = await import("./markdown");
      if (this.disposed || this.view !== view || this.preview.hidden) return;
      this.preview.innerHTML = renderMarkdown(view.state.doc.toString());
    } catch (error) {
      this.preview.textContent = `Markdown 预览失败：${error}`;
    }
  }

  private mount() {
    clearTimeout(this.previewTimer);
    this.modes.hidden = this.doc.kind !== "text" || !/\.(md|markdown|mdown|mkd)$/i.test(this.path);
    this.body.classList.remove("md-split", "md-only");
    this.view?.destroy();
    this.view = undefined;
    this.pdf?.dispose();
    this.pdf = undefined;
    this.body.replaceChildren();
    this.position.textContent = "";
    if (this.doc.kind === "pdf") {
      const doc = this.doc;
      void import("./pdf-reader").then(({ PdfReader }) => {
        if (!this.disposed && this.doc === doc) this.pdf = new PdfReader(this.body, doc.path, this.remote);
      }).catch(error => {
        if (!this.disposed && this.doc === doc) this.notify(`无法加载 PDF 阅读器：${error}`, true);
      });
    } else if (this.doc.kind === "image") {
      const image = element("img", "file-image");
      image.alt = fileName(this.path);
      image.onload = () => { this.position.textContent = `${image.naturalWidth} × ${image.naturalHeight}`; };
      image.onerror = () => this.notify("图片无法解码，文件可能损坏或格式不受支持。", true);
      image.src = this.doc.content;
      this.body.append(image);
    } else {
      this.view = new EditorView({
        parent: this.body,
        state: EditorState.create({
          doc: this.doc.content,
          extensions: [
            basicSetup, oneDark, this.language.of([]),
            this.editable.of([]),
            EditorView.contentAttributes.of({ "aria-label": `编辑 ${fileName(this.path)}` }),
            keymap.of([indentWithTab]),
            EditorView.updateListener.of(update => {
              if (update.docChanged) {
                this.notify();
                if (!this.modes.hidden && !this.preview.hidden) {
                  clearTimeout(this.previewTimer);
                  this.previewTimer = window.setTimeout(() => void this.renderPreview(), 160);
                }
                this.update();
              } else if (update.selectionSet) this.updatePosition();
            }),
          ],
        }),
      });
      if (!this.modes.hidden) {
        const divider = splitter({ key: "markdown", label: "Markdown 编辑区宽度", min: 15, max: 85 });
        this.body.append(divider, this.preview);
        this.applyMode();
      }
      const view = this.view;
      const language = languages.find(lang => lang.filename?.test(fileName(this.path)))
        || languages.find(lang => lang.extensions.includes(fileName(this.path).split(".").pop()?.toLowerCase() || ""));
      if (language) void language.load().then(support => {
        if (!this.disposed && this.view === view) view.dispatch({ effects: this.language.reconfigure(support) });
      }).catch(() => { /* Plain text editing remains available if a language cannot load. */ });
    }
    this.savedDoc = this.view?.state.doc;
    this.update();
  }

  focus() {
    if (!this.modes.hidden && this.mode === "预览") this.preview.focus();
    else if (this.view) { this.view.requestMeasure(); this.view.focus(); }
    else this.el.focus();
  }

  async save(): Promise<boolean> {
    if (this.loading || this.disposed) return false;
    if (!this.view || (!this.saving && !this.dirty)) return true;
    // CodeMirror documents are immutable. Only save snapshots explicitly requested by the user.
    this.saveTarget = this.view.state.doc;
    if (this.saving) { this.update(); return this.saving; }
    this.saving = this.writeChanges();
    this.update();
    try { return await this.saving; }
    finally { this.saving = null; this.saveTarget = undefined; this.update(); }
  }

  private async writeChanges() {
    try {
      while (this.saveTarget && !this.savedDoc?.eq(this.saveTarget)) {
        const target = this.saveTarget;
        this.doc.revision = await invoke<string>(this.remote ? "remote_save" : "save_file", {
          remote: this.remote, path: this.path, content: target.toString(), revision: this.doc.revision,
        });
        this.savedDoc = target;
      }
      this.notify(this.dirty ? "上次修改已保存，之后的更改尚未保存。" : "已保存");
      return !this.dirty;
    } catch (error) {
      this.notify(`保存失败：${error}`, true);
      return false;
    }
  }

  private async reload() {
    if (this.busy) return;
    if (this.dirty && !(await ask("重新读取会丢弃此文件未保存的修改，继续？", { title: fileName(this.path), kind: "warning" }))) return;
    if (this.disposed || this.busy) return;
    this.loading = true;
    this.view?.dispatch({ effects: this.editable.reconfigure([EditorState.readOnly.of(true), EditorView.editable.of(false)]) });
    this.update();
    try {
      const doc = await invoke<FileDocument>(this.remote ? "remote_read" : "read_file", { remote: this.remote, path: this.path });
      if (this.disposed) return;
      this.doc = doc;
      this.mount();
      this.notify("已重新读取");
    } catch (error) { this.notify(`读取失败：${error}`, true); }
    finally {
      this.loading = false;
      if (!this.disposed) {
        this.view?.dispatch({ effects: this.editable.reconfigure([]) });
        this.update();
      }
    }
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.previewTimer);
    window.removeEventListener("shortcuts-changed", this.updateShortcutHint);
    this.view?.destroy();
    this.pdf?.dispose();
    this.el.remove();
  }
}

/** Resolve unsaved edits before a tab, project, window, or update closes the editors. */
export async function confirmClose(editors: FileEditor[]): Promise<boolean> {
  if (editors.some(editor => editor.busy)) return false;
  const dirty = editors.filter(editor => editor.dirty);
  if (!dirty.length) return true;
  const dialog = element("dialog", "save-dialog");
  const heading = element("h3", "", "保存文件修改？");
  const description = element("p", "", `${dirty.map(editor => fileName(editor.path)).join("、")} 有未保存的修改。`);
  const error = element("p", "error");
  const buttons = element("div", "dialog-actions");
  const cancel = element("button", "", "取消");
  const discard = element("button", "", "不保存");
  const save = element("button", "primary", "全部保存");
  buttons.append(cancel, discard, save);
  dialog.append(heading, description, error, buttons);
  document.body.append(dialog);
  return new Promise(resolve => {
    const finish = (result: boolean) => { dialog.close(); dialog.remove(); resolve(result); };
    cancel.onclick = () => finish(false);
    discard.onclick = () => finish(true);
    dialog.oncancel = event => { event.preventDefault(); if (!save.disabled) finish(false); };
    save.onclick = async () => {
      save.disabled = discard.disabled = cancel.disabled = true;
      for (const editor of dirty) {
        if (!(await editor.save())) {
          error.textContent = `无法保存 ${fileName(editor.path)}。请取消关闭，并查看编辑器中的错误提示。`;
          save.disabled = discard.disabled = cancel.disabled = false;
          return;
        }
      }
      finish(true);
    };
    dialog.showModal();
    save.focus();
  });
}
