// Native host APIs only. No access to private host databases.
use crate::host::*;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};
pub struct Codex {
    child: Child,
    rx: mpsc::Receiver<Value>,
    number: u64,
}
impl Drop for Codex {
    fn drop(&mut self) {
        self.child.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Codex {
    pub fn start(h: &Host) -> Result<Self> {
        let saved = h.root.join("private/codex-path.txt");
        let mut cmd = Command::new(if saved.is_file() && !saved.is_symlink() {
            std::fs::read_to_string(saved)?.trim().to_owned()
        } else {
            "codex".into()
        });
        let mut child = cmd
            .args(["app-server", "--listen", "stdio://"])
            .current_dir(&h.root)
            .env_remove("CODEX_THREAD_ID")
            .env_remove("CODEX_TURN_ID")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for row in BufReader::new(stdout)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Ok(v) = serde_json::from_str::<Value>(&row) {
                    if v.get("id").is_some() && tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        let mut api = Self {
            child,
            rx,
            number: 0,
        };
        api.call("initialize",json!({"clientInfo":{"name":"kuromimi","version":h.catalog["initialize"]["serverInfo"]["version"]},"capabilities":{"experimentalApi":true}}))?;
        writeln!(
            api.child.stdin.as_mut().unwrap(),
            "{}",
            json!({"method":"initialized","params":{}})
        )?;
        Ok(api)
    }
    pub fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.number += 1;
        writeln!(
            self.child.stdin.as_mut().unwrap(),
            "{}",
            json!({"id":self.number,"method":method,"params":params})
        )?;
        let msg = self.rx.recv_timeout(Duration::from_secs(23))?;
        if msg["id"] == self.number
            && method == "thread/read"
            && msg["error"]["code"] == -32600
            && msg["error"]["message"]
                .as_str()
                .is_some_and(|s| s.starts_with("thread not found:"))
        {
            return Err(
                std::io::Error::new(std::io::ErrorKind::NotFound, "对话映射已失效。").into(),
            );
        }
        if msg["id"] != self.number || msg.get("result").is_none() {
            return Err(format!("Codex 未确认操作 {method}。").into());
        }
        Ok(msg["result"].clone())
    }
    pub fn verify(&mut self, tid: &str, root: &Path, project: &str) -> Result<Value> {
        let thread = self.call("thread/read", json!({"threadId":tid,"includeTurns":false}))?
            ["thread"]
            .take();
        if thread["id"] != tid
            || Path::new(field(&thread, "cwd")?).canonicalize()? != root.canonicalize()?
        {
            return Err("Codex 对话归属不匹配。".into());
        }
        let actual = thread["projectId"].as_str().unwrap_or_default();
        if !actual.is_empty() && actual != project {
            let mut cursor = Value::Null;
            loop {
                let page = self.call("project/list", json!({"cursor":cursor}))?;
                if let Some(hit) = page["data"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|p| p["id"] == actual)
                {
                    if hit["roots"].as_array().is_some_and(|r| r.len() == 1)
                        && Path::new(field(&hit["roots"][0], "path")?).canonicalize()?
                            == root.canonicalize()?
                    {
                        break;
                    }
                    return Err("Codex 项目归属不匹配。".into());
                }
                cursor = page["nextCursor"].clone();
                if !cursor.is_string() {
                    return Err("请核对 Codex 项目。".into());
                }
            }
        }
        Ok(thread)
    }
    pub fn restrict(&mut self, tid: &str, res: &Value, theory: bool) -> Result<()> {
        if res["thread"]["id"] != tid
            || res["sandbox"]["type"] != "readOnly"
            || res["sandbox"]["networkAccess"] == true
            || res["approvalPolicy"] != "never"
        {
            return Err("Codex 未确认只读权限。".into());
        }
        let mut disabled = res["disabledPluginIds"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        disabled.retain(|v| v != "kuromimi@kuromimi-local" && v != "kuromimi");
        if !theory {
            disabled.extend([json!("kuromimi@kuromimi-local"), json!("kuromimi")]);
        }
        self.call("thread/settings/update",json!({"threadId":tid,"environments":[],"disabledPluginIds":disabled,"approvalPolicy":"never","sandboxPolicy":{"type":"readOnly","networkAccess":false}}))?;
        Ok(())
    }
    pub fn inject(&mut self, tid: &str, parts: Vec<Value>) -> Result<()> {
        if !parts.is_empty() {
            self.call("thread/inject_items",json!({"threadId":tid,"items":[{"type":"message","role":"developer","content":parts}]}))?;
        }
        Ok(())
    }
}
pub fn agy(method: &str, body: Value) -> Result<Value> {
    let addr = std::env::var("ANTIGRAVITY_LS_ADDRESS")?;
    let host = addr
        .strip_prefix("localhost:")
        .map(|p| format!("127.0.0.1:{p}"))
        .unwrap_or(addr)
        .parse::<std::net::SocketAddr>()?;
    if !host.ip().is_loopback() {
        return Err("请选择本机 Antigravity 服务。".into());
    }
    let token = std::env::var("ANTIGRAVITY_CSRF_TOKEN")?;
    let api = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(14))
        .build();
    let response = api
        .post(&format!(
            "http://{host}/product.v1.ConversationService/{method}"
        ))
        .set("Connect-Protocol-Version", "1")
        .set("x-antigravity-csrf-token", &token)
        .send_json(body)
        .map_err(|_| format!("Antigravity 未确认操作 {method}。"))?
        .into_string()?;
    let mut result: Value = if response.is_empty() {
        json!({})
    } else {
        serde_json::from_str(&response)?
    };
    Ok(result
        .get_mut("conversation")
        .map(Value::take)
        .unwrap_or(result))
}
pub fn launch(target: &str) -> Result<()> {
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("rundll32.exe");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(not(windows))]
    let mut cmd = Command::new(if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    });
    if !cmd
        .arg(target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?
        .success()
    {
        return Err("无法打开本机应用。".into());
    }
    Ok(())
}
