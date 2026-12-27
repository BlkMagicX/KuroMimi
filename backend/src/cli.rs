// Only expose public tools. A CLI call cannot mint or redeem panel confirmations.
use crate::{host::*, remote};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read, Write},
    path::PathBuf,
    process::Command,
};
impl Host {
    pub fn cli(&self, args: &[String]) -> Result<i32> {
        let mut rest = args;
        let mut area = json!({});
        while let [flag, val, more @ ..] = rest {
            if !matches!(flag.as_str(), "--server" | "--workspace") {
                break;
            }
            area[&flag[2..]] = json!(val);
            rest = more;
        }
        let command = rest.first().map(String::as_str).unwrap_or("--help");
        let input = rest.get(1).map(String::as_str).unwrap_or("");
        self.managed(&Value::Null, "list_servers", &mut area)?;
        let mut a = json!({});
        let raw = command == "read" && rest.iter().any(|v| v == "--raw");
        if command == "setup" {
            let profiles = optional(&self.root.join("config/servers.json"))?;
            crate::settings::setup(self, &profiles)?;
            return Ok(0);
        }
        if matches!(command, "bootstrap" | "authorize-wsl") {
            let saved = optional(&self.root.join("config/state.json"))?;
            let name = area["server"]
                .as_str()
                .or_else(|| saved["server"].as_str())
                .ok_or("请先选择服务器。")?;
            return crate::settings::first_login(self, name, command == "authorize-wsl");
        }
        if command == "bundle" {
            let dest = if input.is_empty() {
                self.root.join("exports/kuromimi-config.tar.gz")
            } else {
                std::path::absolute(PathBuf::from(input))?
            };
            let dir = dest.parent().ok_or("Invalid destination")?;
            fs::create_dir_all(dir)?;
            let real = dir.canonicalize()?;
            if real.starts_with(&self.root) && !real.starts_with(self.root.join("exports"))
                || dest.is_symlink()
            {
                return Err("请使用 exports 目录导出配置。".into());
            }
            let tmp = tempfile::tempdir_in(dir)?;
            let stage = tmp.path().join("kuromimi");
            fs::create_dir(&stage)?;
            let mut list = vec![
                PathBuf::from("config/servers.json"),
                PathBuf::from("private/known_hosts"),
            ];
            if let Ok(items) = fs::read_dir(self.root.join("references")) {
                for file in items.flatten() {
                    if file.path().extension().is_some_and(|s| s == "pub") {
                        list.push(PathBuf::from("references").join(file.file_name()));
                    }
                }
            }
            for item in list {
                let path = self.root.join(&item);
                crate::reader::checked(&self.root, &path)?;
                if path.is_file() {
                    let dst = stage.join(item);
                    fs::create_dir_all(dst.parent().unwrap())?;
                    fs::copy(path, dst)?;
                }
            }
            let output = tempfile::NamedTempFile::new_in(dir)?;
            if !Command::new("tar")
                .arg("-czf")
                .arg(output.path())
                .arg("-C")
                .arg(tmp.path())
                .arg("kuromimi")
                .status()?
                .success()
            {
                return Err("无法导出配置。".into());
            }
            output.persist(&dest)?;
            println!("{}", dest.display());
            return Ok(0);
        }
        let name = match command {
            "help" | "--help" | "-h" => {
                println!(
                    "kuromimi [--server SERVER --workspace PATH] tool NAME [JSON|-]\n{}",
                    self.catalog["cli"]
                );
                return Ok(0);
            }
            "tool" => {
                if rest.len() > 3 {
                    return Err("Too many arguments".into());
                }
                if matches!(input, "list" | "") {
                    println!("{}", self.catalog["cli"]);
                    return Ok(0);
                }
                a = match rest.get(2).map(String::as_str) {
                    None => json!({}),
                    Some("-") => serde_json::from_reader(io::stdin().lock())?,
                    Some(s) => serde_json::from_str(s)?,
                };
                input
            }
            "servers" => "list_servers",
            "connect" => {
                if !input.is_empty() {
                    area["server"] = json!(input);
                }
                "connect_server"
            }
            "start" => {
                let pos = rest[1..]
                    .iter()
                    .filter(|s| s.as_str() != "--no-editor")
                    .collect::<Vec<_>>();
                if let Some(name) = pos.first() {
                    area["server"] = json!(name);
                }
                if let Some(path) = pos.get(1) {
                    area["workspace"] = json!(path);
                }
                "open_workspace"
            }
            "use" => {
                area["workspace"] = json!(input);
                "open_workspace"
            }
            "ls" => {
                a["path"] = json!(if input.is_empty() { "." } else { input });
                "list_files"
            }
            "read" => {
                a["path"] = json!(input);
                if raw && rest.len() != 3 {
                    return Err("Use --raw separately".into());
                }
                for pair in rest.get(2..).unwrap_or_default().chunks(2) {
                    if raw {
                        break;
                    }
                    if !matches!(pair[0].as_str(), "--start" | "--lines") {
                        return Err("Expected --start or --lines".into());
                    }
                    a[&pair[0][2..]] =
                        json!(pair.get(1).ok_or("Missing line range")?.parse::<u64>()?);
                }
                "read_file"
            }
            "write" => {
                let mut text = String::new();
                io::stdin().read_to_string(&mut text)?;
                a["path"] = json!(rest.last());
                a["content"] = json!(text);
                "write_file"
            }
            "run" => {
                if input == "--experiment" {
                    if rest.len() != 4 {
                        return Err("Use run --experiment NAME COMMAND".into());
                    }
                    a["experiment"] = json!(rest[2]);
                }
                a["command"] = json!(rest.last());
                "run_command"
            }
            "monitor" => match input {
                "--terminal" => {
                    if let Some(session) = rest.get(2) {
                        a["session"] = json!(session);
                        "terminal_output"
                    } else {
                        "list_sessions"
                    }
                }
                _ => "dashboard",
            },
            "review-sync" => "review_sync",
            "doctor" => "diagnose_server",
            "shell" | "tunnel" => "workspace_status",
            "status" | "check" => "workspace_status",
            "sync" => {
                let mut op = "sync_outputs";
                for arg in &rest[1..] {
                    match arg.as_str() {
                        "--enable" => op = "enable_sync",
                        "--disable" => op = "disable_sync",
                        "--dry-run" => op = "preview_changes",
                        _ if a.get("experiment").is_none() => a["experiment"] = json!(arg),
                        _ => a["module"] = json!(arg),
                    }
                }
                op
            }
            "plot" | "check-figure" => {
                let mut offset = 1;
                if input == "--experiment" {
                    a["experiment"] = json!(rest.get(2).ok_or("Missing experiment")?);
                    offset += 2;
                }
                if rest.get(offset).is_some_and(|arg|arg == "--python") {
                    let py = rest.get(offset + 1).ok_or("Missing project interpreter")?;
                    offset += 2;
                    a["environment"] = json!(if py == "python3" { "system" } else { py });
                }
                a["path"] = json!(rest.get(offset).ok_or("Missing plot script")?);
                a["arguments"] = json!(&rest[offset + 1..]);
                if command == "plot" {
                    "plot_figure"
                } else {
                    "validate_figure"
                }
            }
            "layout" => match input {
                "audit" => "audit_layout",
                "extend" => {
                    a["area"] = json!(rest.get(2).ok_or("Missing layout area")?);
                    if let Some(n) = rest.get(3) {
                        a["name"] = json!(n);
                        a["arguments"] = json!(&rest[4..]);
                    }
                    "extend_layout"
                }
                _ => return Err("Use layout audit or layout extend".into()),
            },
            _ => return Err("Unknown command".into()),
        };
        if !self.catalog["cli"]
            .as_array()
            .is_some_and(|names| names.iter().any(|n| n == name))
        {
            return Err("Unknown tool".into());
        }
        if a.get("panelSession").is_some() || a.get("panelModule").is_some() {
            return Err("Invalid tool arguments".into());
        }
        let schema = &self.schema(name)?["properties"];
        let saved = optional(&self.root.join("config/state.json"))?;
        for k in ["server", "workspace"] {
            if schema.get(k).is_some() {
                if area[k].is_string() {
                    a[k] = area[k].clone()
                } else if a.get(k).is_none()
                    && saved[k].is_string()
                    && (k != "workspace" || saved["server"] == a["server"])
                {
                    a[k] = saved[k].clone()
                }
            }
        }
        if raw {
            validate(self.schema(name)?, &a)?;
            self.managed(&Value::Null, "read_file", &mut a)?;
            let mut conn = remote::Connection::default();
            let mut total = 0u64;
            loop {
                a["offset"] = json!(total);
                let data = conn.read(self, "read_file", &a)?.ok_or("无效工作区。")?;
                let v = &data["structuredContent"];
                let bytes = STANDARD.decode(field(v, "chunk")?)?;
                io::stdout().write_all(&bytes)?;
                total += bytes.len() as u64;
                if v["done"] == true {
                    return Ok(0);
                }
                if bytes.is_empty() {
                    return Err("Incomplete file".into());
                }
                a["stamp"] = v["stamp"].clone();
            }
        }
        let msg = json!({"params":{"name":name,"arguments":a}});
        let response = self
            .native(&msg, &mut remote::Connection::default())?
            .ok_or("此工作区未配置所需服务。")?;
        if response["isError"] == true {
            return Err(field(&response["content"][0], "text")?.to_owned().into());
        }
        let data = &response["structuredContent"];
        if matches!(command, "start" | "use") && !rest.iter().any(|s| s == "--no-editor") {
            let opened = self
                .native(
                    &json!({"params":{"name":"open_vscode","arguments":data["saved"]}}),
                    &mut remote::Connection::default(),
                )?
                .ok_or("工作区不可用。")?;
            if opened["isError"] == true {
                return Err("无法打开工作区。".into());
            }
        }
        if matches!(command, "shell" | "tunnel") {
            let server = field(&a, "server")?;
            let ws = field(&a, "workspace")?;
            let profile = read(&self.root.join("config/servers.json"))?[server].clone();
            if !matches!(data["role"].as_str(), Some("full" | "experiment"))
                || profile["transport"] == "shared"
                || data["workspace"] != ws
            {
                return Err("未授权的工作区。".into());
            }
            let host = if profile["transport"] == "linux" {
                format!("kuromimi-{server}")
            } else {
                format!("kuromimi-wsl.{server}")
            };
            let mut ssh = Command::new("ssh");
            ssh.arg("-F").arg(self.root.join("private/ssh_config"));
            if command == "shell" {
                ssh.args([
                    "-t",
                    "--",
                    &host,
                    &format!("cd -- {} && exec bash -l", remote::quote(ws)),
                ]);
            } else {
                let local = input.parse::<std::num::NonZeroU16>()?;
                let remote = rest
                    .get(2)
                    .ok_or("Missing remote port")?
                    .parse::<std::num::NonZeroU16>()?;
                let dest = match &rest[3..] {
                    [] => "127.0.0.1",
                    [flag, s]
                        if flag == "--target-host"
                            && !s.is_empty()
                            && s.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b)) =>
                    {
                        s
                    }
                    _ => return Err("Invalid tunnel target".into()),
                };
                ssh.args([
                    "-N",
                    "-o",
                    "ExitOnForwardFailure=yes",
                    "-L",
                    &format!("127.0.0.1:{local}:{dest}:{remote}"),
                    "--",
                    &host,
                ]);
            }
            return Ok(ssh.status()?.code().unwrap_or(1));
        }
        match command {
            "read" => print!("{}", field(data, "text")?),
            "run" | "plot" | "check-figure" => {
                print!("{}", field(data, "output")?);
                for page in data["continuation"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                {
                    print!("{page}");
                }
                if let Some(err) = data["stderr"].as_str() {
                    eprint!("{err}");
                }
            }
            _ => println!("{data}"),
        }
        Ok(0)
    }
}
