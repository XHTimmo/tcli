use std::io::{Read, Write};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use crate::{err, App};

pub struct Pty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

#[derive(serde::Deserialize, Default)]
#[serde(default)]
pub struct CodexOptions {
    path: Option<String>,
    resume: bool,
    inline: bool,
}

impl CodexOptions {
    fn command(self, wsl: Option<&crate::wsl::Location>) -> Result<CommandBuilder, String> {
        let mut cmd = if let Some(location) = wsl {
            location.command("codex", None)
        } else {
            let path = crate::cli::detect_codex(self.path)?;
            if cfg!(windows) && !path.to_ascii_lowercase().ends_with(".exe") {
                // npm's .cmd/.ps1 shims need a shell. Keep the selected path out of the script.
                let mut shell = CommandBuilder::new("powershell.exe");
                shell.env("TCLI_CODEX_EXEC", path);
                shell.args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "& $env:TCLI_CODEX_EXEC"]);
                shell
            } else {
                let mut cli = CommandBuilder::new(&path);
                // The desktop app ships a standalone binary without a complete CLI daemon package.
                if cfg!(windows) && std::path::Path::new(&path).ends_with("app/resources/codex.exe") {
                    cli.arg("--no-daemon");
                }
                cli
            }
        };
        if self.inline { cmd.arg("--no-alt-screen"); }
        if self.resume { cmd.arg("resume"); }
        Ok(cmd)
    }
}

/// Start an interactive CLI, local shell or OpenSSH in a new pty keyed by `id`,
/// and stream its raw output bytes to the frontend.
#[tauri::command]
pub fn pty_spawn(
    state: State<App>,
    id: u32,
    kind: String,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    wsl: Option<crate::wsl::Location>,
    ssh: Option<crate::ssh::SshOptions>,
    pi_path: Option<String>,
    codex: Option<CodexOptions>,
    session_id: Option<String>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    #[cfg(windows)]
    crate::windows_pty::ensure_runtime()?;
    let pair = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(err)?;

    let mut cmd = match (kind.as_str(), cfg!(windows), &wsl) {
        ("ssh", _, _) => ssh.ok_or("缺少 SSH 连接参数")?.terminal(cwd.as_deref())?,
        ("codex", _, location) => codex.unwrap_or_default().command(location.as_ref())?,
        ("pi" | "shell", true, Some(location)) => location.command(&kind, session_id.as_deref()),
        ("shell", true, None) => {
            let mut c = CommandBuilder::new("powershell.exe");
            c.arg("-NoLogo");
            c
        }
        ("shell", false, _) => CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "sh".into())),
        ("pi", true, None) => {
            let path = crate::cli::detect_pi(pi_path)?;
            let mut c = CommandBuilder::new("powershell.exe");
            // Pass the selected path as data, never interpolate it into shell source.
            c.env("TCLI_PI_EXEC", path);
            // Respect pi's configured TUI mode, including its fullscreen mouse selection.
            let script = if let Some(id) = &session_id {
                c.env("TCLI_PI_SESSION", id);
                if id.ends_with(".jsonl") {
                    "& $env:TCLI_PI_EXEC --session $env:TCLI_PI_SESSION"
                } else {
                    "& $env:TCLI_PI_EXEC --session-id $env:TCLI_PI_SESSION"
                }
            } else {
                "& $env:TCLI_PI_EXEC"
            };
            c.args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script]);
            c
        }
        ("pi", false, _) => {
            let mut c = CommandBuilder::new(crate::cli::detect_pi(pi_path)?);
            if let Some(id) = &session_id {
                let flag = if id.ends_with(".jsonl") { "--session" } else { "--session-id" };
                c.args([flag, id.as_str()]);
            }
            c
        }
        _ => return Err("未知终端类型".into()),
    };
    if let Some(dir) = cwd.filter(|d| kind != "ssh" && !d.is_empty() && wsl.is_none()) {
        cmd.cwd(dir);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("TERM_PROGRAM", "tcli");
    cmd.env("COLORTERM", "truecolor");
    if kind != "codex" {
        cmd.env("PI_HYPERLINKS", "1");
        // xterm has no image addon; inherited outer-terminal identifiers can mislead pi.
        cmd.env("PI_IMAGE_PROTOCOL", "none");
        // Make pi park the real cursor at its input position so the IME candidate window follows it.
        cmd.env("PI_HARDWARE_CURSOR", "1");
    }

    let child = pair.slave.spawn_command(cmd).map_err(err)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(err)?;
    let writer = pair.master.take_writer().map_err(err)?;

    // Register before output is forwarded: the frontend may immediately answer a query.
    state.ptys.lock().map_err(err)?.insert(id, Pty { master: pair.master, writer, child });
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || on_data.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_err() {
                break;
            }
        }
        // A final empty frame marks EOF after all terminal output.
        let _ = on_data.send(InvokeResponseBody::Raw(Vec::new()));
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_starts_directly_and_resume_opens_the_native_picker() {
        let path = std::env::current_exe().unwrap().to_string_lossy().into_owned();
        let options = CodexOptions { path: Some(path.clone()), ..Default::default() };
        assert_eq!(options.command(None).unwrap().get_argv().as_slice(), [path.as_str()]);
        let options = CodexOptions { path: Some(path.clone()), inline: true, resume: true };
        assert_eq!(options.command(None).unwrap().get_argv().as_slice(), [path.as_str(), "--no-alt-screen", "resume"]);
    }

    #[cfg(windows)]
    #[test]
    fn desktop_codex_runs_without_a_separately_installed_daemon() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app/resources/codex.exe");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, []).unwrap();
        let path = path.to_string_lossy().into_owned();
        let options = CodexOptions { path: Some(path.clone()), inline: true, resume: true };
        let cmd = options.command(None).unwrap();
        assert_eq!(cmd.get_argv().as_slice(), [path.as_str(), "--no-daemon", "--no-alt-screen", "resume"]);
    }

    #[cfg(windows)]
    #[test]
    fn codex_npm_launcher_is_passed_as_data() {
        let dir = tempfile::tempdir().unwrap();
        for suffix in ["cmd", "ps1", "bat"] {
            let path = dir.path().join(format!("codex & tools.{suffix}"));
            std::fs::write(&path, []).unwrap();
            let options = CodexOptions { path: Some(path.to_string_lossy().into_owned()), inline: false, resume: true };
            let cmd = options.command(None).unwrap();
            assert_eq!(cmd.get_env("TCLI_CODEX_EXEC"), Some(path.as_os_str()));
            assert_eq!(&cmd.get_argv()[5..], ["-Command", "& $env:TCLI_CODEX_EXEC", "resume"]);
        }
    }

    #[test]
    fn codex_in_wsl_keeps_user_paths_out_of_shell_source() {
        let location = serde_json::from_str(r#"{"distribution":"Ubuntu","path":"/home/me/code & more"}"#).unwrap();
        let options = CodexOptions { path: Some("unused".into()), inline: false, resume: true };
        let cmd = options.command(Some(&location)).unwrap();
        let args = cmd.get_argv();
        assert_eq!(&args[..8], ["wsl.exe", "--distribution", "Ubuntu", "--cd", "/home/me/code & more", "--exec", "bash", "-ic"]);
        assert!(args[8].to_string_lossy().contains("exec codex"));
        assert_eq!(&args[9..], ["tcli", "resume"]);
    }
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
pub enum PtyInput {
    Text(String),
    Bytes(Vec<u8>),
}

#[tauri::command]
pub fn pty_write(state: State<App>, id: u32, data: PtyInput) -> Result<(), String> {
    let bytes = match data {
        PtyInput::Text(text) => text.into_bytes(),
        PtyInput::Bytes(bytes) => bytes,
    };
    if let Some(p) = state.ptys.lock().map_err(err)?.get_mut(&id) {
        p.writer.write_all(&bytes).map_err(err)?;
        p.writer.flush().map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
pub fn pty_resize(state: State<App>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    if let Some(p) = state.ptys.lock().map_err(err)?.get(&id) {
        p.master
            .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(err)?;
    }
    Ok(())
}

/// Close a tab's pty: kill the child, then drop the master (which also ends the reader thread).
#[tauri::command]
pub fn pty_close(state: State<App>, id: u32) -> Result<(), String> {
    if let Some(mut p) = state.ptys.lock().map_err(err)?.remove(&id) {
        let _ = p.child.kill();
    }
    Ok(())
}
