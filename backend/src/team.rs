use crate::{
    host::*,
    remote::Connection,
    settings::{configure, identity},
    sync::{lock, save},
    transport::{valid_id, Client, Scope},
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use data_encoding::BASE32_NOPAD;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    net::Ipv4Addr,
    path::PathBuf,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};
fn pin(ca: &str) -> Result<Vec<u8>> {
    let mut certs =
        rustls_pemfile::certs(&mut ca.as_bytes()).collect::<std::io::Result<Vec<_>>>()?;
    if certs.len() != 1 {
        return Err("邀请证书无效。".into());
    }
    Ok(Sha256::digest(certs.remove(0).as_ref())[..16].to_vec())
}
fn decode(code: &str) -> Result<(Ipv4Addr, u16, Vec<u8>, String, String)> {
    let code = code.trim().trim_end_matches('/').to_ascii_uppercase();
    let body = code
        .strip_prefix("KUROMIMI://JOIN/")
        .unwrap_or(&code)
        .strip_prefix("KM-")
        .ok_or("无效的邀请码。")?
        .replace('-', "");
    if body.len() > 360 {
        return Err("邀请码过长。".into());
    }
    let raw = BASE32_NOPAD.decode(body.as_bytes())?;
    if raw.len() < 39 {
        return Err("邀请码不完整。".into());
    }
    let ip = Ipv4Addr::new(raw[0], raw[1], raw[2], raw[3]);
    let port = u16::from_be_bytes([raw[4], raw[5]]);
    let id = std::str::from_utf8(&raw[38..])?;
    if !(ip.is_private() || raw[0] == 100 && (64..128).contains(&raw[1]))
        || port == 0
        || !valid_id(id)
        || id.len() > 64
    {
        return Err("无效的邀请地址。".into());
    }
    Ok((
        ip,
        port,
        raw[6..22].to_vec(),
        URL_SAFE_NO_PAD.encode(&raw[22..38]),
        id.into(),
    ))
}
fn encode(s: &Scope, secret: &str) -> Result<String> {
    let mut raw = s.address.parse::<Ipv4Addr>()?.octets().to_vec();
    raw.extend(s.port.to_be_bytes());
    raw.extend(pin(&s.ca)?);
    raw.extend(URL_SAFE_NO_PAD.decode(secret)?);
    raw.extend(s.id.as_bytes());
    let mut code = "KM".to_owned();
    for part in BASE32_NOPAD.encode(&raw).as_bytes().chunks(8) {
        code.push('-');
        code.push_str(std::str::from_utf8(part)?);
    }
    decode(&code)?;
    Ok(code)
}
fn queue(h: &Host) -> PathBuf {
    h.root.join("private").join(if cfg!(windows) {
        format!("join-{}.url", h.client)
    } else {
        "join.url".into()
    })
}
pub fn receive(h: &Host, link: &str) -> Result<()> {
    let code = link
        .strip_prefix("kuromimi://join/")
        .ok_or("Invalid invitation")?
        .trim_end_matches('/');
    decode(code)?;
    let file = queue(h);
    if file.is_symlink() {
        return Err("Linked inbox".into());
    }
    let tmp = tempfile::NamedTempFile::new_in(h.root.join("private"))?;
    fs::write(tmp.path(), code)?;
    tmp.persist(file)?;
    Ok(())
}
fn address(p: &Value) -> Result<String> {
    let host = field(p, "host")?;
    let port = p["port"].as_u64().unwrap_or(22);
    Ok(if port == 22 {
        host.into()
    } else {
        format!("[{host}]:{port}")
    })
}
fn host_key(h: &Host, p: &Value) -> Result<String> {
    let known = h.root.join("private/known_hosts");
    if !known.exists() {
        return Ok(String::new());
    }
    let scan = Command::new("ssh-keygen")
        .args(["-F", &address(p)?, "-f"])
        .arg(known)
        .output()?;
    let mut key = String::new();
    for line in String::from_utf8(scan.stdout)?.lines() {
        let parts = line.split_whitespace().collect::<Vec<_>>();
        if parts.first() == Some(&"@revoked") {
            return Err("SSH 主机密钥已撤销。".into());
        }
        if parts.len() > 2 && parts[1] == "ssh-ed25519" {
            let found = parts[1..3].join(" ");
            if !key.is_empty() && key != found {
                return Err("SSH 主机身份冲突。".into());
            }
            key = found;
        }
    }
    Ok(key)
}
pub fn onboard(h: &Host, doc: &Value, expected: Option<&Value>) -> Result<()> {
    let name = field(doc, "server")?;
    let ws = field(doc, "workspace")?;
    let mut profile = doc["profile"].clone();
    if !valid_id(name)
        || !name.is_ascii()
        || !ws.starts_with('/')
        || !matches!(profile["transport"].as_str(), Some("linux" | "windows-wsl"))
    {
        return Err("请检查开发配置。".into());
    }
    let cfg = h.root.join("config/servers.json");
    let guard = lock(&h.root.join("config/servers.lock"))?;
    guard.lock()?;
    let mut profiles = optional(&cfg)?;
    if let Some(old) = profiles.get(name) {
        let upgrade = expected.is_some()
            && old["transport"] == "shared"
            && old["workspace"] == ws
            && old["id"] == doc["id"];
        if !upgrade
            && [
                "host",
                "user",
                "transport",
                "linux_user",
                "distribution",
                "port",
            ]
            .iter()
            .any(|k| old[*k] != profile[*k])
        {
            return Err("已有连接配置不同。".into());
        }
    }
    if profile["identity_file"].as_str().is_none_or(str::is_empty) {
        profile["identity_file"] = json!("private/id_ed25519");
    }
    let mut identity_file = h.root.join(field(&profile, "identity_file")?);
    if let Some(rel) = field(&profile, "identity_file")?.strip_prefix("~/") {
        identity_file = std::env::home_dir().ok_or("Invalid home")?.join(rel)
    }
    if !identity_file.is_file() {
        return Err("请选择已授权的 SSH 身份文件。".into());
    }
    profile["identity_file"] = json!(identity_file);
    let key = field(doc, "host_key")?;
    let prior = host_key(h, &profile)?;
    if !key
        .strip_prefix("ssh-ed25519 ")
        .is_some_and(|v| STANDARD.decode(v).is_ok_and(|b| b.len() == 51))
        || !prior.is_empty() && prior != key
    {
        return Err("请检查 SSH 主机身份。".into());
    }
    let known = h.root.join("private/known_hosts");
    if known.is_symlink() {
        return Err("Linked host file".into());
    }
    let line = format!("{} {key}\n", address(&profile)?);
    // Verify the full identity and service descriptor in a temporary profile first.
    let tmp = tempfile::tempdir_in(h.root.join("cache"))?;
    fs::create_dir(tmp.path().join("private"))?;
    fs::write(tmp.path().join("private/known_hosts"), &line)?;
    let mut trial = Host::new()?;
    trial.root = tmp.path().to_owned();
    let mut one = json!({});
    one[name] = profile.clone();
    configure(&trial, &one)?;
    crate::settings::bridge(&trial, name, &profile)?;
    let data =
        Connection::default().rpc(&trial, name, ws, &profile, "workspace_status", &json!({}))?;
    if data["id"] != doc["id"]
        || data["workspace"] != ws
        || expected.is_some_and(|v| {
            ["address", "port", "ca"]
                .iter()
                .any(|k| data["syncService"][*k] != v[*k])
        })
    {
        return Err("SSH 与邀请工作区不匹配。".into());
    }
    if prior.is_empty() {
        use std::io::Write;
        writeln!(
            fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(known)?,
            "\n{line}"
        )?;
    }
    profiles[name] = profile;
    configure(h, &profiles)?;
    save(&cfg, &profiles)?;
    if data["syncService"].is_object() {
        h.enroll(name, ws, field(doc, "id")?, &data["syncService"])?;
    }
    let mut env = optional(&h.root.join("config/environments.json"))?;
    env[format!("{name}:{ws}")] = doc["environment"].clone();
    save(&h.root.join("config/environments.json"), &env)?;
    save(
        &h.root.join("config/state.json"),
        &json!({"server":name,"workspace":ws}),
    )?;
    identity(h)?;
    Ok(())
}
impl Host {
    pub fn team(&self, a: &Value) -> Result<Value> {
        let action = field(a, "action")?;
        let mut d: Value = serde_json::from_str(a["content"].as_str().unwrap_or("{}"))?;
        let pending = self.root.join("private/join-pending.json");
        let path = queue(self);
        if matches!(action, "inbox" | "dismiss" | "forget") {
            let _guard = self.shared_lock()?;
            let mut tasks = optional(&pending)?;
            if path.is_symlink() {
                return Err("Linked inbox".into());
            }
            let code = if path.exists() {
                fs::read_to_string(&path)?
            } else {
                String::new()
            };
            if action == "inbox" {
                let entries=tasks.as_object().ok_or("Invalid inbox")?.iter().map(|(id,t)|json!({"id":id,"workspace":t["workspace"],"expires":t["expires"]})).collect::<Vec<_>>();
                return Ok(result(json!({"pending":entries,"link":code})));
            }
            if action == "forget" {
                tasks
                    .as_object_mut()
                    .ok_or("Invalid inbox")?
                    .remove(field(&d, "id")?);
                save(&pending, &tasks)?;
                return Ok(result(json!({})));
            }
            let claimed = !code.is_empty() && d["code"] == code;
            if claimed {
                fs::remove_file(path)?;
            }
            return Ok(result(json!({"claimed":claimed})));
        }
        let config = self.root.join("config");
        let servers = config.join("servers.json");
        if matches!(
            action,
            "create" | "list" | "withdraw" | "accept" | "reject" | "develop"
        ) {
            let name = field(a, "server")?;
            let ws = field(a, "workspace")?;
            let client = self
                .pool
                .connect(Scope::load(self, a)?.ok_or("请先连接工作区。")?)?;
            let profile = read(&servers)?[name].take();
            if action == "develop" {
                let info = client.packet("summary", &[], None)?;
                if profile["transport"] != "shared"
                    || !matches!(info["role"].as_str(), Some("experiment" | "full"))
                {
                    return Err("请先申请开发权限。".into());
                }
                let mut doc = read(&self.root.join(format!("private/join-{name}.json")))?;
                if doc["workspace"] != ws || doc["id"] != client.scope.id {
                    return Err("请核对工作区归属。".into());
                }
                doc["server"] = json!(name);
                doc["profile"]["identity_file"] = d["identity"].clone();
                onboard(
                    self,
                    &doc,
                    Some(&read(&config.join(format!("sync-{name}.json")))?),
                )?;
                return Ok(result(
                    json!({"state":"accepted","server":name,"workspace":ws,"role":info["role"],"shared":false}),
                ));
            }
            if profile["transport"] == "shared" {
                return Err("请通过 SSH 管理权限。".into());
            }
            let mut req = json!({"workspace":ws});
            for k in ["role", "invite", "request", "hours", "limit"] {
                if let Some(v) = d.get(k) {
                    req[k] = v.clone();
                }
            }
            if action == "create" {
                let mut p = json!({"port":profile["port"].as_u64().unwrap_or(22),"transport":profile["transport"].as_str().unwrap_or("windows-wsl")});
                for k in ["host", "user", "linux_user", "distribution"] {
                    if let Some(v) = profile.get(k) {
                        p[k] = v.clone()
                    }
                }
                let env = optional(&config.join("environments.json"))?;
                req["profile"] = json!({"schema":"kuromimi/1","server":name,"profile":p,"id":client.scope.id,"workspace":ws,"environment":env[format!("{name}:{ws}")].as_str().unwrap_or("system"),"host_key":host_key(self,&profile)?});
                encode(&client.scope, "AAAAAAAAAAAAAAAAAAAAAA")?;
            }
            let mut response = client.invite(action, req)?;
            if action == "create" {
                let code = encode(&client.scope, field(&response, "secret")?)?;
                response.as_object_mut().unwrap().remove("secret");
                response["link"] = json!(format!("kuromimi://join/{code}"));
                response["code"] = json!(code);
            }
            return Ok(result(response));
        }
        if !matches!(action, "preview" | "apply" | "status") {
            return Err("无效的邀请操作。".into());
        }
        if action == "status" {
            let tasks = optional(&pending)?;
            let id = field(&d, "id")?;
            if tasks.get(id).is_none() {
                return Ok(result(json!({"state":"handled"})));
            }
            d = tasks[id].clone();
        }
        let code = field(&d, "code")?;
        let (ip, port, expected, secret, id) = decode(code)?;
        let task = format!("{:x}", Sha256::digest(secret.as_bytes()));
        if action == "status"
            && d["expires"].as_u64().unwrap_or_default()
                <= SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs()
        {
            let _guard = self.shared_lock()?;
            let mut tasks = optional(&pending)?;
            tasks.as_object_mut().ok_or("Invalid inbox")?.remove(&task);
            save(&pending, &tasks)?;
            return Ok(result(json!({"state":"expired"})));
        }
        // Bootstrap only the public CA. No application data is sent until its invitation pin matches.
        let ca = Command::new("curl")
            .args([
                "-q",
                "--noproxy",
                "*",
                "--silent",
                "--fail",
                "--max-time",
                "6",
                "--max-filesize",
                "8192",
                "--insecure",
                &format!("https://{ip}:{port}/v1/issuer"),
            ])
            .output()?;
        if !ca.status.success() || ca.stdout.len() > 8192 {
            return Err("无法取得公共证书。".into());
        }
        let ca = String::from_utf8(ca.stdout)?;
        if pin(&ca)? != expected {
            return Err("邀请与证书不符。".into());
        }
        let mut scope = Scope {
            address: ip.to_string(),
            port,
            id: id.clone(),
            ca: ca.clone(),
            workspace: String::new(),
            device: identity(self)?,
            key: self.root.join("private/publication"),
        };
        let mut reply = Client::new(scope.clone())?.invite(action, json!({"secret":secret}))?;
        reply["host"] = json!(ip.to_string());
        if action == "preview" {
            reply
                .as_object_mut()
                .ok_or("Invalid response")?
                .remove("profile");
            return Ok(result(reply));
        }
        let ws = field(&reply, "workspace")?.to_owned();
        if reply["state"] == "accepted" {
            let mut doc = reply["profile"].take();
            let mut name = field(&doc, "server")?.to_owned();
            if !valid_id(&name)
                || !name.is_ascii()
                || !ws.starts_with('/')
                || ws.contains(['\r', '\n'])
                || ws.split('/').any(|s| s == "..")
                || doc["workspace"] != ws
                || doc["id"] != id
            {
                return Err("邀请工作区不匹配。".into());
            }
            scope.workspace = ws.clone();
            let role = Client::new(scope)?.packet("summary", &[], None)?["role"].take();
            let desc = json!({"address":ip.to_string(),"port":port,"ca":ca,"workspaces":{(ws.clone()):id}});
            {
                let _guard = self.shared_lock()?;
                let mut profiles = optional(&servers)?;
                let mut file = config.join(format!("sync-{name}.json"));
                if profiles.get(&name).is_some() && optional(&file)? != desc {
                    name = format!("{}-{}", name, &task[..10]);
                    file = config.join(format!("sync-{name}.json"));
                }
                if (file.exists() || profiles.get(&name).is_some()) && optional(&file)? != desc {
                    return Err("已存在其他服务器配置。".into());
                }
                if profiles.get(&name).is_none() {
                    profiles[&name] =
                        json!({"transport":"shared","workspace":ws,"id":id,"host":ip.to_string()});
                    save(&file, &desc)?;
                    save(&servers, &profiles)?;
                }
                doc["server"] = json!(name);
                save(&self.root.join(format!("private/join-{name}.json")), &doc)?;
                save(
                    &config.join("state.json"),
                    &json!({"server":name,"workspace":ws}),
                )?;
            }
            let mut shared = read(&servers)?[&name]["transport"] == "shared";
            if shared
                && d["develop"] == true
                && matches!(role.as_str(), Some("full" | "experiment"))
            {
                doc["profile"]["identity_file"] = d["identity"].clone();
                shared = onboard(self, &doc, Some(&desc)).is_err();
            }
            reply = json!({"state":"accepted","server":name,"workspace":ws,"role":role,"shared":shared});
        }
        let _guard = self.shared_lock()?;
        let mut tasks = optional(&pending)?;
        if reply["state"] == "pending" {
            tasks[&task] = json!({"code":code,"workspace":ws,"expires":reply["expires"],"develop":d["develop"]});
        } else {
            tasks.as_object_mut().ok_or("Invalid inbox")?.remove(&task);
        }
        save(&pending, &tasks)?;
        Ok(result(reply))
    }
}
