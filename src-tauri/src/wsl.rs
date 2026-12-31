use portable_pty::CommandBuilder;

#[derive(serde::Deserialize)]
pub struct Location {
    distribution: String,
    path: String,
}

impl Location {
    pub fn command(&self, kind: &str, session: Option<&str>) -> CommandBuilder {
        let mut cmd = CommandBuilder::new("wsl.exe");
        cmd.args(["--distribution", &self.distribution, "--cd", &self.path]);
        if kind == "pi" {
            // Interactive Bash loads the same PATH as a user terminal (including nvm).
            // Non-login Bash may see the Windows shim but miss pi's Linux Node installation.
            let launch = r#"if ! command -v node >/dev/null && [[ -x ~/.local/bin/node && -x ~/.local/bin/pi ]]; then
                export PATH="$HOME/.local/bin:$PATH"
            fi
            exec pi "$@""#;
            cmd.args(["--exec", "bash", "-ic", launch, "tcli"]);
            if let Some(id) = session {
                let flag = if id.ends_with(".jsonl") { "--session" } else { "--session-id" };
                cmd.args([flag, id]);
            }
        } else if kind == "codex" {
            // WSL imports the Windows PATH. Prefer a native CLI to a Windows npm shim.
            let launch = r#"bin=$(type -P codex)
            if [[ -x "$HOME/.local/bin/codex" && ( -z "$bin" || "$bin" == /mnt/?/* ) ]]; then
                export PATH="$HOME/.local/bin:$PATH"
            fi
            if ! type -P codex >/dev/null; then echo 'Codex CLI not found in this WSL distribution. Install it here, then reopen this tab.' >&2; exit 127; fi
            exec codex "$@""#;
            cmd.args(["--exec", "bash", "-ic", launch, "tcli"]);
        }
        let mut env = std::env::var("WSLENV").unwrap_or_default();
        let mut keys = vec!["TERM", "TERM_PROGRAM", "COLORTERM"];
        if kind != "codex" {
            cmd.env("PI_CLIPBOARD_OSC52", "1");
            keys.extend(["PI_HYPERLINKS", "PI_IMAGE_PROTOCOL", "PI_HARDWARE_CURSOR", "PI_CLIPBOARD_OSC52"]);
        }
        for key in keys {
            if !env.split(':').any(|item| item.split('/').next() == Some(key)) {
                if !env.is_empty() { env.push(':'); }
                env.push_str(key);
                env.push_str("/u");
            }
        }
        cmd.env("WSLENV", env);
        cmd
    }
}

#[tauri::command]
pub async fn wsl_home(distribution: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = std::process::Command::new("wsl.exe");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Some(name) = distribution { cmd.args(["--distribution", &name]); }
        let output = cmd.args(["--cd", "~", "--exec", "wslpath", "-w", "."])
            .env("WSL_UTF8", "1").output().map_err(crate::err)?;
        if !output.status.success() {
            let message = [output.stderr, output.stdout].concat();
            return Err(String::from_utf8_lossy(&message).trim().to_string());
        }
        Ok(String::from_utf8(output.stdout).map_err(crate::err)?.trim_end_matches(['\r', '\n']).to_string())
    }).await.map_err(crate::err)?
}
