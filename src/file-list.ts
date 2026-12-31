import { join, parent } from "./paths";

export interface Entry { name: string; dir: boolean }

export function renderList(host: HTMLElement, path: string, entries: Entry[],
    navigate: (path: string) => void, open: (path: string, alt: boolean) => void) {
  const rows = document.createDocumentFragment();
  const up = parent(path);
  if (up !== path) {
    const row = document.createElement("li");
    row.textContent = "..";
    row.className = "dir";
    row.title = `返回 ${up}`;
    row.dataset.path = up;
    row.dataset.dir = "true";
    row.onclick = () => navigate(up);
    rows.append(row);
  }
  for (const { name, dir } of entries) {
    const row = document.createElement("li");
    const target = join(path, name);
    row.textContent = (dir ? "▸ " : "  ") + name;
    if (dir) row.className = "dir";
    row.dataset.name = name.toLowerCase();
    row.dataset.path = target;
    row.dataset.dir = String(dir);
    row.title = `${name}\n${dir ? "点击进入" : "点击打开"} · Alt+点击插入路径到终端`;
    row.tabIndex = -1;
    const activate = (alt: boolean) => dir && !alt ? navigate(target) : open(target, alt);
    row.onclick = event => activate(event.altKey);
    row.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(event.altKey); }
    };
    rows.append(row);
  }
  host.replaceChildren(rows);
}

const results = "li[data-name]:not([hidden])";
export function filterList(host: HTMLElement, filter: string) {
  let first = true;
  for (const row of host.querySelectorAll<HTMLElement>("li[data-name]")) {
    row.hidden = !row.dataset.name!.includes(filter);
    row.tabIndex = first && !row.hidden ? 0 : -1;
    if (!row.hidden) first = false;
  }
}

/** Keep one tab stop in the file list, including when focus arrives from the search field. */
export function connectFilter(input: HTMLInputElement, host: HTMLElement, filterChanged: () => void) {
  input.oninput = filterChanged;
  const clear = () => { input.value = ""; filterChanged(); input.focus(); };
  input.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") { event.preventDefault(); clear(); return; }
    if (event.key !== "ArrowDown" && event.key !== "Enter") return;
    event.preventDefault();
    const query = input.value.trim().toLowerCase();
    // A tree may include parent rows which don't themselves match the query.
    const row = [...host.querySelectorAll<HTMLElement>(results)].find(row => row.dataset.name!.includes(query));
    if (!row) return;
    row.focus();
    if (event.key === "Enter" && !event.repeat) row.dispatchEvent(new MouseEvent("click", { altKey: event.altKey }));
  };
  host.addEventListener("focusin", event => {
    const row = event.target as HTMLElement;
    if (!row.dataset.name || row.tabIndex === 0) return;
    const previous = host.querySelector<HTMLElement>('[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    row.tabIndex = 0;
  });
  host.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") { event.preventDefault(); clear(); return; }
    if (host.getAttribute("role") !== "list" || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const rows = [...host.querySelectorAll<HTMLElement>(results)];
    const current = rows.indexOf(event.target as HTMLElement);
    if (event.key === "ArrowUp" && current === 0) input.focus();
    else if (event.key === "Home") rows[0]?.focus();
    else if (event.key === "End") rows.at(-1)?.focus();
    else rows[current + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  };
}
