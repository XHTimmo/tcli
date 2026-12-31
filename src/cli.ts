import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

type Cli = "pi" | "codex";
const pending = new Map<Cli, Promise<string | null>>();
const storageKey = (cli: Cli) => `tcli.${cli}-path`;
const savedPath = (cli: Cli) => localStorage.getItem(storageKey(cli)) || "";

export async function ensureCli(cli: Cli): Promise<string | null> {
  const dialog = pending.get(cli);
  if (dialog) return dialog;
  try { return await invoke<string>(`detect_${cli}`, { path: savedPath(cli) }); }
  catch (error) { return configureCli(cli, String(error)); }
}

export function configureCli(cli: Cli, initialMessage?: string): Promise<string | null> {
  const existing = pending.get(cli);
  if (existing) return existing;
  const name = cli === "pi" ? "pi" : "Codex CLI";
  const task = new Promise<string | null>(resolve => {
    let result: string | null = null;
    let busy = false;
    const dialog = document.createElement("dialog");
    dialog.className = "save-dialog pi-dialog";
    const title = document.createElement("h3");
    title.textContent = `配置 ${name}`;
    const help = document.createElement("p");
    help.textContent = cli === "codex"
      ? "选择本机 Codex CLI 启动文件（如 codex.exe、codex.cmd）。也可在终端运行 npm install -g @openai/codex 后重新检测。WSL 工程使用发行版中的 codex。"
      : "可选择本机的 pi 启动文件（如 pi.cmd、pi.exe），或一键安装。安装会从 pi.dev 下载并运行官方安装脚本，请按安装窗口中的提示操作。";
    const input = document.createElement("input");
    input.className = "pi-path";
    input.placeholder = `自动检测，或输入 ${name} 启动文件的完整路径`;
    input.setAttribute("aria-label", `${name} 启动文件路径`);
    input.value = savedPath(cli);
    const message = document.createElement("p");
    message.setAttribute("role", "status");
    message.textContent = initialMessage ?? `留空则自动检测。设置会用于之后新建的 ${name} 标签。`;
    const actions = document.createElement("div");
    actions.className = "dialog-actions";
    const controls: HTMLButtonElement[] = [];
    const run = async (work: () => Promise<void>) => {
      if (busy) return;
      busy = true;
      input.disabled = true;
      controls.forEach(button => { button.disabled = true; });
      message.className = "";
      try { await work(); }
      catch (error) { message.textContent = String(error); message.className = "error"; }
      finally {
        busy = false;
        input.disabled = false;
        controls.forEach(button => { button.disabled = false; });
      }
    };
    const button = (text: string, action: () => void) => {
      const el = document.createElement("button");
      el.textContent = text;
      el.onclick = action;
      controls.push(el);
      actions.append(el);
      return el;
    };
    const finish = (path: string, preference: string) => {
      localStorage.setItem(storageKey(cli), preference);
      result = path;
      dialog.close();
    };
    button("选择文件…", () => void run(async () => {
      const path = await open({ multiple: false, directory: false, title: `选择 ${name} 启动文件` });
      if (typeof path === "string") {
        input.value = path;
        message.textContent = "已选择路径，点击“检测并保存”确认。";
      }
    }));
    if (cli === "pi") button("一键安装", () => void run(async () => {
      message.textContent = "正在安装，请在新打开的安装窗口中完成操作。完成后会自动检测，无需重启 tcli。";
      const path = await invoke<string>("install_pi");
      finish(path, path);
    }));
    button("取消", () => dialog.close());
    button("检测并保存", () => void run(async () => {
      message.textContent = `正在检测 ${name}…`;
      const preference = input.value.trim();
      const path = await invoke<string>(`detect_${cli}`, { path: preference });
      finish(path, preference);
    })).className = "primary";
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.onclose = () => { dialog.remove(); pending.delete(cli); resolve(result); };
    dialog.append(title, help, input, message, actions);
    document.body.append(dialog);
    dialog.showModal();
  });
  pending.set(cli, task);
  return task;
}
