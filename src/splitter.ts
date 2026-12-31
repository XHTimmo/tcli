type SplitOptions = {
  key: string;
  label: string;
  min: number;
  max: number;
  horizontal?: boolean;
  reverse?: boolean;
  // Sidebars resize against the full window. Keep the default width reachable on wide displays.
  defaultWidth?: number;
};

export function splitter({ key, label, min, max, horizontal, reverse, defaultWidth }: SplitOptions) {
  const handle = document.createElement("div");
  handle.className = horizontal ? "splitter horizontal" : "splitter";
  handle.tabIndex = 0;
  handle.title = `${label} · 拖动调整，双击恢复默认`;
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-label", label);
  handle.setAttribute("aria-orientation", horizontal ? "horizontal" : "vertical");
  const minimum = () => defaultWidth ? Math.min(min, 100 * defaultWidth / document.body.clientWidth) : min;
  handle.setAttribute("aria-valuemax", String(max));

  const storageKey = `tcli.split.${key}`;
  const property = `--split-${key}`;
  const clamp = (value: number) => Math.max(minimum(), Math.min(max, value));
  function apply(value: number | null) {
    const style = document.documentElement.style;
    if (value === null) style.removeProperty(property);
    else if (defaultWidth) style.setProperty(property, `${clamp(value)}%`);
    else style.setProperty(property, String(clamp(value)));
  }
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null && Number.isFinite(Number(saved))) apply(Number(saved));
  } catch { /* Storage may be unavailable. */ }

  function measure() {
    const before = handle.previousElementSibling!.getBoundingClientRect();
    const after = handle.nextElementSibling!.getBoundingClientRect();
    const size = horizontal ? "height" : "width";
    const total = defaultWidth ? document.body.clientWidth : before[size] + after[size];
    const value = 100 * (reverse ? after : before)[size] / total;
    return { total, value };
  }
  function announce() {
    const { value } = measure();
    handle.setAttribute("aria-valuemin", String(Math.round(minimum())));
    if (Number.isFinite(value)) handle.setAttribute("aria-valuenow", String(Math.round(value)));
  }
  function save() {
    const value = document.documentElement.style.getPropertyValue(property);
    try {
      if (value) localStorage.setItem(storageKey, String(parseFloat(value)));
      else localStorage.removeItem(storageKey);
    } catch { /* Keep the current layout in memory. */ }
    announce();
  }
  const direction = reverse ? -1 : 1;
  const coordinate = (e: PointerEvent) => horizontal ? e.clientY : e.clientX;
  handle.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    const { total, value } = measure();
    const start = coordinate(event);
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    handle.onpointermove = move => {
      if (move.pointerId !== event.pointerId) return;
      apply(value + direction * (coordinate(move) - start) * 100 / total);
    };
    handle.onlostpointercapture = () => {
      handle.onpointermove = null;
      handle.classList.remove("dragging");
      save();
    };
  };
  handle.onfocus = announce;
  handle.ondblclick = () => { apply(null); save(); };
  handle.onkeydown = event => {
    const keys = horizontal ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    if (event.key === "Enter") apply(null);
    else if (keys.includes(event.key)) {
      apply(measure().value + direction * (event.key === keys[0] ? -2 : 2));
    } else return;
    event.preventDefault();
    event.stopPropagation();
    save();
  };
  return handle;
}

export function initSplitters() {
  const main = document.querySelector("main")!;
  main.before(splitter({ key: "explorer", label: "文件树宽度", min: 10, max: 35, defaultWidth: 220 }));
  document.getElementById("side")!.before(splitter({ key: "side", label: "监控栏宽度", min: 20, max: 40, defaultWidth: 360, reverse: true }));
  document.getElementById("procs-box")!.after(splitter({ key: "system", label: "系统与进程高度", min: 25, max: 85, horizontal: true }));
}
