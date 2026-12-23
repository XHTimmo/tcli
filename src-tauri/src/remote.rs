use crate::{
    askpass::{Askpass, Prompt},
    err, files,
    ssh::SshOptions,
    Entry,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex},
};
use tauri::{
    ipc::{Channel, Response},
    State,
};

#[derive(Default)]
pub struct Remotes(Mutex<HashMap<String, Arc<Mutex<Session>>>>);
struct Session {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    errors: Arc<Mutex<String>>,
}
impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Session {
    fn start(mut command: Command) -> Result<Self, String> {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(err)?;
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        let stderr = child.stderr.take().unwrap();
        let errors = Arc::new(Mutex::new(String::new()));
        let log = errors.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                if let Ok(mut msg) = log.lock() {
                    *msg = line.chars().take(1024).collect();
                }
            }
        });
        Ok(Self {
            child,
            input,
            output,
            errors,
        })
    }
    fn request(&mut self, req: Value, max: u64) -> Result<Value, String> {
        let mut line = Vec::new();
        let result = writeln!(self.input, "{req}")
            .and_then(|_| self.input.flush())
            .and_then(|_| {
                self.output
                    .by_ref()
                    .take(max + 8192)
                    .read_until(b'\n', &mut line)
            });
        if result.is_err() || !line.ends_with(b"\n") {
            let _ = self.child.kill();
            return Err(format!(
                "SSH 文件连接已断开，请检查远端 Python 3 和登录权限。{}",
                self.errors.lock().map_err(err)?
            ));
        }
        let mut reply: Value = serde_json::from_slice(&line).map_err(|_| {
            let _ = self.child.kill();
            "SSH 响应无效，请检查远端非交互式登录脚本是否输出了额外内容"
        })?;
        if let Some(error) = reply["error"].as_str() {
            return Err(error.to_string());
        }
        reply
            .get_mut("ok")
            .map(Value::take)
            .ok_or_else(|| "SSH 文件响应无效".into())
    }
    fn read(&mut self, path: &str, limit: u64) -> Result<Vec<u8>, String> {
        let result = self.request(
            json!({"op":"read", "path":path, "limit":limit}),
            limit * 4 / 3,
        )?;
        let bytes = STANDARD
            .decode(result.as_str().ok_or("无效的远端文件")?)
            .map_err(err)?;
        if bytes.len() as u64 > limit {
            return Err("远端文件超过大小限制".into());
        }
        Ok(bytes)
    }
}

#[tauri::command]
pub async fn remote_connect(
    state: State<'_, Remotes>,
    prompt: State<'_, Prompt>,
    remote: String,
    ssh: SshOptions,
    path: String,
    on_prompt: Channel<String>,
) -> Result<String, String> {
    let args = ssh.command()?;
    let mut command = Command::new("ssh");
    command
        .args([
            "-T",
            "-oConnectTimeout=15",
            "-oServerAliveInterval=15",
            "-oServerAliveCountMax=2",
        ])
        .args(&args.get_argv()[1..]);
    // Only the bundled code is passed to the remote shell. All user paths and data use stdin.
    let script = STANDARD.encode(include_bytes!("remote.py"));
    command.arg(format!(
        "python3 -I -u -c 'import base64;exec(base64.b64decode(\"{script}\"))'"
    ));
    let guard = Askpass::start(
        &mut command,
        remote.clone(),
        on_prompt,
        prompt.inner().clone(),
    )?;
    let (session, root) = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let mut session = Session::start(command)?;
        let root = session.request(json!({"op":"root", "path":path}), 65536)?;
        let root = root
            .as_str()
            .filter(|p| p.starts_with('/'))
            .ok_or("无效的 SSH 工程目录")?
            .to_string();
        Ok::<_, String>((session, root))
    })
    .await
    .map_err(err)??;
    state
        .0
        .lock()
        .map_err(err)?
        .insert(remote, Arc::new(Mutex::new(session)));
    Ok(root)
}

#[tauri::command]
pub fn remote_close(state: State<Remotes>, remote: String) -> Result<(), String> {
    state.0.lock().map_err(err)?.remove(&remote);
    Ok(())
}

async fn run<T: Send + 'static>(
    state: State<'_, Remotes>,
    remote: String,
    operation: impl FnOnce(&mut Session) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let session = state
        .0
        .lock()
        .map_err(err)?
        .get(&remote)
        .cloned()
        .ok_or("SSH 工程已关闭")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = session.lock().map_err(err)?;
        operation(&mut session)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn remote_upload(
    state: State<'_, Remotes>,
    remote: String,
    source: std::path::PathBuf,
    directory: String,
) -> Result<(), String> {
    run(state, remote, move |session| {
        let name = source
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("文件名无效")?;
        let bytes = files::read_bounded(&source, 64 << 20)?;
        session.request(
            json!({"op":"upload","path":directory,"name":name,"data":STANDARD.encode(bytes)}),
            0,
        )?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn remote_list(
    state: State<'_, Remotes>,
    remote: String,
    path: String,
) -> Result<Vec<Entry>, String> {
    run(state, remote, move |session| {
        let entries: Vec<Entry> =
            serde_json::from_value(session.request(json!({"op":"list","path":path}), 16 << 20)?)
                .map_err(err)?;
        if entries
            .iter()
            .any(|e| matches!(e.name.as_str(), "" | "." | "..") || e.name.contains(['/', '\0']))
        {
            return Err("远端文件名无效".into());
        }
        Ok(entries)
    })
    .await
}

#[tauri::command]
pub async fn remote_read(
    state: State<'_, Remotes>,
    remote: String,
    path: String,
) -> Result<files::FileDocument, String> {
    run(state, remote, move |session| {
        files::decode_document(Path::new(&path), |limit| session.read(&path, limit))
    })
    .await
}

#[tauri::command]
pub async fn remote_pdf(
    state: State<'_, Remotes>,
    remote: String,
    path: String,
) -> Result<Response, String> {
    run(state, remote, move |session| {
        session.read(&path, files::PDF_LIMIT).map(Response::new)
    })
    .await
}

#[tauri::command]
pub async fn remote_save(
    state: State<'_, Remotes>,
    remote: String,
    path: String,
    content: String,
    revision: String,
) -> Result<String, String> {
    run(state, remote, move |session| {
        let original = session.read(&path, files::TEXT_LIMIT)?;
        let bytes = files::encode_document(&original, &content, &revision)?;
        session.request(
            json!({"op":"save","path":path,"revision":revision,"data":STANDARD.encode(&bytes)}),
            0,
        )?;
        Ok(files::revision(&bytes))
    })
    .await
}
