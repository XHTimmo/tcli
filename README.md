# tcli

## 安装与更新

从 [Releases](https://github.com/XHTimmo/tcli/releases) 下载 `tcli_*_x64-setup.exe` 安装（按用户安装，无需管理员权限，默认 `%LOCALAPPDATA%\tcli`）。

程序启动时以及之后每 30 分钟检查一次 `releases/latest/download/latest.json`。发现新版本后，界面右下角显示“更新并重启”；确认后会下载并校验签名。Windows 成功启动安装程序后，tcli 退出，安装完成后自动启动新版本。如果 Windows 拒绝启动安装程序，窗口和终端会保留，右下角显示错误。工程、文件树所在目录、打开的标签及选中的标签会保存在本机。重新打开工程时，pi 标签按各自启动时的会话 ID 恢复对话（需要支持 `--session-id` 的 pi）。Shell 标签从原启动目录打开新进程，正常关闭或更新时会缓存最近 200 行输出，每个标签最多 16 Ki 个字符。更新包使用 minisign 签名，公钥写在 `src-tauri/tauri.conf.json`，签名不匹配的包会被拒绝。

## SSH 工程与远端编辑

「+ SSH 工程」和本地工程的「+ SSH」都可以从「主机列表」选择连接，也可以手动输入。列表显示 `~/.ssh/config` 中直接声明的 `Host` 别名（跳过通配符和否定模式，不展开 `Include`），以及本次运行最近提交的 12 组主机、端口和私钥路径。最近输入仅保留在内存中，退出后清空。

点击顶部「+ SSH 工程」，输入 `user@host`、IP 或 SSH 配置别名，可指定端口、私钥和远端目录，例如 `/srv/app` 或 `~/project`。目录留空时打开远端主目录。首次连接时请核对主机指纹，确认无误后按提示输入 `yes`。密码或私钥口令只用于当前认证。

本机需要 OpenSSH 客户端，远端需要支持执行命令的 Linux / Unix 环境及 Python 3.6+。tcli 通过 SSH 在远端内存中运行 Python 文件服务，无需安装额外软件包。仅提供 SFTP 的账号无法使用此功能。

- SSH 工程使用独立的远端文件树，支持展开、筛选、刷新和 Alt+点击插入路径。拖入本地普通文件可上传到目标目录，每个文件最多 64 MiB，已有同名文件会跳过。
- 点击打开远端文件，使用 Ctrl+S 保存或点击「重新读取」。支持 UTF-8 文本（2 MiB）、图片（10 MiB）和 PDF（64 MiB）。保存会检查内容版本，保留 BOM、换行格式与普通权限位，通过同目录临时文件替换原文件。只读文件、其他用户拥有的文件和多重硬链接不能保存。
- 「+ SSH 终端」在工程根目录新开独立连接，可能需要再次认证。终端退出不影响编辑。文件服务断线时，点击「重连文件服务」保留当前编辑内容并重新加载文件树。
- 关闭工程时会检查未保存的修改。SSH 工程不写入本地工程恢复列表，重启后需重新连接。

在 Linux 或 WSL 下运行 `python3 scripts/remote-files.test.py` 可验证远端文件操作。

## SSH 终端

打开工程后，点击终端标签栏的「+ SSH」，填写 `user@host`、IP 地址或 `~/.ssh/config` 中的别名。端口和私钥可选，留空沿用系统 OpenSSH 配置。首次连接请先核对主机指纹，再按终端提示输入密码或私钥口令。Windows 需要安装「OpenSSH 客户端」。

SSH 使用本机的 `ssh`，包括在 WSL 工程中。每次连接打开独立标签，输入 `exit` 或关闭标签即可断开。tcli 不保存 SSH 标签和终端输出，重启后不会自动连接。文件树、编辑器和「+ pi」仍属于原工程。

## WSL 工程

在 Windows 版 tcli 顶部点击“+ WSL 工程”，从默认发行版的 Linux 主目录选择工程。要打开其他发行版，可在文件夹选择框的地址栏输入 `\\wsl.localhost\发行版名\home`。“打开工程”也能识别 `\\wsl$\发行版名\…` 和 `\\wsl.localhost\发行版名\…`。

文件树和编辑器直接访问选中的目录。Shell 标签在对应发行版的当前目录启动。pi 标签通过该发行版的交互式 Bash 启动 `pi`，请先确认在其中能运行 `pi --version`。恢复 pi 会话时，选择同一发行版中的 `.jsonl` 文件。

## Codex CLI

在本地或 WSL 工程中点击「+ Codex」，从文件浏览器的当前目录启动 Codex。也可以右键文件夹，选择「在此目录新建 Codex」。在「设置 → 新工程默认终端」中可以选择 pi、Codex、Shell 或不自动新建。默认仍为 pi，已保存的工程按原有标签恢复。

点击「恢复 Codex」会运行 `codex resume`。重新打开有 Codex 标签的工程时，每个标签都会在原目录打开原生会话选择器。用 ↑ / ↓ 选择会话，按 Enter 恢复，按 Esc 开始新会话。tcli 保存目录和手动命名的标签，会话内容由 Codex 管理。

### 启动文件

- 在「设置 → Codex CLI 路径…」选择可执行文件或 npm 启动脚本，如 `codex.exe`、`codex.cmd`。手动路径优先，留空并保存可恢复自动检测。启动参数不能写在路径中。
- 自动检测会检查 PATH、`~/.local/bin`、`~/.cargo/bin` 和 Windows 的 npm 用户目录。在 Windows 上还会查找 Microsoft Store 版 Codex 桌面应用中的 `app\resources\codex.exe`，最后检查本地后台服务安装的 CLI。桌面应用内的 CLI 使用 `--no-daemon` 独立启动。
- WSL 工程使用对应发行版里的 `codex`，通过交互式 Bash 加载 PATH，并检查 `~/.local/bin/codex`。本机的 Windows 启动文件设置对 WSL 无效。
- tcli 不捆绑 Codex。可以在目标环境中运行 `npm install -g @openai/codex` 安装，用 `codex --version` 检查。登录、权限审批、模型和快捷键配置由当前环境的 Codex 处理。

### 显示和操作

「设置 → Codex 显示模式」默认跟随 Codex 原生设置。切换到「行内显示」后，新标签会使用 `--no-alt-screen`，可以在终端里回滚查看历史。全屏时滚轮和鼠标事件由 Codex 处理。按住 Shift 拖选可以使用终端选区，Shift+点击网页链接可用系统浏览器打开。标签跟随 Codex 的终端标题，右键设置的名称优先。

| 操作 | 默认按键 |
| --- | --- |
| 查看原生快捷键、命令菜单、引用文件 | 在空输入框按 `?`、`/`、`@` |
| 换行 | Shift+Enter 或 Ctrl+J |
| 删除前一个词、搜索输入历史 | Ctrl+W、Ctrl+R |
| 查看对话记录 | Ctrl+T |
| 粘贴文本 | 右键、Ctrl+Shift+V 或 Shift+Insert，WSL 也可使用 Ctrl+V |
| 让 Codex 从剪贴板粘贴图片 | Windows 按 Ctrl+V，WSL 按 Ctrl+Alt+V，需要当前环境支持读取图片 |
| 关闭标签、打开工程 | Codex 输入框聚焦时按 Ctrl+Shift+W、Ctrl+Shift+O，Ctrl+W 和 Ctrl+O 交给 Codex |

Windows 本机粘贴多行文本时，tcli 把换行转成 Shift+Enter，把制表符展开成四个空格，避免回车或 Tab 触发提交。WSL 保留原生括号粘贴。若在 tcli 中自定义快捷键，自定义绑定优先。

## pi 安装与路径

tcli 使用本机安装的 pi。新建 pi 标签前会检测 PATH、官方默认安装目录及 Windows 的 npm 用户目录；未找到时会打开配置窗口，可手动输入或选择 pi 启动文件（如 `pi.cmd`、`pi.exe`），也可点击“一键安装”。已保存的自定义路径优先使用，留空并保存可恢复自动检测。“设置 → pi 路径与安装…”可随时修改配置。

Windows 一键安装会打开独立 PowerShell 窗口，从 `https://pi.dev/install.ps1` 下载并运行官方安装脚本。请按窗口提示完成 Node.js 等依赖安装；结束后 tcli 会自动检测并继续打开 pi 标签。需要网络连接，不随 tcli 安装包离线捆绑 pi。其他系统请手动安装 pi 并选择路径。取消配置后仍可使用文件编辑和 Shell 标签。

pi 的账号登录由 pi 自身处理；官方安装版本可通过 `pi update` 更新，tcli 更新不会替你升级 pi。

## 发布新版本

1. 同步修改 `src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 与 `package.json` 中的版本号。
2. 提交后打 tag 并推送：`git tag v0.2.0 && git push origin v0.2.0`。
3. GitHub Actions（`.github/workflows/release.yml`）构建 NSIS 安装包，用私钥签名，并把安装包、`.sig` 与 `latest.json` 发布到该 tag 的 Release。

仓库需要配置 Secrets：`TAURI_SIGNING_PRIVATE_KEY`（私钥文件 `~/.tauri/tcli.key` 的内容）；若私钥设有密码，再加 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。私钥丢失后已安装的版本将无法再收到更新，请妥善备份，切勿提交到仓库。

Windows Authenticode 签名可选。只配置更新密钥即可发布带 minisign 签名的更新包。如需同时为主程序和安装包签名，请添加 `WINDOWS_SIGNING_PFX_BASE64`（含私钥的 PFX 文件的 Base64 编码）和 `WINDOWS_SIGNING_PFX_PASSWORD`（PFX 密码）。

本地试打包（需要设置 `TAURI_SIGNING_PRIVATE_KEY` 环境变量）：`npm run build`，产物在 `src-tauri/target/release/bundle/nsis/`。

## 开发

```sh
npm run dev
```

开发模式运行 `target/debug/tcli.exe`，修改 Rust 或 Cargo 配置会触发自动重启，适合调试，且不检查更新。日常任务请使用安装版。

运行 `npm run test:ui` 可在无头浏览器中检查工程切换、文件树、标签恢复、保存冲突、Codex 启动与显示、终端退出等流程。测试模拟桌面端接口，使用临时浏览器环境，无需 SSH 主机、pi 或 Codex 账号。Windows 默认使用已安装的 Edge，其他平台默认使用 Chrome。可用环境变量 `TCLI_BROWSER` 指定 Playwright 浏览器通道，例如 `chrome` 或 `msedge`。

运行 `npm run test:terminal`（Node.js 22.13+）检查复制、粘贴、组合键、输入法确认、异步粘贴与标签释放、OSC 52，以及 Windows 和 WSL 的 Codex 输入差异。

Windows PTY 回归检查：`cargo test --manifest-path src-tauri/Cargo.toml --test conpty_mouse`。通过真实 PowerShell、Node.js 和 ConPTY 验证全屏鼠标模式、上下滚轮、拖选及模式恢复；不需要 pi 账号或模型请求。

Windows 构建会自动下载固定版本的官方 `Microsoft.Windows.Console.ConPTY`，校验包和运行库的 SHA-256，并把 `conpty.dll`、`OpenConsole.exe` 及许可证放在程序目录、纳入安装包。首次构建需访问 NuGet，之后使用 `src-tauri/conpty/` 下已校验的缓存；可先运行 `node scripts/prepare-conpty.mjs` 准备依赖。版本与校验值在该脚本中维护。

## 文件浏览与编辑

左上角工具栏可以返回上一级、刷新目录，或选择本地工程外的文件。点击路径可回到工程根目录，在树状模式下会刷新文件树。点击文件在中间区域打开独立标签。选中终端后按住 Alt 点击文件或目录，可把路径插入终端。

在筛选框中输入名称，按 Enter 打开首个匹配项，按 ↓ 进入结果列表，按 Esc 清空筛选。刷新和切换工程时会保留各自的筛选词。树状模式会临时展开已加载的匹配路径，清空筛选后恢复原来的展开状态。

工程栏或标签栏放不下全部标签时，可用滚轮横向滚动。用 Tab 聚焦标签栏后，按左右方向键、Home 或 End 移动焦点，按 Enter 或空格切换。关闭所有标签后可从中间区域打开文件或新建终端，切回空工程时不会自动创建 pi 标签。

拖动分隔线可调整左侧文件树和右侧监控栏的宽度、系统进程与 Magpie 路由的上下占比，以及 Markdown 分屏的左右占比。调整后的比例保存在本机，所有工程共用。双击分隔线可单独恢复默认布局。也可以用 Tab 选中分隔线，按方向键微调，按 Enter 恢复默认。

在“设置 → 文件浏览模式”中可选择列表或树状浏览，保存后立即生效，重启后保留偏好。列表模式逐级进入目录；树状模式以工程为根，点击文件夹展开或折叠，按需加载子目录，并在本次运行中保留每个工程的展开状态。树状模式支持上下方向键移动、左右方向键展开/折叠，筛选范围为已加载的文件，刷新时会重新读取展开的目录。两种模式均支持点击文件打开、Alt+点击插入路径以及右键菜单。

本地和 SSH 工程打开 `.md`、`.markdown`、`.mdown` 或 `.mkd` 文件后，可在工具栏切换「编辑」「分屏」「预览」。分屏左侧编辑，右侧实时显示未保存的内容。预览支持标题、列表、引用、表格和代码块。点击 HTTP 或 HTTPS 链接会打开系统浏览器。原始 HTML 按文本显示，图片只显示替代文字或路径，预览不会自动加载外部资源。

文本编辑支持语法高亮、行号、缩进、撤销/重做、查找替换（Ctrl+F）和保存（Ctrl+S 或“保存”按钮）。标签上的圆点表示未保存；关闭文件、关闭工程、退出窗口或安装更新前，可选择保存、不保存或取消。重启后重新从磁盘打开文件标签，退出时选择“不保存”的修改会丢弃。

保存期间可以继续编辑。再次按 Ctrl+S 或点击“保存新修改”会在上次写入完成后保存最新一次请求的内容。没有再次保存的修改会继续显示未保存标记。

支持不超过 2 MiB 的 UTF-8 文本（含 BOM），保存时保留 BOM 和 CRLF 换行格式。保存前检查文件内容是否被外部程序修改，发生冲突时保留编辑内容并提示错误；可先复制修改，再用“重新读取”加载磁盘版本。写入使用同目录临时文件替换，避免写入失败时截断原文件。

点击 PDF 文件可在工程标签页中阅读，支持翻页、输入页码跳转、适合宽度及 50% 至 200% 缩放。单个 PDF 最大支持 64 MiB。

PNG、JPEG、GIF、WebP、BMP、ICO、SVG 支持只读图片预览（不超过 10 MiB）。二进制文件、不支持的文本编码和超限文件会显示错误提示。

左侧右键菜单中的“在资源管理器中打开”可打开当前目录，右键文件可在资源管理器中定位；文件编辑和图片预览工具栏中的同名按钮可打开所在目录并选中文件。

## 终端复制、粘贴与 pi 交互

tcli 按 pi 自身的设置启动界面（新版 pi 默认全屏），可在 pi 的 `/settings` 中切换全屏与普通滚屏模式。全屏模式下，滚轮按鼠标协议交给 pi，由 pi 控制对话或菜单滚动；鼠标选区也由 pi 处理，是否松开鼠标自动复制取决于 pi 的设置。按住 Shift 拖选可使用终端原生选区。Windows 使用随 tcli 分发的 ConPTY，避免系统旧版吞掉鼠标模式后将滚轮变成输入历史的上下键。

- 终端原生选区：Ctrl+C、Ctrl+Shift+C 或 Ctrl+Insert 复制；无原生选区时 Ctrl+C 仍交给 pi／shell。
- 右键、Ctrl+Shift+V 或 Shift+Insert：粘贴系统剪贴板文本，多行内容按终端的括号粘贴模式传入。
- pi 中的 Ctrl+V：交给 pi 处理图片或文本粘贴；shell 中的 Ctrl+V 粘贴文本。
- pi 中的 Shift+Enter：换行；Enter 提交。带修饰键的 Enter、Ctrl+Shift+字母及 Ctrl+- 会保留各自的键码，具体动作由 pi 的快捷键配置决定。Ctrl+X 或 `/copy` 复制回复，支持 pi 发出的 OSC 52 剪贴板写入。
- SSH 前台标签首次收到 OSC 52 复制请求时会询问是否允许远端写入本机剪贴板。选择只对当前标签有效。允许后远端程序可以覆盖剪贴板，请仅对可信主机开启。拒绝后仍可按住 Shift 拖选，再按 Ctrl+Shift+C 复制。
- 新建的 WSL pi 和 Shell 标签会设置 `PI_CLIPBOARD_OSC52=1`，让支持该选项的 pi 将复制的文本发回 tcli。终端不会响应 OSC 52 剪贴板读取请求。

剪贴板读取期间切换标签不会抢回焦点，关闭标签会取消尚未送入终端的粘贴。终端当前支持真彩色，但未接入内联图片显示；Ctrl+V 将图片交给 pi 的功能与终端内显示图片是两项独立能力。

修改启动模式后需新建 pi 标签才能应用。tcli 自定义快捷键会优先于 pi，遇到冲突可在 tcli 设置中清空或改绑，并在 pi 中运行 `/hotkeys` 查看当前按键。

## 快捷键设置

默认按 Ctrl+O 打开工程，按 Ctrl+W 关闭当前标签。Codex 输入框聚焦时，使用上文的 Ctrl+Shift+O 与 Ctrl+Shift+W。关闭最后一个标签后，再按 Ctrl+W 关闭空工程。

点击右下角“设置”或按 Ctrl+, 打开快捷键设置。支持自定义打开工程、新建 pi／Codex／shell 终端、关闭标签、切换标签、保存文件、打开资源管理器、打开设置和结束进程的快捷键。

点击输入框后按下所需组合键，Backspace／Delete 可清空绑定；保存前会检查重复绑定，也可恢复默认。除结束进程外，组合键需要包含 Ctrl、Alt 或 Meta。保存后立即生效，设置保存在本机，重启后保留。

## Magpie 路由

右下角读取本机 `http://127.0.0.1:3425/v1/magpie/trace`，每 2 秒更新。按会话展示最近的 12 条路由，包含客户端、供应商、模型、状态、传输量、耗时和目录；展示范围为本机 Magpie 的会话。窗口隐藏时暂停轮询，连接失败后自动重试。
