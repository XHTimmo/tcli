use portable_pty::CommandBuilder;
use std::path::PathBuf;

#[derive(serde::Deserialize)]
pub struct SshOptions {
    destination: String,
    port: Option<u16>,
    identity: Option<PathBuf>,
}

fn host_aliases(config: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut aliases = Vec::new();
    for line in config.trim_start_matches('\u{feff}').lines() {
        let Some((key, values)) = line.trim().split_once([' ', '\t', '=']) else {
            continue;
        };
        if !key.eq_ignore_ascii_case("Host") {
            continue;
        }
        let values = values
            .split('#')
            .next()
            .unwrap()
            .trim_start_matches([' ', '\t', '=']);
        for token in values.split_whitespace() {
            let alias = token.trim_matches('"');
            if valid_host(alias) && seen.insert(alias.to_ascii_lowercase()) {
                aliases.push(alias.to_owned());
            }
        }
    }
    aliases
}

#[tauri::command]
pub fn ssh_hosts(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    use tauri::Manager;
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    match std::fs::read_to_string(home.join(".ssh").join("config")) {
        Ok(config) => Ok(host_aliases(&config)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.to_string()),
    }
}

fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && !host.starts_with('-')
        && host
            .chars()
            .all(|c| c.is_alphanumeric() || "._-:%".contains(c))
        && (!host.contains(':')
            || host
                .split('%')
                .next()
                .unwrap()
                .parse::<std::net::Ipv6Addr>()
                .is_ok())
}

impl SshOptions {
    pub fn terminal(self, directory: Option<&str>) -> Result<CommandBuilder, String> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let mut cmd = self.command()?;
        if let Some(path) = directory {
            // The remote shell only sees base64, even for paths containing quotes or newlines.
            let encoded = STANDARD.encode(path);
            cmd.get_argv_mut().insert(1, "-t".into());
            cmd.arg(format!("python3 -I -c 'import os,base64;os.chdir(base64.b64decode(\"{encoded}\"));s=os.environ.get(\"SHELL\",\"/bin/sh\");os.execl(s,s,\"-i\")'"));
        }
        Ok(cmd)
    }

    pub fn command(self) -> Result<CommandBuilder, String> {
        let host = match self.destination.split_once('@') {
            Some((user, host))
                if !user.is_empty()
                    && user
                        .chars()
                        .all(|c| c.is_alphanumeric() || "._-\\".contains(c)) =>
            {
                host
            }
            Some(_) => return Err("请检查 SSH 用户名".into()),
            None => &self.destination,
        };
        if self.destination.starts_with('-') || !valid_host(host) {
            return Err("请输入主机名、IP 或 SSH 别名，端口请单独填写".into());
        }
        // Keep OpenSSH defaults (including host key verification and ~/.ssh/config).
        let mut cmd = CommandBuilder::new("ssh");
        if let Some(port) = self.port {
            if port == 0 {
                return Err("SSH 端口范围为 1–65535".into());
            }
            cmd.args(["-p", &port.to_string()]);
        }
        if let Some(path) = self.identity {
            if !path.is_absolute() || !path.is_file() {
                return Err("请选择有效的私钥文件".into());
            }
            cmd.arg("-i");
            cmd.arg(path);
        }
        cmd.arg("--");
        cmd.arg(self.destination);
        Ok(cmd)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_concrete_ssh_aliases_in_file_order() {
        let config = "\u{feff}Host dev prod # comment\r\n HostName example.org\n\
                      hOSt = DEV \"lab\" *.org !excluded db? -bad\nHost=server\nHost *";
        assert_eq!(host_aliases(config), ["dev", "prod", "lab", "server"]);
        assert!(host_aliases("# Host ignored\nMatch host test").is_empty());
    }

    fn options(destination: &str) -> SshOptions {
        SshOptions {
            destination: destination.into(),
            port: None,
            identity: None,
        }
    }

    #[test]
    fn project_shell_encodes_working_directory() {
        let directory = "/tmp/dir ' $ (test)";
        let cmd = options("dev").terminal(Some(directory)).unwrap();
        let args = cmd.get_argv();
        assert_eq!(&args[..4], ["ssh", "-t", "--", "dev"]);
        assert!(!args[4].to_string_lossy().contains(directory));
    }

    #[test]
    fn preserves_config_defaults() {
        let cmd = options("dev-box").command().unwrap();
        assert_eq!(cmd.get_argv().as_slice(), ["ssh", "--", "dev-box"]);
    }

    #[test]
    fn passes_options_as_separate_arguments() {
        let mut ssh = options("alice@2001:db8::1");
        ssh.port = Some(2222);
        let path = std::env::current_exe().unwrap();
        ssh.identity = Some(path.clone());
        let cmd = ssh.command().unwrap();
        let args = cmd.get_argv();
        assert_eq!(&args[..4], ["ssh", "-p", "2222", "-i"]);
        assert_eq!(args[4], path.as_os_str());
        assert_eq!(&args[5..], ["--", "alice@2001:db8::1"]);
    }

    #[test]
    fn rejects_invalid_targets_and_options() {
        for target in [
            "",
            "-V",
            "a@-V",
            "@host",
            "u@",
            "a@b@c",
            "a;cmd",
            "host\ncmd",
            "host:22",
            "user:pass@host",
            "host -oProxyCommand=x",
        ] {
            assert!(options(target).command().is_err(), "{target}");
        }
        let mut ssh = options("localhost");
        ssh.port = Some(0);
        assert!(ssh.command().is_err());
    }
}
