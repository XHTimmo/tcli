//! OpenSSH runs this executable as SSH_ASKPASS. Only the helper sees the
//! prompt and response over a per-connection authenticated loopback socket.
use crate::err;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    process::Command,
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};
use tauri::ipc::Channel;

const PORT: &str = "TCLI_ASKPASS_PORT";
const TOKEN: &str = "TCLI_ASKPASS_TOKEN";
const WAIT: Duration = Duration::from_secs(120);

pub fn helper() {
    if let (Ok(port), Ok(token)) = (std::env::var(PORT), std::env::var(TOKEN)) {
        let run = || -> Option<()> {
            let mut stream =
                TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port.parse().ok()?)).ok()?;
            stream.set_read_timeout(Some(WAIT)).ok()?;
            let prompt = std::env::args_os().nth(1)?.to_string_lossy().into_owned();
            writeln!(stream, "{}", serde_json::json!([token, prompt])).ok()?;
            let answer: Option<String> = serde_json::from_reader(stream).ok()?;
            println!("{}", answer?);
            Some(())
        };
        std::process::exit(if run().is_some() { 0 } else { 1 });
    }
}

type Reply = mpsc::Sender<Option<String>>;
#[derive(Default, Clone)]
pub struct Prompt(Arc<Mutex<Option<Reply>>>);

#[tauri::command]
pub fn ssh_answer(state: tauri::State<Prompt>, answer: Option<String>) -> Result<(), String> {
    if let Some(reply) = state.0.lock().map_err(err)?.take() {
        let _ = reply.send(answer);
    }
    Ok(())
}

pub struct Askpass(Arc<()>);
impl Askpass {
    pub fn start(
        command: &mut Command,
        token: String,
        channel: Channel<String>,
        prompt: Prompt,
    ) -> Result<Self, String> {
        let socket = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).map_err(err)?;
        socket.set_nonblocking(true).map_err(err)?;
        command
            .env("SSH_ASKPASS", std::env::current_exe().map_err(err)?)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env(PORT, socket.local_addr().map_err(err)?.port().to_string())
            .env(TOKEN, &token);
        let guard = Self(Arc::new(()));
        let active = Arc::downgrade(&guard.0);
        std::thread::spawn(move || {
            while active.upgrade().is_some() {
                let Ok((stream, _)) = socket.accept() else {
                    std::thread::sleep(Duration::from_millis(60));
                    continue;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                let mut line = String::new();
                if BufReader::new((&stream).take(16384))
                    .read_line(&mut line)
                    .is_err()
                {
                    continue;
                }
                let Ok((key, message)) = serde_json::from_str::<(String, String)>(&line) else {
                    continue;
                };
                if key != token {
                    continue;
                }
                let (tx, rx) = mpsc::channel();
                let Ok(mut slot) = prompt.0.lock() else {
                    break;
                };
                if slot.is_some() {
                    continue;
                }
                *slot = Some(tx);
                drop(slot);
                if channel.send(message).is_err() {
                    break;
                }
                let answer = rx.recv_timeout(WAIT).ok().flatten();
                if let Ok(mut slot) = prompt.0.lock() {
                    slot.take();
                }
                let _ = serde_json::to_writer(&stream, &answer);
                if answer.is_none() {
                    break;
                }
            }
        });
        Ok(guard)
    }
}
