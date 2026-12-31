import type { Terminal } from "@xterm/xterm";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";

interface InputOptions {
  allowRemoteCopy?: () => Promise<boolean>;
  nativeWindows?: boolean;
}

const shiftEnter = "\x1b[13;2u";

/** Keep clipboard gestures out of both the WebView and the application's mouse protocol. */
export function attachTerminalInput(
  term: Terminal, el: HTMLElement, kind: "pi" | "codex" | "shell" | "ssh",
  report: (message: string) => void, { allowRemoteCopy, nativeWindows }: InputOptions = {},
) {
  const windowsCodex = kind === "codex" && nativeWindows;
  const events = new AbortController();
  let disposed = false;
  let remotePermission: Promise<boolean> | undefined;
  const writeOutput = async (text: string) => {
    if (kind === "ssh") {
      const active = () => !disposed && el.isConnected && !el.classList.contains("hidden");
      if (!allowRemoteCopy || !active() || !document.hasFocus()) return;
      remotePermission ??= allowRemoteCopy();
      if (!await remotePermission || !active()) return;
    }
    await writeText(text);
  };
  // Support writes only; clipboard queries must never expose local clipboard contents.
  const clipboard = term.parser.registerOscHandler(52, data => {
    const separator = data.indexOf(";");
    if (separator < 0) return true;
    const encoded = data.slice(separator + 1);
    if (!encoded || encoded === "?" || encoded.length > 100_000) return true;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
      void writeOutput(text).catch(error => report(`无法复制终端输出：${error}`));
    } catch (error) { report(`无法解析终端剪贴板内容：${error}`); }
    return true;
  });
  const copy = async () => {
    const text = term.getSelection();
    if (!text) return;
    try { await writeText(text); }
    catch (error) { report(`无法复制终端选区：${error}`); }
  };
  function pasteText(text: string) {
    if (kind === "codex") {
      // Only our own key sequences may occur in pasted text, never clipboard escape commands.
      text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
      // ConPTY can turn CR and Tab into submit/queue even inside bracketed paste.
      if (windowsCodex) text = text.replace(/\r\n?|\n/g, shiftEnter).replaceAll("\t", "    ");
    }
    if (text) term.paste(text);
  }
  const paste = async () => {
    try {
      const text = await readText();
      if (disposed || !el.isConnected) return;
      // Deliver to the originating terminal, but never steal focus from another tab/dialog.
      if (!el.classList.contains("hidden") && !document.querySelector("dialog[open]")) term.focus();
      pasteText(text);
    } catch (error) { report(`无法粘贴剪贴板文本：${error}`); }
  };
  const consume = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  if (kind === "codex") el.addEventListener("paste", event => {
    if (!event.clipboardData) return;
    consume(event);
    pasteText(event.clipboardData.getData("text/plain"));
  }, { capture: true, signal: events.signal });
  el.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229 || event.metaKey) return;
    const key = event.key.toLowerCase();
    if ((kind === "pi" || kind === "codex") && key === "enter" && (event.shiftKey || event.ctrlKey || event.altKey)) {
      // A plain LF can be swallowed by ConPTY. Keep modified Enter distinct from submit.
      consume(event);
      const modifier = 1 + Number(event.shiftKey) + 2 * Number(event.altKey) + 4 * Number(event.ctrlKey);
      term.input(`\x1b[13;${modifier}u`, true);
      return;
    }
    if (kind === "codex" && event.ctrlKey && !event.shiftKey) {
      if (!event.altKey && (key === "w" || key === "o" || key === "j")) {
        consume(event);
        // Windows reads Ctrl+J through console key records. CSI 106;5u appears as literal text there.
        const newline = windowsCodex ? shiftEnter : "\x1b[106;5u";
        term.input(key === "w" ? "\x17" : key === "o" ? "\x0f" : newline, true);
        return;
      }
      if (!windowsCodex && event.altKey && key === "v") {
        consume(event);
        term.input("\x1b[118;7u", true);
        return;
      }
    }
    if (event.altKey) return;
    if (event.ctrlKey && (key === "c" && (event.shiftKey || term.hasSelection()) || key === "insert" && !event.shiftKey)) {
      consume(event);
      void copy();
    } else if (event.ctrlKey && key === "v" || event.shiftKey && !event.ctrlKey && key === "insert") {
      consume(event);
      // Let the CLI handle native image pasting. Explicit terminal paste still uses text.
      if ((kind === "pi" || windowsCodex) && event.ctrlKey && !event.shiftKey) term.input("\x16", true);
      else void paste();
    } else if (kind === "pi" && event.ctrlKey && (event.shiftKey && /^[a-z]$/.test(key) || key === "-")) {
      // Legacy xterm key encoding collapses Ctrl+Shift+letter into Ctrl+letter.
      consume(event);
      term.input(`\x1b[${key.charCodeAt(0)};${event.shiftKey ? 6 : 5}u`, true);
    }
  }, { capture: true, signal: events.signal });
  for (const name of ["mousedown", "mouseup"] as const) {
    el.addEventListener(name, event => {
      if (event.button === 2) consume(event);
    }, { capture: true, signal: events.signal });
  }
  el.addEventListener("contextmenu", event => {
    consume(event);
    void paste();
  }, { capture: true, signal: events.signal });
  return () => { disposed = true; events.abort(); clipboard.dispose(); };
}
