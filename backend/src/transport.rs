use crate::host::*;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
pub fn encode(s: &str) -> String {
    let mut out = String::new();
    for c in s.bytes() {
        if c.is_ascii_alphanumeric() || b"-._~".contains(&c) {
            out.push(c as char)
        } else {
            out.push_str(&format!("%{c:02X}"))
        }
    }
    out
}
#[derive(PartialEq, Clone)]
pub struct Scope {
    pub address: String,
    pub port: u16,
    pub id: String,
    pub workspace: String,
    pub ca: String,
    pub key: PathBuf,
    pub device: String,
}
impl Scope {
    pub fn load(h: &Host, a: &Value) -> Result<Option<Self>> {
        let server = field(a, "server")?;
        let workspace = field(a, "workspace")?;
        let path = h.root.join("config").join(format!("sync-{server}.json"));
        if !path.try_exists()? {
            return Ok(None);
        }
        let profiles = read(&h.root.join("config/servers.json"))?;
        let server_info = &profiles[server];
        if !valid_id(server) || !workspace.starts_with('/') || !server_info.is_object() {
            return Err("请重新选择服务器和工作区。".into());
        }
        let profile = read(&path)?;
        let id = field(&profile["workspaces"], workspace)?;
        if server_info["transport"] == "shared"
            && (server_info["workspace"] != workspace || server_info["id"] != id)
        {
            return Err("请重新选择已授权的工作区。".into());
        }
        if !valid_id(id) || a.get("id").is_some_and(|s| s != id) {
            return Err("请重新选择工作区。".into());
        }
        let address = field(&profile, "address")?.parse::<std::net::Ipv4Addr>()?;
        let port = profile["port"].as_u64().ok_or("Invalid port")?.try_into()?;
        let key = h.root.join("private/publication");
        let public = key.with_extension("pub");
        if key.is_symlink() || public.is_symlink() {
            return Err("请检查本机设备目录。".into());
        }
        if !key.exists()
            && !public.exists()
            && !Command::new("ssh-keygen")
                .args(["-q", "-t", "ed25519", "-C", "kuromimi", "-N", "", "-f"])
                .arg(&key)
                .stdin(Stdio::null())
                .output()?
                .status
                .success()
        {
            return Err("设备身份不可用".into());
        }
        let device = crate::remote::device(&key)?;
        Ok(Some(Self {
            address: address.to_string(),
            port,
            id: id.into(),
            workspace: workspace.into(),
            key,
            ca: field(&profile, "ca")?.into(),
            device,
        }))
    }
}
pub fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
}
pub struct Client {
    pub scope: Scope,
    agent: ureq::Agent,
    url: String,
    token: Mutex<Option<(Instant, String)>>,
}
impl Client {
    pub fn new(scope: Scope) -> Result<Self> {
        let mut roots = rustls::RootCertStore::empty();
        for cert in rustls_pemfile::certs(&mut scope.ca.as_bytes()) {
            roots.add(cert?)?
        }
        if roots.is_empty() {
            return Err("Missing pinned CA".into());
        }
        let tls = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
        let agent = ureq::AgentBuilder::new()
            .tls_config(Arc::new(tls))
            .redirects(0)
            .timeout_connect(Duration::from_secs(10))
            .timeout_read(Duration::from_secs(40))
            .timeout_write(Duration::from_secs(40))
            .build();
        let url = format!(
            "https://{}:{}/v1/{}/",
            scope.address,
            scope.port,
            encode(&scope.id)
        );
        Ok(Self {
            scope,
            agent,
            url,
            token: Mutex::new(None),
        })
    }
    fn login(&self) -> Result<String> {
        let mut auth = self.token.lock().unwrap();
        if let Some((since, t)) = &*auth {
            if since.elapsed() < Duration::from_secs(840) {
                return Ok(t.clone());
            }
        }
        let nonce: String = self
            .agent
            .get(&(self.url.clone() + "challenge"))
            .call()?
            .into_json()?;
        let mut cmd = Command::new("ssh-keygen")
            .args(["-Y", "sign", "-f"])
            .arg(&self.scope.key)
            .args(["-n", "kuromimi-sync"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        cmd.stdin
            .take()
            .unwrap()
            .write_all(json!(nonce).to_string().as_bytes())?;
        let signed = cmd.wait_with_output()?;
        if !signed.status.success() {
            return Err("设备签名失败。".into());
        }
        let body = json!({"device":self.scope.device,"nonce":nonce,"signature":String::from_utf8(signed.stdout)?});
        let token: String = self
            .agent
            .post(&(self.url.clone() + "login"))
            .send_json(body)?
            .into_json()?;
        *auth = Some((Instant::now(), token.clone()));
        Ok(token)
    }
    pub fn request(
        &self,
        route: &str,
        params: &[(&str, &str)],
        body: Option<&Value>,
    ) -> Result<ureq::Response> {
        self.request_range(route, params, body, None)
    }
    pub fn request_range(
        &self,
        route: &str,
        params: &[(&str, &str)],
        body: Option<&Value>,
        range: Option<(u64, u64)>,
    ) -> Result<ureq::Response> {
        for n in 0..2 {
            let token = self.login()?;
            let mut r = self
                .agent
                .request(
                    if body.is_some() { "POST" } else { "GET" },
                    &(self.url.clone() + route),
                )
                .set("Authorization", &format!("Bearer {token}"));
            for (k, v) in params {
                r = r.query(k, v)
            }
            if let Some((start, end)) = range {
                r = r.set("Range", &format!("bytes={start}-{end}"));
            }
            let response = if let Some(b) = body {
                r.send_json(b.clone())
            } else {
                r.call()
            };
            match response {
                Ok(res) if res.status() == if range.is_some() { 206 } else { 200 } => {
                    return Ok(res)
                }
                Err(ureq::Error::Status(401, _)) if n == 0 => {
                    let mut auth = self.token.lock().unwrap();
                    if auth.as_ref().is_some_and(|(_, old)| *old == token) {
                        *auth = None
                    }
                }
                Err(ureq::Error::Status(410, _)) if route == "activity" => {
                    return Err("stale subject".into())
                }
                Err(ureq::Error::Status(409, _)) => return Err("文件已更新，请刷新。".into()),
                Err(ureq::Error::Status(401 | 403, _)) => {
                    return Err("设备授权已变化，请核对工作区权限。".into())
                }
                _ => return Err("同步连接中断，请检查工作区。".into()),
            }
        }
        Err("同步连接失效。".into())
    }
    pub fn packet(
        &self,
        route: &str,
        params: &[(&str, &str)],
        body: Option<&Value>,
    ) -> Result<Value> {
        let data: Value = serde_json::from_reader(
            self.request(route, params, body)?
                .into_reader()
                .take(64 << 20),
        )?;
        if data["workspace"] != self.scope.workspace || data["id"] != self.scope.id {
            return Err("同步工作区与当前选择不符。".into());
        }
        Ok(data)
    }
    pub fn bytes(&self, route: &str, params: &[(&str, &str)], limit: u64) -> Result<Vec<u8>> {
        let r = self.request(route, params, None)?;
        let length = r
            .header("Content-Length")
            .ok_or("Missing size")?
            .parse::<u64>()?;
        if length > limit {
            return Err("文件超出预览上限。".into());
        }
        let mut buf = vec![];
        r.into_reader().take(limit + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 != length {
            return Err("读取不完整，请刷新。".into());
        }
        Ok(buf)
    }
}
#[derive(Default)]
pub struct Pool {
    clients: Mutex<Vec<Arc<Client>>>,
    feed: Mutex<Option<Arc<Feed>>>,
}
struct Feed {
    client: Arc<Client>,
    state: Mutex<(Instant, bool)>,
}
impl Pool {
    pub fn connect(&self, s: Scope) -> Result<Arc<Client>> {
        let mut clients = self.clients.lock().unwrap();
        if let Some(c) = clients.iter().find(|c| c.scope == s) {
            return Ok(c.clone());
        }
        let c = Arc::new(Client::new(s)?);
        if clients.len() >= 8 {
            clients.remove(0);
        }
        clients.push(c.clone());
        Ok(c)
    }
    pub fn heartbeat(&self) -> bool {
        let mut active = self.feed.lock().unwrap();
        let Some(feed) = active.clone() else {
            return false;
        };
        let mut state = feed.state.lock().unwrap();
        if state.0.elapsed() >= Duration::from_secs(16) {
            *active = None;
            return true;
        }
        state.0 = Instant::now();
        std::mem::take(&mut state.1)
    }
    pub fn subscribe(&self, client: Option<Arc<Client>>) {
        let mut active = self.feed.lock().unwrap();
        let Some(client) = client else {
            *active = None;
            return;
        };
        if active
            .as_ref()
            .is_some_and(|f| Arc::ptr_eq(&client, &f.client) && f.live())
        {
            return;
        }
        let feed = Arc::new(Feed {
            client,
            state: Mutex::new((Instant::now(), false)),
        });
        *active = Some(feed.clone());
        std::thread::spawn(move || {
            let mut since = String::new();
            while feed.live() && Arc::strong_count(&feed) > 1 {
                if let Ok(response) = feed.client.request(
                    "events",
                    &[("channel", "activity"), ("since", &since)],
                    None,
                ) {
                    for line in BufReader::new(response.into_reader())
                        .lines()
                        .map_while(std::result::Result::ok)
                    {
                        if !feed.live() || Arc::strong_count(&feed) == 1 {
                            return;
                        }
                        if let Some(rev) = line.strip_prefix("data: ") {
                            if rev != since {
                                since = rev.into();
                                feed.state.lock().unwrap().1 = true
                            }
                        }
                    }
                }
                feed.state.lock().unwrap().1 = true;
                std::thread::sleep(Duration::from_secs(5))
            }
        });
    }
}
impl Feed {
    fn live(&self) -> bool {
        self.state.lock().unwrap().0.elapsed() < Duration::from_secs(16)
    }
}

impl Host {
    pub fn enroll(
        &self,
        server: &str,
        workspace: &str,
        id: &str,
        descriptor: &Value,
    ) -> Result<()> {
        if !valid_id(id) {
            return Err("Invalid registration".into());
        }
        let path = self.root.join("config").join(format!("sync-{server}.json"));
        let updated = |old: Value| -> Result<Option<Value>> {
            let mut next = json!({"ca":field(descriptor,"ca")?,"address":field(descriptor,"address")?,"port":descriptor["port"],"workspaces":{}});
            if old.get("workspaces").is_some() {
                if !old["workspaces"].is_object() {
                    return Err("Invalid workspaces".into());
                }
                next["workspaces"] = old["workspaces"].clone();
            }
            next["workspaces"][workspace] = json!(id);
            Ok((next != old).then_some(next))
        };
        if updated(optional(&path)?)?.is_none() {
            return Ok(());
        }
        let _guard = self.shared_lock()?;
        if let Some(value) = updated(optional(&path)?)? {
            crate::sync::save(&path, &value)?
        }
        Ok(())
    }
}

impl Client {
    pub fn invite(&self, action: &str, mut body: Value) -> Result<Value> {
        let nonce: String = self
            .agent
            .get(&format!("{}challenge", self.url))
            .call()?
            .into_json()?;
        body["action"] = json!(action);
        body["nonce"] = json!(nonce);
        use base64::{engine::general_purpose::STANDARD, Engine};
        let payload = json!(STANDARD.encode(serde_json::to_vec(&body)?));
        let signature = crate::remote::sign(&self.scope.key, &payload, "kuromimi-invite")?;
        let proof = json!({"device":self.scope.device,"body":payload,"signature":signature});
        let res = self
            .agent
            .post(&format!("{}invite", self.url))
            .send_json(proof)
            .map_err(|_| "邀请无效或权限已变化。")?;
        Ok(serde_json::from_reader(res.into_reader().take(1 << 20))?)
    }
}
