import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";

let server, browser;
before(async () => {
  server = await createServer({
    configFile: false, logLevel: "error",
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    optimizeDeps: { entries: ["src/main.ts"] },
    // Load the application only after the Tauri mocks are in place.
    plugins: [{ name: "mock-window", transformIndexHtml: html => html.replace(/<script[^>]*src="\/src\/main.ts"[^>]*><\/script>/, "") }],
  });
  await server.listen();
  browser = await chromium.launch({ channel: process.env.TCLI_BROWSER || (process.platform === "win32" ? "msedge" : "chrome") });
});
after(async () => { await browser?.close(); await server?.close(); });

async function workspace(t, options = {}) {
  const page = await browser.newPage({ viewport: { width: 1120, height: 720 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.goto(server.resolvedUrls.local[0], { timeout: 60_000 });
  await page.evaluate(async ({ mode = "list", files = ["first.txt"], savedTabs, dir = "/demo", active = 0, delayedRead }) => {
    const { mockIPC, mockWindows } = await import("/node_modules/@tauri-apps/api/mocks.js");
    mockWindows("main");
    localStorage.setItem("tcli.explorer-mode", mode);
    localStorage.setItem("tcli.projects", JSON.stringify({ workspaces: [
      { path: "/demo", dir, active, tabs: savedTabs ?? files.map(name => ({ kind: "file", path: `/demo/${name}` })) },
      { path: "/other", dir: "/other", active: -1, tabs: [] },
    ] }));
    window.writes = [];
    window.codexChecks = [];
    window.sendOutput = text => window.pty.onData.onmessage(new TextEncoder().encode(text).buffer);
    window.block = key => { window[key] = new Promise(resolve => { window.release = resolve; }); };
    if (delayedRead) window.block("read");
    mockIPC(async (cmd, args) => {
      switch (cmd) {
        case "plugin:app|version": return "test";
        case "magpie_routes": return [];
        case "sys_snapshot": return { cores: [1, 2], mem_used: 1, mem_total: 2, swap_used: 0, swap_total: 0, uptime: 10, proc_count: 0, procs: [] };
        case "plugin:dialog|open": return args.options.directory ? window.projectDir ?? "/demo" : "/other/external.txt";
        case "ssh_hosts": return [];
        case "remote_connect": return "/demo";
        case "remote_list": case "list_dir":
          if (args.path === "/demo/missing") throw new Error("directory missing");
          if (args.path === "/demo/folder") {
            await window.folder;
            return [{ name: "nested.txt", dir: false }];
          }
          if (args.path !== "/demo") return [];
          return [{ name: "folder", dir: true }, ...["first.txt", "second.txt", "slow.txt"].map(name => ({ name, dir: false }))];
        case "remote_read": case "read_file":
          if (args.path.endsWith("slow.txt")) await window.read;
          return { path: args.path, kind: "text", content: "original", format: "UTF-8", revision: "v0" };
        case "remote_save": case "save_file":
          window.writes.push({ cmd, ...args });
          await window.write;
          if (window.failSave) throw new Error("file changed");
          return `v${window.writes.length}`;
        case "detect_pi": return "pi";
        case "detect_codex":
          window.codexChecks.push(args.path);
          if (window.missingCodex && !args.path) throw new Error("Codex CLI missing");
          return args.path || "/bin/codex";
        case "pty_spawn": window.pty = args; return;
        case "open_web_url": window.openedUrl = args.url; return;
        case "pty_write": window.sent = args.data; return;
        case "pty_close": case "pty_resize": return;
        default: throw new Error(`Unexpected IPC ${cmd}`);
      }
    }, { shouldMockEvents: true });
    await import("/src/main.ts");
  }, options);
  await page.locator("#projects .on").waitFor();
  if (options.files?.length !== 0 && !options.delayedRead) await page.locator("#tabs .on").waitFor();
  return page;
}

test("filter reveals loaded descendants temporarily and Enter opens the matching file", async t => {
  const page = await workspace(t, { mode: "tree" });
  const folder = page.locator('#files [data-name="folder"]');
  const nested = page.locator('#files [data-name="nested.txt"]');
  await folder.click();
  await nested.waitFor();
  await folder.click();
  const filter = page.locator("#file-filter");
  await filter.fill("NEST");
  assert.ok(await nested.isVisible());
  await filter.press("Enter");
  await page.locator("#tabs .on", { hasText: "nested.txt" }).waitFor();
  await filter.press("Escape");
  assert.equal(await folder.getAttribute("aria-expanded"), "false");
  assert.equal(await nested.count(), 0);
});

test("a late file read opens in the background after explicit tab selection", async t => {
  const page = await workspace(t, { files: ["first.txt", "second.txt"] });
  await page.locator("#tabs .file-tab").nth(1).waitFor();
  await page.evaluate(() => window.block("read"));
  await page.locator('#files [data-name="slow.txt"]').click();
  await page.locator("#tabs .t", { hasText: "second.txt" }).click();
  await page.evaluate(() => window.release());
  await page.locator("#tabs .t", { hasText: "slow.txt" }).waitFor();
  assert.equal(await page.locator("#tabs .on .t").textContent(), "second.txt");
});

test("a second save during a pending write uses the new revision and latest edits", async t => {
  const page = await workspace(t);
  await page.evaluate(() => window.block("write"));
  await page.locator(".cm-content").press("End");
  await page.keyboard.type("A");
  await page.keyboard.press("Control+s");
  await page.keyboard.type("B");
  await page.keyboard.press("Control+s");
  await page.evaluate(() => window.release());
  await page.locator(".editor-message").waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes.map(w => [w.revision, w.content])), [["v0", "originalA"], ["v1", "originalAB"]]);
  assert.equal(await page.locator("#tabs .dirty").count(), 0);
});

test("unsaved edits survive both in-flight writes and save failures", async t => {
  const page = await workspace(t);
  await page.evaluate(() => window.block("write"));
  await page.locator(".cm-content").press("End");
  await page.keyboard.type("A");
  await page.keyboard.press("Control+s");
  await page.keyboard.type("B");
  await page.evaluate(() => window.release());
  await page.locator(".editor-message", { hasText: "未保存" }).waitFor();
  await page.evaluate(() => { window.failSave = true; });
  await page.keyboard.press("Control+s");
  await page.locator(".editor-message.error").waitFor();
  await page.keyboard.press("Control+w");
  await page.locator(".save-dialog[open]").getByText("取消").click();
  assert.equal(await page.locator("#tabs .dirty").count(), 1);
  assert.equal(await page.locator(".cm-content").textContent(), "originalAB");
  assert.deepEqual(await page.evaluate(() => window.writes.map(w => w.content)), ["originalA", "originalAB"]);
});

test("list filter survives refresh and switching projects, arrows select a file", async t => {
  const page = await workspace(t);
  const filter = page.locator("#file-filter");
  await filter.fill("absent");
  await page.locator("#files-empty", { hasText: "没有匹配" }).waitFor();
  await filter.fill(".txt");
  await page.locator("#dir-refresh").click();
  assert.equal(await filter.inputValue(), ".txt");
  await page.locator("#projects .t", { hasText: "other" }).click();
  assert.equal(await filter.inputValue(), "");
  await page.locator("#projects .t", { hasText: "demo" }).click();
  assert.equal(await filter.inputValue(), ".txt");
  await filter.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.locator("#tabs .on", { hasText: "second.txt" }).waitFor();
});

test("rapid collapse and re-expand while loading keeps the last intent", async t => {
  const page = await workspace(t, { mode: "tree" });
  const folder = page.locator('#files [data-name="folder"]');
  await page.evaluate(() => window.block("folder"));
  await folder.click();
  await folder.click();
  await folder.click();
  await page.evaluate(() => window.release());
  await page.locator('#files [data-name="nested.txt"]').waitFor();
  assert.equal(await folder.getAttribute("aria-expanded"), "true");
});

test("missing saved directory falls back to project, up stops at root", async t => {
  const page = await workspace(t, { dir: "/demo/missing" });
  await page.locator('#files [data-name="first.txt"]').waitFor();
  assert.equal(await page.locator("#cwd").textContent(), "/demo");
  await page.locator("#dir-up").click();
  assert.equal(await page.locator("#cwd").textContent(), "/");
  assert.ok(await page.locator("#dir-up").isDisabled());
  assert.equal(await page.locator("#files li").count(), 0);
});

test("drive, WSL and UNC paths stop at their navigation root", async t => {
  for (const [dir, expected] of [
    ["C:\\work", "C:\\"],
    ["\\\\wsl.localhost\\Ubuntu\\home", "\\\\wsl.localhost\\Ubuntu\\"],
    ["\\\\?\\UNC\\server\\share\\work", "\\\\server\\share\\"],
  ]) {
    const page = await workspace(t, { dir, files: [] });
    await page.locator("#dir-up").click();
    assert.equal(await page.locator("#cwd").textContent(), expected);
    assert.ok(await page.locator("#dir-up").isDisabled());
  }
});

test("SSH projects keep local file controls hidden and use their own file service", async t => {
  const page = await workspace(t);
  await page.locator("#projects").getByText("+ SSH 工程").click();
  await page.locator("#ssh-destination").fill("test-host");
  await page.locator("#ssh-dialog .primary").click();
  await page.locator("#files[role=tree]").waitFor();
  assert.equal(await page.locator("#tabs, #empty-workspace").getByText(/Codex/).count(), 0);
  assert.ok(await page.locator("#file-open").isHidden());
  assert.ok(await page.locator("#dir-up").isHidden());
  await page.locator('#files [data-name="second.txt"]').click();
  await page.locator(".file-pane:not(.hidden) .cm-content").press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("Control+s");
  await page.locator(".editor-message", { hasText: "已保存" }).waitFor();
  const write = await page.evaluate(() => window.writes[0]);
  assert.ok(write.remote);
  assert.equal(write.cmd, "remote_save");
  assert.equal(write.content, "original!");
  assert.equal(write.path, "/demo/second.txt");
});

test("tab chosen during restore wins, keyboard navigation reveals the last overflowing tab", async t => {
  const files = ["first.txt", "second.txt", "third.txt", "fourth.txt", "fifth.txt", "slow.txt"];
  const page = await workspace(t, { files, active: 5, delayedRead: true });
  await page.setViewportSize({ width: 840, height: 550 });
  await page.locator("#tabs .t", { hasText: "second.txt" }).click();
  await page.evaluate(() => window.release());
  await page.locator("#tabs .t", { hasText: "slow.txt" }).waitFor();
  assert.equal(await page.locator("#tabs .on .t").textContent(), "second.txt");
  await page.locator("#tabs .on").press("End");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#tabs .on .t").textContent(), "slow.txt");
  assert.ok(await page.locator("#tabs").evaluate(bar => bar.querySelector(".on").getBoundingClientRect().right <= bar.getBoundingClientRect().right + 1));
  await page.locator("#tabs").hover();
  await page.mouse.wheel(0, -1000);
  await page.waitForFunction(() => document.getElementById("tabs").scrollLeft === 0);
});

test("empty projects stay empty and an exited shell no longer accepts input", async t => {
  const page = await workspace(t, { files: [] });
  await page.locator("#projects .t", { hasText: "other" }).click();
  await page.locator("#projects .t", { hasText: "demo" }).click();
  assert.equal(await page.locator("#tabs .tab").count(), 0);
  await page.locator("#empty-workspace").getByText("新建 Shell").click();
  await page.locator("#tabs .running").waitFor();
  await page.evaluate(() => window.pty.onData.onmessage(new ArrayBuffer(0)));
  await page.locator("#tabs .on", { hasText: "已退出" }).waitFor();
  await page.keyboard.type("abc");
  assert.equal(await page.evaluate(() => window.sent), undefined);
  assert.equal(await page.locator("#projects .running").count(), 0);
  await page.keyboard.press("Control+w");
  await page.locator("#empty-workspace").waitFor();
});

test("Codex opens in the selected directory, preserves native shortcuts and resumes via the picker", async t => {
  const page = await workspace(t, { files: [] });
  await page.locator('#files [data-name="folder"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "在此目录新建 Codex" }).click();
  await page.locator("#tabs .running").waitFor();
  assert.deepEqual(await page.evaluate(() => {
    const { kind, cwd, codex, sessionId } = window.pty;
    return { kind, cwd, codex, sessionId };
  }), { kind: "codex", cwd: "/demo/folder", codex: { path: "/bin/codex", resume: false, inline: false }, sessionId: undefined });
  await page.keyboard.press("Control+w");
  await page.waitForFunction(() => window.sent === "\x17");
  await page.keyboard.press("Control+o");
  await page.waitForFunction(() => window.sent === "\x0f");
  await page.keyboard.press("Shift+Enter");
  await page.waitForFunction(() => window.sent === "\x1b[13;2u");
  await page.keyboard.press("Control+Shift+w");
  await page.locator("#empty-workspace").waitFor();
  await page.locator("#tabs").getByText("恢复 Codex").click();
  await page.locator("#tabs .running").waitFor();
  assert.deepEqual(await page.evaluate(() => [window.pty.cwd, window.pty.codex.resume]), ["/demo", true]);
  await page.evaluate(() => window.sendOutput(""));
  await page.locator("#tabs .on", { hasText: "已退出" }).waitFor();
  await page.keyboard.press("Control+w");
  await page.locator("#empty-workspace").waitFor();
});

test("Codex renders a fullscreen TUI, resizes, and preserves a manual tab name over OSC titles", async t => {
  const page = await workspace(t, { files: [] });
  await page.locator("#empty-workspace").getByText("新建 Codex").click();
  await page.locator("#tabs .running").waitFor();
  await page.evaluate(() => window.sendOutput("\x1b[?1049h\x1b]2;原生标题\x07\x1b[1;1H› 中文 🚀"));
  const title = page.locator("#tabs .on .t");
  await page.locator(".xterm-rows", { hasText: "中文 🚀" }).waitFor();
  assert.equal(await title.textContent(), "Codex · 原生标题");
  const before = await page.locator(".xterm-screen").boundingBox();
  await page.setViewportSize({ width: 900, height: 550 });
  await page.waitForFunction(width => document.querySelector(".xterm-screen").getBoundingClientRect().width < width, before.width);
  assert.ok(await page.locator(".xterm-screen").evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector("#terms").getBoundingClientRect().bottom + 1));
  await title.click({ button: "right" });
  await page.locator("#tab-name").fill("调试任务");
  await page.locator("#rename-tab .primary").click();
  await page.locator("#tabs .t", { hasText: "调试任务" }).waitFor();
  await page.evaluate(() => window.sendOutput("\x1b[?1049l\x1b]2;更新标题\x07回到行内"));
  await page.locator(".xterm-rows", { hasText: "回到行内" }).waitFor();
  assert.equal(await title.textContent(), "Codex · 调试任务");
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("tcli.projects")).workspaces[0].tabs),
    [{ kind: "codex", name: "调试任务", dir: "/demo" }]);
});

test("Codex mouse reporting owns plain link clicks until Shift is held, pi keeps plain links", async t => {
  for (const cli of ["Codex", "pi"]) {
    const page = await workspace(t, { files: [] });
    await page.locator("#tabs").getByText(`+ ${cli}`, { exact: true }).click();
    await page.locator(".xterm-screen").waitFor();
    const url = "https://example.org/demo";
    await page.evaluate(url => window.sendOutput("\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[1;1H" + url), url);
    const row = page.locator(".xterm-rows > div", { hasText: url });
    const box = await row.boundingBox();
    const x = box.x + 36, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.locator(".xterm-cursor-pointer").waitFor();
    await page.mouse.click(x, y);
    if (cli === "Codex") {
      assert.equal(await page.evaluate(() => window.openedUrl), undefined);
      await page.keyboard.down("Shift");
      await page.mouse.click(x, y);
      await page.keyboard.up("Shift");
    }
    assert.equal(await page.evaluate(() => window.openedUrl), url);
  }
});

test("restoring a WSL Codex tab opens the native picker without checking the Windows CLI", async t => {
  const dir = "\\\\wsl.localhost\\Ubuntu\\home\\user\\test project";
  const page = await workspace(t, { dir, savedTabs: [{ kind: "codex", dir, name: "WSL" }] });
  await page.locator("#tabs .running").waitFor();
  assert.deepEqual(await page.evaluate(() => [window.codexChecks, window.pty.wsl, window.pty.codex]),
    [[], { distribution: "Ubuntu", path: "/home/user/test project" }, { path: null, resume: true, inline: false }]);
  assert.equal(await page.locator("#tabs .on .t").textContent(), "Codex · WSL");
});

test("a missing Codex launcher can be cancelled or set independently of pi", async t => {
  const page = await workspace(t, { files: [] });
  await page.evaluate(() => { window.missingCodex = true; localStorage.setItem("tcli.pi-path", "pi.cmd"); });
  await page.locator("#tabs").getByText("+ Codex").click();
  const prompt = page.locator("dialog[open]", { hasText: "配置 Codex CLI" });
  await prompt.getByText(/Codex CLI missing/).waitFor();
  assert.equal(await prompt.getByText("一键安装").count(), 0);
  await prompt.getByText("取消").click();
  await prompt.waitFor({ state: "detached" });
  assert.equal(await page.locator("#tabs .tab").count(), 0);
  await page.locator("#tabs").getByText("+ Codex").click();
  const path = "C:\\Program Files\\Codex & Tools\\codex.cmd";
  await prompt.getByLabel("Codex CLI 启动文件路径").fill(path);
  await prompt.getByText("检测并保存").click();
  await page.locator("#tabs .running").waitFor();
  assert.deepEqual(await page.evaluate(() => [window.pty.codex.path, localStorage.getItem("tcli.codex-path"), localStorage.getItem("tcli.pi-path")]), [path, path, "pi.cmd"]);
});

test("Codex startup, inline mode and binding apply to new terminals", async t => {
  const page = await workspace(t, { files: [] });
  await page.locator("#settings").click();
  const settings = page.locator(".settings-dialog");
  await settings.getByLabel("新工程默认终端").selectOption("codex");
  await settings.getByLabel("Codex 显示模式").selectOption("inline");
  await settings.getByLabel("新建 Codex 终端").press("Control+Shift+y");
  await settings.locator(".primary").click();
  await page.keyboard.press("Control+Shift+y");
  await page.locator("#tabs .running").waitFor();
  assert.deepEqual(await page.evaluate(() => window.pty.codex), { path: "/bin/codex", resume: false, inline: true });
  await page.evaluate(() => { window.projectDir = "/new"; });
  await page.keyboard.press("Control+Shift+o");
  await page.waitForFunction(() => window.pty.cwd === "/new");
  assert.equal(await page.evaluate(() => window.pty.kind), "codex");
});

test("file picker reuses its tab and closing all projects leaves working open actions", async t => {
  const page = await workspace(t, { files: [] });
  await page.locator("#file-open").click();
  await page.locator("#tabs .on", { hasText: "external.txt" }).waitFor();
  await page.locator("#file-open").click();
  assert.equal(await page.locator("#tabs .file-tab").count(), 1);
  await page.keyboard.press("Control+w");
  await page.locator("#empty-workspace").waitFor();
  await page.keyboard.press("Control+w");
  await page.locator("#projects .on", { hasText: "other" }).waitFor();
  await page.keyboard.press("Control+w");
  await page.locator("#empty-workspace").getByText("尚未打开工程").waitFor();
  assert.ok(await page.locator("#file-filter").isDisabled());
  await page.locator("#empty-workspace").getByRole("button", { name: "打开工程" }).click();
  await page.locator("#tabs .running-indicator").waitFor({ state: "attached" });
  assert.equal(await page.evaluate(() => window.pty.kind), "pi");
});
