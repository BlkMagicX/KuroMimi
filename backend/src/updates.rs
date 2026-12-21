// The update lane owns its single-use ticket. The desktop host registers the
// new package only after the complete native bundle has been validated.
use crate::{
    host::*,
    sync::{lock, save},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::Path,
    process::Command,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
const BASE: &str = "https://github.com/BlkMagicX/KuroMimi/releases/download";
const LIMIT: u64 = 64 << 20;
fn number(v: &str) -> Result<[u32; 4]> {
    // Legacy B.C.D releases precede the first public launch (A = 0).
    let mut parts = [0; 4];
    let start = match v.split('.').count() {
        3 => 1,
        4 => 0,
        _ => return Err("版本格式无效。".into()),
    };
    for (n, s) in parts[start..].iter_mut().zip(v.split('.')) {
        *n = s.parse()?;
        if s.len() > 7 || s != n.to_string() {
            return Err("版本格式无效。".into());
        }
    }
    Ok(parts)
}

#[test]
fn release_order() {
    let n = |v| number(v).unwrap();
    assert_eq!(n("2.7.2"), n("0.2.7.2"));
    for pair in ["2.7.2", "0.2.7.3", "0.2.7.10", "0.2.8.0", "0.3.0.0", "1.0.0.0"].windows(2) {
        assert!(n(pair[0]) < n(pair[1]));
    }
    for bad in ["2.7", "0.2.7.", "0.02.7.3", "0.2.7.3.4", "0.2.7.-1", "0.2.7+3"] {
        assert!(number(bad).is_err());
    }
}

fn fetch(url: &str, max: u64) -> Result<Vec<u8>> {
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(45))
        .build();
    let mut target = url::Url::parse(url)?;
    for _ in 0..5 {
        if target.scheme() != "https"
            || !matches!(
                target.host_str(),
                Some(
                    "api.github.com"
                        | "github.com"
                        | "release-assets.githubusercontent.com"
                        | "objects.githubusercontent.com"
                )
            )
        {
            break;
        }
        let response = agent
            .get(target.as_str())
            .set("User-Agent", "KuroMimi-Desktop")
            .call()?;
        if response.status() == 200 {
            let mut bytes = vec![];
            response
                .into_reader()
                .take(max + 1)
                .read_to_end(&mut bytes)?;
            if bytes.len() as u64 <= max {
                return Ok(bytes);
            }
            break;
        }
        target = target.join(response.header("Location").ok_or("更新地址无效。")?)?;
    }
    Err("无法下载正式版本。".into())
}
fn asset(h: &Host, v: &str) -> String {
    format!(
        "KuroMimi-{}-{}-{v}.zip",
        if h.agy { "AGY" } else { "Codex" },
        if cfg!(windows) { "Windows" } else { "macOS" }
    )
}
fn install(h: &Host, v: &str, digest: &str) -> Result<()> {
    let guard = lock(&h.root.join("private/upgrade.lock"))?;
    guard.try_lock()?;
    let runtime = h.root.join("clients").join(h.client);
    let plugin = runtime.join("plugins/kuromimi");
    crate::reader::checked(&h.root, &plugin)?;
    let running = read(&plugin.join("plugin.json"))?;
    if number(field(&running, "version")?)? >= number(v)? {
        return Err("安装版本已变化。".into());
    }
    let tmp = tempfile::tempdir_in(h.root.join("clients"))?;
    let archive = tmp.path().join("release.zip");
    let bytes = fetch(&format!("{BASE}/v{v}/{}", asset(h, v)), LIMIT)?;
    if format!("sha256:{:x}", Sha256::digest(&bytes)) != digest {
        return Err("更新包校验失败。".into());
    }
    fs::write(&archive, bytes)?;
    let tar = if cfg!(windows) {
        "tar.exe"
    } else {
        "/usr/bin/tar"
    };
    let listing = Command::new(tar).arg("-tf").arg(&archive).output()?;
    if !listing.status.success()
        || String::from_utf8(listing.stdout)?.lines().any(|s| {
            !s.starts_with("KuroMimi/")
                || s.contains(['\\', ':'])
                || s.split('/').any(|p| matches!(p, "" | "." | ".."))
        })
    {
        return Err("更新包结构异常。".into());
    }
    if !Command::new(tar)
        .arg("-xf")
        .arg(&archive)
        .current_dir(tmp.path())
        .output()?
        .status
        .success()
    {
        return Err("无法解压更新包。".into());
    }
    let stage = tmp.path().join("KuroMimi");
    let plug = stage.join("plugins/kuromimi");
    let manifest = read(&plug.join("plugin.json"))?;
    let mut config = read(&plug.join(if h.agy { "mcp_config.json" } else { "mcp.json" }))?;
    let bin = if cfg!(windows) {
        "kuromimi-mcp.exe"
    } else {
        "kuromimi-mcp"
    };
    let server = &config["mcpServers"]["kuromimi"];
    let launcher = if h.agy {
        server["cwd"] == "${PLUGIN_ROOT}" && server["command"] == format!("./{bin}")
    } else {
        server["command"] == format!("${{PLUGIN_ROOT}}/{bin}")
    };
    if manifest["name"] != "kuromimi"
        || manifest["version"] != v
        || !plug.join(bin).is_file()
        || !launcher
    {
        return Err("更新包不适用于当前客户端。".into());
    }
    if !h.agy {
        // Point at the final runtime, never at the temporary extraction folder.
        config["mcpServers"]["kuromimi"]["command"] = json!(plugin.join(bin));
        fs::write(plug.join("mcp.json"), serde_json::to_vec_pretty(&config)?)?;
    }
    let host = if h.agy { "agy" } else { "codex" };
    let file = h.root.join(format!("private/{host}-path.txt"));
    let cli = fs::read_to_string(file)
        .ok()
        .filter(|s| Path::new(s.trim()).is_file())
        .unwrap_or_else(|| host.into());
    let register = || -> Result<()> {
        let mut cmd = Command::new(cli.trim());
        if h.agy {
            cmd.args(["plugin", "install"]).arg(&plugin);
        } else {
            cmd.args(["plugin", "add", "kuromimi@kuromimi-local"]);
        }
        if !cmd.output()?.status.success() {
            return Err("宿主未能安装新版本。".into());
        }
        Ok(())
    };
    // Keep the last good installation even if a locked file prevents rollback.
    let backup = tmp.path().join("previous");
    fs::rename(&runtime, &backup)?;
    if let Err(e) = fs::rename(&stage, &runtime)
        .map_err(Into::into)
        .and_then(|_| register())
    {
        let saved = tmp.keep();
        if runtime.exists() {
            fs::rename(&runtime, saved.join("failed"))?;
        }
        fs::rename(&backup, &runtime)?;
        let _ = register();
        return Err(e);
    }
    Ok(())
}
#[derive(Default)]
pub struct Updates {
    ticket: Option<(Instant, String, String, String)>,
    job: Value,
}
impl Updates {
    pub fn call(&mut self, h: &Host, op: &str, a: &Value) -> Result<Value> {
        if self.job.is_null() {
            self.job = json!({"state":"idle"});
        }
        if op == "update_status" {
            return Ok(result(self.job.clone()));
        }
        if op == "update_confirm" {
            let (_, _, v, digest) = self
                .ticket
                .take()
                .filter(|(start, t, v, _)| {
                    start.elapsed().as_secs() < 120 && a["ticket"] == *t && a["confirm"] == *v
                })
                .ok_or("更新确认已过期。")?;
            self.job = match install(h, &v, &digest) {
                Ok(()) => json!({"state":"done","version":v}),
                Err(e) => json!({"state":"failed","message":e.to_string()}),
            };
            return Ok(result(self.job.clone()));
        }
        let file = h
            .root
            .join("cache")
            .join(format!("release-{}.json", h.client));
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
        let mut data = optional(&file).unwrap_or(Value::Null);
        if op == "update_prepare"
            || a["mode"] == "manual"
            || now.abs_diff(data["checked"].as_u64().unwrap_or(0)) > 43200
        {
            data = serde_json::from_slice(&fetch(
                "https://api.github.com/repos/BlkMagicX/KuroMimi/releases/latest",
                2 << 20,
            )?)?;
            if !data.is_object() {
                return Err("未找到正式版本。".into());
            }
            data["checked"] = json!(now);
            save(&file, &data)?;
        }
        if data["draft"] != false || data["prerelease"] != false {
            return Err("未找到正式版本。".into());
        }
        let v = field(&data, "tag_name")?
            .strip_prefix('v')
            .ok_or("版本格式无效。")?;
        let name = asset(h, v);
        let current = read(&h.plugin.join("plugin.json"))?["version"].take();
        let newer = number(v)? > number(current.as_str().ok_or("缺少当前版本。")?)?;
        let digest = data["assets"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|item| {
                item["state"] == "uploaded"
                    && item["size"]
                        .as_u64()
                        .is_some_and(|s| (1..=LIMIT).contains(&s))
                    && item["name"] == name
                    && item["browser_download_url"] == format!("{BASE}/v{v}/{name}")
            })
            .and_then(|v| v["digest"].as_str())
            .filter(|s| {
                s.len() == 71
                    && s.strip_prefix("sha256:")
                        .is_some_and(|x| x.bytes().all(|b| b.is_ascii_hexdigit()))
            });
        if op == "update_check" {
            return Ok(result(
                json!({"current":current,"version":v,"newer":newer,"ready":digest.is_some(),"notes":data["body"].as_str().unwrap_or("").chars().take(12000).collect::<String>(),"job":self.job}),
            ));
        }
        if !newer || a["version"] != v {
            return Err("版本已变化，请重新检查。".into());
        }
        let t = format!("{:032x}", rand::random::<u128>());
        self.ticket = Some((
            Instant::now(),
            t.clone(),
            v.into(),
            digest.ok_or("暂无适用安装包。")?.into(),
        ));
        Ok(result(json!({"ticket":t,"confirm":v})))
    }
}
