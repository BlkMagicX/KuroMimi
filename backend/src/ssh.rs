// A private pipe between a single host adapter and its scoped remote helper.
// The MCP input never enters this protocol. Each read carries a fresh proof.
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver, Sender},
    thread,
    time::Duration,
};

struct Channel {
    child: Child,
    requests: Sender<(String, Vec<std::fs::File>)>,
    results: Receiver<String>,
}
impl Drop for Channel {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Channel {
    fn open(spec: &Value) -> io::Result<Self> {
        let field = |k: &str| {
            spec[k]
                .as_str()
                .ok_or_else(|| io::Error::other("missing read scope"))
        };
        let mut child = Command::new("ssh")
            .args([
                "-T",
                "-F",
                field("config")?,
                "-o",
                "BatchMode=yes",
                "--",
                field("host")?,
                field("command")?,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut stdin = child.stdin.take().unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        let (requests, rx) = mpsc::channel::<(String, Vec<std::fs::File>)>();
        let (tx, results) = mpsc::channel();
        // Both a blocked pipe write and a blocked read must be interruptible.
        thread::spawn(move || {
            let mut status = String::new();
            if stdout.read_line(&mut status).is_err() {
                return;
            }
            match status.trim() {
                "install" => {
                    // Wait for the remote installer to close its buffered input
                    // before sending the first JSON line on the same stream.
                    status.clear();
                    if stdin.write_all(crate::remote::HELPER).is_err()
                        || stdout.read_line(&mut status).is_err()
                        || status.trim() != "ready"
                    {
                        return;
                    }
                }
                "ready" => (),
                _ => return,
            }
            for (request, mut sources) in rx {
                let mut line = String::new();
                if writeln!(stdin, "{request}").is_err()
                    || sources
                        .iter_mut()
                        .any(|source| io::copy(source, &mut stdin).is_err())
                    || stdout.read_line(&mut line).unwrap_or(0) == 0
                    || tx.send(line).is_err()
                {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            requests,
            results,
        })
    }
}
#[derive(Default)]
pub struct Session {
    spec: Value,
    channel: Option<Channel>,
}
impl Session {
    // A mutation owns a fresh process. It cannot enter the reconnect loop.
    pub fn once(spec: &Value, request: &Value, sources: Vec<std::fs::File>) -> io::Result<Value> {
        let streaming = !sources.is_empty();
        let ch = Channel::open(spec)?;
        ch.requests
            .send((request.to_string(), sources))
            .map_err(io::Error::other)?;
        let line = ch
            .results
            .recv_timeout(Duration::from_secs(if streaming {
                1800
            } else if matches!(request[0].as_str(), Some("run_command" | "plot_figure" | "validate_figure")) {
                310
            } else {
                65
            }))
            .map_err(io::Error::other)?;
        Ok(serde_json::from_str(&line)?)
    }

    pub fn read(&mut self, frame: &Value) -> Value {
        let request = &frame["sshRead"];
        if !matches!(
            request[0].as_str(),
            Some(
                "list_workspaces"
                    | "list_environments"
                    | "monitor_frame"
                    | "gpu_status"
                    | "dashboard"
                    | "list_sessions"
                    | "terminal_output"
                    | "explore_documents"
                    | "occam_scan"
                    | "archive_list"
                    | "explore_state"
                    | "explore_conclusion_read"
                    | "explore_read"
                    | "explore_files"
                    | "published_inventory"
                    | "review_inventory"
                    | "workspace_status"
                    | "panel_start"
                    | "list_files"
                    | "read_file"
                    | "search_files"
                    | "experiment_status"
                    | "list_experiments"
            )
        ) {
            return json!({"error":"Invalid read operation"});
        }
        if let Some(spec) = frame.get("scope") {
            self.channel = None;
            self.spec = spec.clone();
        }
        // Retry only a disconnected, previously established read channel.
        let reused = self.channel.is_some();
        for attempt in 0..=usize::from(reused) {
            if self.channel.is_none() {
                self.channel = Channel::open(&self.spec).ok()
            }
            let Some(ch) = self.channel.as_ref() else {
                break;
            };
            if ch.requests.send((request.to_string(), vec![])).is_ok() {
                match ch.results.recv_timeout(Duration::from_secs(65)) {
                    Ok(line) => {
                        if let Ok(result) = serde_json::from_str(&line) {
                            return result;
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        self.channel = None;
                        break;
                    }
                    Err(_) => (),
                }
            }
            self.channel = None;
            if attempt > 0 {
                break;
            }
        }
        json!({"error":"SSH 读取中断，请检查工作区连接。"})
    }
}
