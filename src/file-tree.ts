import type { Entry } from "./file-list";
import { join } from "./paths";
import { invoke } from "@tauri-apps/api/core";

interface Node extends Entry { path: string; parent?: Node; children?: Node[]; loading?: boolean }

export class FileTree {
  private roots: Node[] = [];
  private nodes = new Map<string, Node>();
  private disposed = false;
  private filter = "";
  private selected = "";
  private revealed = new Set<string>();
  private filterToggles = new Map<string, boolean>();

  constructor(
    private host: HTMLElement,
    private expanded: Set<string>,
    private open: (path: string, alt: boolean) => void,
    private error: (message: string) => void,
    private remote?: string,
  ) {}

  dispose() { this.disposed = true; }
  isExpanded(path: string) {
    return this.filterToggles.get(path) ?? (this.revealed.has(path) || this.expanded.has(path));
  }
  async load(path: string) {
    this.roots = await this.read(path);
    if (this.disposed) return;
    this.render();
    await this.restore(this.roots);
  }
  private async read(path: string, parent?: Node): Promise<Node[]> {
    const entries = await invoke<Entry[]>(this.remote ? "remote_list" : "list_dir", { remote: this.remote, path });
    if (this.disposed) return [];
    return entries.map(entry => {
      const node = { ...entry, path: join(path, entry.name), parent };
      this.nodes.set(node.path, node);
      return node;
    });
  }
  private async restore(nodes: Node[]) {
    for (const node of nodes) {
      if (this.disposed) return;
      if (node.dir && !node.children && this.expanded.has(node.path)) await this.expand(node);
    }
  }
  private async expand(node: Node) {
    if (node.loading) { this.render(); return; }
    if (node.children) { this.render(); await this.restore(node.children); return; }
    node.loading = true;
    this.render();
    try {
      node.children = await this.read(node.path, node);
      if (!this.disposed && this.isExpanded(node.path)) await this.restore(node.children);
    } catch (error) {
      if (this.disposed) return;
      this.expanded.delete(node.path);
      this.filterToggles.delete(node.path);
      this.error(`无法读取 ${node.name}：${error}`);
    } finally {
      node.loading = false;
      if (!this.disposed) this.render();
    }
  }
  async toggle(path: string) {
    const node = this.nodes.get(path);
    if (!node?.dir) return;
    this.selected = path;
    const expand = !this.isExpanded(path);
    if (this.filter) this.filterToggles.set(path, expand);
    else if (expand) this.expanded.add(path);
    else this.expanded.delete(path);
    if (expand) await this.expand(node);
    else this.render();
  }
  setFilter(value: string) {
    this.filter = value.trim().toLowerCase();
    this.filterToggles.clear();
    this.render();
  }
  private render() {
    if (this.disposed) return;
    const focusPath = this.host.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.path : undefined;
    // Reveal ancestors of loaded matches without changing the project's expansion state.
    this.revealed.clear();
    const matches = new Set<Node>();
    if (this.filter) {
      for (const node of this.nodes.values()) {
        if (!node.name.toLowerCase().includes(this.filter)) continue;
        matches.add(node);
        for (let parent = node.parent; parent && !this.revealed.has(parent.path); parent = parent.parent) {
          this.revealed.add(parent.path);
        }
      }
    }
    const rows: HTMLElement[] = [];
    const visit = (nodes: Node[], depth: number) => {
      const visible = this.filter ? nodes.filter(node => matches.has(node) || this.revealed.has(node.path)) : nodes;
      visible.forEach((node, index) => {
        const row = document.createElement("li");
        const expanded = this.isExpanded(node.path);
        row.className = `tree-row${node.dir ? " dir" : ""}${node.path === this.selected ? " sel" : ""}`;
        row.style.paddingLeft = `${8 + depth * 16}px`;
        row.dataset.path = node.path;
        if (node.parent) row.dataset.parent = node.parent.path;
        row.dataset.dir = String(node.dir);
        row.dataset.name = node.name.toLowerCase();
        row.setAttribute("role", "treeitem");
        row.setAttribute("aria-level", String(depth + 1));
        row.setAttribute("aria-posinset", String(index + 1));
        row.setAttribute("aria-setsize", String(visible.length));
        row.setAttribute("aria-selected", String(node.path === this.selected));
        if (node.dir) row.setAttribute("aria-expanded", String(expanded));
        if (node.loading) row.setAttribute("aria-busy", "true");
        row.tabIndex = -1;
        row.title = `${node.path}\n${node.dir ? "点击展开 / 折叠" : "点击打开"} · 右键操作 · Alt+点击插入路径`;
        const arrow = document.createElement("span");
        arrow.className = "tree-arrow";
        arrow.textContent = node.dir ? node.loading ? "⋯" : expanded ? "▾" : "▸" : "";
        arrow.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.className = "tree-name";
        label.textContent = node.name;
        row.append(arrow, label);
        const activate = (alt: boolean) => {
          this.selected = node.path;
          if (alt || !node.dir) { this.render(); this.open(node.path, alt); }
          else void this.toggle(node.path);
        };
        row.onclick = event => activate(event.altKey);
        row.onkeydown = event => {
          if (event.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(event.altKey); return; }
          let target: HTMLElement | undefined;
          const current = rows.indexOf(row);
          if (event.key === "ArrowDown") target = rows[current + 1];
          else if (event.key === "ArrowUp") target = rows[current - 1];
          else if (event.key === "Home") target = rows[0];
          else if (event.key === "End") target = rows.at(-1);
          else if (event.key === "ArrowRight") {
            if (node.dir && !expanded) void this.toggle(node.path);
            else if (rows[current + 1]?.dataset.parent === node.path) target = rows[current + 1];
          } else if (event.key === "ArrowLeft") {
            if (node.dir && expanded) void this.toggle(node.path);
            else target = rows.find(row => row.dataset.path === node.parent?.path);
          } else return;
          event.preventDefault();
          target?.focus();
        };
        rows.push(row);
        if (expanded && node.children) visit(node.children, depth + 1);
      });
    };
    visit(this.roots, 0);
    const active = rows.find(row => row.dataset.path === focusPath) || rows.find(row => row.dataset.path === this.selected) || rows[0];
    if (active) active.tabIndex = 0;
    this.host.replaceChildren(...rows);
    if (focusPath) active?.focus();
  }
}
