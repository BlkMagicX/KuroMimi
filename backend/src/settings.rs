use crate::{
    desktop::launch,
    host::*,
    reader::{windows_part, Local},
    remote::{device, Connection},
    sync::{lock, save},
    transport::{encode, valid_id},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
fn store(path: &Path, text: &str) -> Result<()> {
    if path.is_symlink() {
        return Err("Linked settings".into());
    }
    let f = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid path")?)?;
    fs::write(f.path(), text)?;
    f.persist(path)?;
    Ok(())
}
pub fn identity(h: &Host) -> Result<String> {
    let dir = h.root.join("private");
    let key = dir.join("publication");
    let guard = lock(&dir.join("publication.lock"))?;
    guard.lock()?;
    if device(&key)?.is_empty() && !key.try_exists()? {
        if !Command::new("ssh-keygen")
            .args(["-q", "-t", "ed25519", "-C", "kuromimi", "-N", "", "-f"])
            .arg(&key)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .status()?
            .success()
        {
            return Err("无法创建设备身份。".into());
        }
    }
    device(&key)
}
fn component(s: &str) -> bool {
    s.starts_with(|c: char| c == '_' || c.is_ascii_alphanumeric())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
}
// SSH User is written as a quoted config value. WSL arguments also cross a shell.
fn account(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('-')
        && s.trim() == s
        && s.chars()
            .all(|c| c.is_alphanumeric() || " ._+-@".contains(c))
}
fn wsl_arguments(p: &Value, proxy: bool) -> Result<String> {
    let user = field(p, "linux_user")?;
    let distro = field(p, "distribution")?;
    if !account(user) || !account(distro) {
        return Err("请检查 WSL 环境。".into());
    }
    let quote = if proxy { r#"\""# } else { "\"" };
    let argument = |s: &str| {
        if s.contains(' ') {
            format!("{quote}{s}{quote}")
        } else {
            s.to_owned()
        }
    };
    Ok(format!(
        "wsl.exe -d {} -u {} --exec",
        argument(distro),
        argument(user)
    ))
}

fn path(p: &Path) -> Result<String> {
    let s = p.to_str().ok_or("Invalid path")?.replace('\\', "/");
    if s.contains(['"', '\r', '\n', '%']) {
        return Err("请检查 SSH 配置路径。".into());
    }
    Ok(s)
}
fn mux(dir: &Path) -> Result<String> {
    if cfg!(windows) || dir.as_os_str().len() > 52 {
        return Ok(String::new());
    }
    Ok(format!(
        "ControlMaster auto\n    ControlPersist 120\n    ControlPath \"{}/%C\"",
        path(dir)?
    ))
}
fn key_file(h: &Host, p: &Value) -> PathBuf {
    let raw = p["identity_file"].as_str().unwrap_or("private/id_ed25519");
    if let Some(rel) = raw.strip_prefix("~/") {
        std::env::home_dir().unwrap_or_default().join(rel)
    } else {
        h.root.join(raw)
    }
}
pub fn configure(h: &Host, profiles: &Value) -> Result<()> {
    let dir = h.root.join("private/vscode");
    fs::create_dir_all(&dir)?;
    let mut config = format!("Include \"{}/*.conf\"\n", path(&dir)?);
    for (name, p) in profiles.as_object().ok_or("Invalid profiles")? {
        if p["transport"] == "shared" {
            continue;
        }
        let host = field(p, "host")?;
        let user = field(p, "user")?;
        let port = p["port"].as_u64().unwrap_or(22);
        if !valid_id(name)
            || !account(user)
            || host.is_empty()
            || !host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || ".:-".contains(c))
            || !(1..=65535).contains(&port)
        {
            return Err("请检查服务器配置。".into());
        }
        if p["transport"] != "linux"
            && (!account(field(p, "linux_user")?) || !account(field(p, "distribution")?))
        {
            return Err("请检查 WSL 环境。".into());
        }
        let key = path(&key_file(h, p))?;
        let known = path(&h.root.join("private/known_hosts"))?;
        let mux = if p["transport"] == "linux" {
            mux(&dir)?
        } else {
            String::new()
        };
        config.push_str(&format!("Host kuromimi-{name}\n    HostName \"{host}\"\n    User \"{user}\"\n    Port {port}\n    IdentityFile \"{key}\"\n    IdentitiesOnly yes\n    UserKnownHostsFile \"{known}\"\n    StrictHostKeyChecking ask\n    ConnectTimeout 10\n    ServerAliveInterval 30\n    ServerAliveCountMax 3\n    {mux}\n    ForwardAgent no\n"));
    }
    store(&h.root.join("private/ssh_config"), &config)
}
pub fn bridge(h: &Host, name: &str, p: &Value) -> Result<()> {
    let dir = h.root.join("private/vscode");
    let dst = dir.join(format!("{name}.conf"));
    if p["transport"] == "linux" || dst.is_file() {
        return Ok(());
    }
    if p["transport"] == "shared" {
        return Err("此工作区仅支持共享同步。".into());
    }
    let user = field(p, "linux_user")?;
    let distro = field(p, "distribution")?;
    let port = p["wsl_ssh_port"].as_u64().unwrap_or(22);
    if !valid_id(name) || !account(user) || !account(distro) || !(1..=65535).contains(&port) {
        return Err("请检查 WSL 连接配置。".into());
    }
    fs::create_dir_all(&dir)?;
    let config = path(&h.root.join("private/ssh_config"))?;
    let data = Command::new("ssh")
        .args([
            "-T",
            "-F",
            &config,
            "-o",
            "BatchMode=yes",
            "--",
            &format!("kuromimi-{name}"),
            &format!(
                "{} cat /etc/ssh/ssh_host_ed25519_key.pub",
                wsl_arguments(p, false)?
            ),
        ])
        .stdin(Stdio::null())
        .output()?;
    if !data.status.success() {
        return Err("请检查 WSL SSH 主机公钥。".into());
    }
    let line = String::from_utf8(data.stdout)?;
    let mut fields = line.split_whitespace();
    let kind = fields.next().unwrap_or_default();
    let key = fields.next().unwrap_or_default();
    if kind != "ssh-ed25519" || STANDARD.decode(key)?.len() != 51 {
        return Err("WSL 主机公钥格式错误。".into());
    }
    let alias = format!("kuromimi-wsl.{name}");
    let known = dir.join(format!("{name}.hosts"));
    let private = path(&key_file(h, p))?;
    store(&known, &format!("{alias} {kind} {key}\n"))?;
    let proxy = wsl_arguments(p, true)?;
    store(&dst,&format!("Host {alias}\n    HostName 127.0.0.1\n    User \"{user}\"\n    Port {port}\n    ProxyCommand ssh -T -F \"{config}\" -o BatchMode=yes kuromimi-{name} {proxy} nc 127.0.0.1 {port}\n    IdentityFile \"{private}\"\n    IdentitiesOnly yes\n    BatchMode yes\n    ForwardAgent no\n    HostKeyAlias {alias}\n    UserKnownHostsFile \"{}\"\n    StrictHostKeyChecking yes\n    ConnectTimeout 45\n    ServerAliveInterval 30\n    {}\n",path(&known)?,mux(&dir)?))
}
impl Connection {
    pub fn workspaces(&mut self, h: &Host, a: &Value) -> Result<Value> {
        let server = field(a, "server")?;
        let profiles = read(&h.root.join("config/servers.json"))?;
        let p = &profiles[server];
        if let Some(v) = h.shared("list_workspaces", a, false)? {
            return Ok(v);
        }
        bridge(h, server, p)?;
        Ok(text_result(self.rpc(
            h,
            server,
            "/",
            p,
            "list_workspaces",
            &json!({}),
        )?))
    }
    pub fn settings(&mut self, h: &Host, name: &str, a: &Value) -> Result<Value> {
        let server = field(a, "server")?;
        let config = h.root.join("config");
        if name == "explore_device" {
            return Ok(result(json!({"device":identity(h)?})));
        }
        if name == "connect_server" {
            return self.workspaces(h, a);
        }
        let file = config.join("servers.json");
        if matches!(name, "add_server" | "update_server") {
            let guard = lock(&config.join("servers.lock"))?;
            guard.lock()?;
            let mut profiles = optional(&file)?;
            if profiles.get(server).is_some() != (name == "update_server")
                || profiles[server]["transport"] == "shared"
            {
                return Err("请核对服务器名称。".into());
            }
            let mut p = profiles.get(server).cloned().unwrap_or(json!({}));
            for (k, v) in a.as_object().unwrap() {
                if k != "server" {
                    p[k] = v.clone();
                }
            }
            if p["identity_file"].is_string() && !key_file(h, &p).is_file() {
                return Err("请选择现有 SSH 密钥文件。".into());
            }
            profiles[server] = p;
            configure(h, &profiles)?;
            save(&file, &profiles)?;
            for suffix in ["conf", "hosts"] {
                let path = h.root.join(format!("private/vscode/{server}.{suffix}"));
                if path.is_file() {
                    fs::remove_file(path)?;
                }
            }
            return h.profiles(&json!({}));
        }
        let ws = field(a, "workspace")?;
        let profiles = read(&file)?;
        let p = &profiles[server];
        if name == "monitor_sessions" {
            let data = self.read(h, "list_sessions", a)?.ok_or("未选择工作区。")?;
            let mut list = vec![];
            for n in data["structuredContent"]["sessions"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                let args = [
                    h.root
                        .join(if cfg!(windows) {
                            "kuromimi.ps1"
                        } else {
                            "kuromimi"
                        })
                        .display()
                        .to_string(),
                    "--server".into(),
                    server.into(),
                    "--workspace".into(),
                    ws.into(),
                    "monitor".into(),
                    "--terminal".into(),
                    n.into(),
                ];
                let cmd = args
                    .iter()
                    .map(|s| {
                        format!(
                            "'{}'",
                            s.replace('\'', if cfg!(windows) { "''" } else { "'\"'\"'" })
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(" ");
                list.push(
                    json!({"name":n,"command":if cfg!(windows){format!("& {cmd}")}else{cmd}}),
                );
            }
            return Ok(text_result(json!({"sessions":list})));
        }
        let mut area = json!({"server":server,"workspace":ws});
        if name == "open_workspace"
            && ws.as_bytes().get(1) == Some(&b':')
            && ws.as_bytes()[0].is_ascii_alphabetic()
        {
            area["workspace"] = json!(format!(
                "/mnt/{}/{}",
                ws[..1].to_lowercase(),
                ws[2..].replace('\\', "/").trim_start_matches('/')
            ));
        }
        let mut status = match h.shared("workspace_status", &area, false)? {
            Some(v) => v,
            None => self
                .read(h, "workspace_status", &area)?
                .ok_or("未连接工作区。")?,
        }["structuredContent"]
            .take();
        match name {
            "open_folder" => {
                let mut target = Local::load_id(h, server, field(&status, "id")?, ws)?.base;
                for k in ["experiment", "module"] {
                    if let Some(s) = a[k].as_str().filter(|v| !v.is_empty()) {
                        if !windows_part(s) {
                            return Err("无效的目录。".into());
                        }
                        target.push(s);
                    }
                }
                crate::reader::checked(&h.root, &target)?;
                launch(target.to_str().ok_or("Invalid folder")?)?;
                Ok(text_result(json!({"opened":true})))
            }
            "open_vscode" => {
                let alias = if p["transport"] == "linux" {
                    format!("kuromimi-{server}")
                } else {
                    format!("kuromimi-wsl.{server}")
                };
                launch(&format!(
                    "vscode://vscode-remote/ssh-remote+{alias}/{}",
                    encode(ws.trim_start_matches('/')).replace("%2F", "/")
                ))?;
                Ok(text_result(json!({"output":"","exit":0,"truncated":false})))
            }
            "diagnose_server" => Ok(text_result(
                json!({"output":status.to_string(),"exit":0,"truncated":false}),
            )),
            _ => {
                let guard = lock(&config.join("settings.lock"))?;
                guard.lock()?;
                if let Some(env) = a["environment"].as_str() {
                    if status["environments"].get(env).is_none() {
                        return Err("请选择现有实验环境。".into());
                    }
                    let path = config.join("environments.json");
                    let mut mapping = optional(&path)?;
                    mapping[format!("{server}:{}", field(&area, "workspace")?)] = json!(env);
                    save(&path, &mapping)?;
                    status["environment"] = json!(env);
                }
                if name == "open_workspace" {
                    save(&config.join("state.json"), &area)?;
                    Ok(text_result(json!({"saved":area,"status":status})))
                } else {
                    Ok(text_result(json!({"environment":status["environment"]})))
                }
            }
        }
    }
}

// The interactive CLI owns first-time setup. MCP and panel reads never
// initiate a login or change which public key a remote account accepts.
pub fn setup(h: &Host, profiles: &Value) -> Result<()> {
    let dir = h.root.join("private");
    let guard = lock(&dir.join("setup.lock"))?;
    guard.lock()?;
    identity(h)?;
    let key = dir.join("id_ed25519");
    let entries = profiles.as_object().ok_or("Invalid server configuration")?;
    if key.is_symlink() || key.with_extension("pub").is_symlink() {
        return Err("请检查 SSH 身份路径。".into());
    }
    if !key.exists()
        && (entries.is_empty()
            || entries
                .values()
                .any(|p| p["transport"] != "shared" && key_file(h, p) == key))
    {
        if key.with_extension("pub").exists()
            || !Command::new("ssh-keygen")
                .args(["-q", "-t", "ed25519", "-N", "", "-C", "kuromimi", "-f"])
                .arg(&key)
                .stdin(Stdio::null())
                .status()?
                .success()
        {
            return Err("无法创建本机 SSH 身份。".into());
        }
    }
    let known = dir.join("known_hosts");
    if !known.try_exists()? {
        store(&known, "")?;
    }
    configure(h, profiles)?;
    let ssh = std::env::home_dir().ok_or("Missing home")?.join(".ssh");
    let cfg = ssh.join("config");
    if ssh.is_symlink() || cfg.is_symlink() {
        return Err("请检查 SSH 配置目录。".into());
    }
    fs::create_dir_all(&ssh)?;
    let old = if cfg.try_exists()? {
        fs::read_to_string(&cfg)?
    } else {
        String::new()
    };
    let line = format!("Include \"{}\"", path(&dir.join("ssh_config"))?);
    if !old.lines().any(|x| x == line) {
        if !old.is_empty() {
            store(
                &dir.join(format!("ssh-config.before-{:016x}", rand::random::<u64>())),
                &old,
            )?;
        }
        store(&cfg, &format!("{line}\n\n{old}"))?;
    }
    Ok(())
}
pub fn first_login(h: &Host, server: &str, wsl: bool) -> Result<i32> {
    use std::io::{IsTerminal, Write};
    if !std::io::stdin().is_terminal() {
        return Err("请在本机终端中交互完成首次连接。".into());
    }
    let profiles = read(&h.root.join("config/servers.json"))?;
    let p = &profiles[server];
    if !valid_id(server)
        || !p.is_object()
        || p["transport"] == "shared"
        || wsl && p["transport"] == "linux"
    {
        return Err("请核对服务器。".into());
    }
    setup(h, &profiles)?;
    let key = key_file(h, p);
    let alias = format!("kuromimi-{server}");
    let ssh = || {
        let mut c = Command::new("ssh");
        c.arg("-F").arg(h.root.join("private/ssh_config")).args([
            "-o",
            "ControlMaster=no",
            "-o",
            "ControlPath=none",
            "-o",
            "PreferredAuthentications=publickey,keyboard-interactive,password",
        ]);
        c
    };
    if !wsl
        && ssh()
            .args(["-o", "BatchMode=yes", "--", &alias, "echo kuromimi-key-ok"])
            .output()?
            .status
            .success()
    {
        return Ok(0);
    }
    let pubfile = PathBuf::from(format!("{}.pub", key.display()));
    if pubfile.is_symlink() {
        return Err("请核对公钥。".into());
    }
    let public = if pubfile.is_file() {
        fs::read_to_string(pubfile)?
    } else {
        let out = Command::new("ssh-keygen")
            .args(["-y", "-f"])
            .arg(key)
            .output()?;
        if !out.status.success() {
            return Err("无法读取本机公钥。".into());
        }
        String::from_utf8(out.stdout)?
    };
    let mut fields = public.split_whitespace();
    let kind = fields.next().ok_or("Missing key type")?;
    let data = fields.next().ok_or("Missing key data")?;
    if !component(kind) || STANDARD.decode(data)?.is_empty() {
        return Err("请核对公钥。".into());
    }
    let (remote, body) = if wsl || p["transport"] == "linux" {
        let shell = if wsl {
            format!("{} sh -s", wsl_arguments(p, false)?)
        } else {
            "sh -s".into()
        };
        let script=format!("set -eu\numask 077\ncd \"$HOME\"\nmkdir -p .ssh\ntouch .ssh/authorized_keys\ngrep -Fqw -- '{data}' .ssh/authorized_keys || printf '\\n%s\\n' '{kind} {data}' >>.ssh/authorized_keys\n");
        (shell, script)
    } else {
        let installer = fs::read_to_string(h.plugin.join("assets/server-authorize.ps1"))?
            .replace("__PUBLIC_KEY__", &format!("{kind} {data}"));
        ("powershell.exe -NoProfile -NonInteractive -Command \"& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))\"".into(),installer)
    };
    let mut child = ssh()
        .args(["--", &alias, &remote])
        .stdin(Stdio::piped())
        .spawn()?;
    let sent = child.stdin.take().unwrap().write_all(body.as_bytes());
    let status = child.wait()?;
    sent?;
    Ok(status.code().unwrap_or(1))
}

#[cfg(test)]
mod account_tests {
    use super::*;
    #[test]
    fn platform_user_and_wsl_arguments_remain_separate() {
        assert!(account("研究员+1@example.org"));
        let p = json!({"linux_user":"研究员","distribution":"Ubuntu 24.04"});
        assert_eq!(
            wsl_arguments(&p, false).unwrap(),
            r#"wsl.exe -d "Ubuntu 24.04" -u 研究员 --exec"#
        );
        assert_eq!(
            wsl_arguments(&p, true).unwrap(),
            r#"wsl.exe -d \"Ubuntu 24.04\" -u 研究员 --exec"#
        );
        for bad in [
            "--exec", " x", "x\ny", "x\"y", "x;y", "x%PATH%", "x&y", "$(cmd)", "a|b",
        ] {
            assert!(!account(bad));
        }
    }
}
