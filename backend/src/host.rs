use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{write::GzEncoder, Compression};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
    time::UNIX_EPOCH,
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
pub struct Host {
    pub reader: std::sync::Mutex<crate::reader::Reader>,
    pub pool: crate::transport::Pool,
    pub plugin: PathBuf,
    pub root: PathBuf,
    pub client: &'static str,
    pub agy: bool,
    pub catalog: Value,
    prefix: String,
    html: OnceLock<String>,
}
pub fn read(path: &Path) -> Result<Value> {
    if path.is_symlink() {
        return Err("Linked configuration".into());
    }
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
pub fn optional(path: &Path) -> Result<Value> {
    if path.try_exists()? {
        read(path)
    } else {
        Ok(json!({}))
    }
}
pub fn field<'a>(data: &'a Value, key: &str) -> Result<&'a str> {
    data[key]
        .as_str()
        .ok_or_else(|| format!("Missing {key}").into())
}
pub fn result(data: Value) -> Value {
    json!({"structuredContent":data,"content":[]})
}
pub fn text_result(data: Value) -> Value {
    json!({"content":[{"type":"text","text":data.to_string()}],"structuredContent":data})
}
pub fn fail(msg: &str) -> Value {
    json!({"isError":true,"content":[{"type":"text","text":msg}]})
}
pub fn validate(schema: &Value, args: &Value) -> Result<()> {
    let fields = args.as_object().ok_or("Invalid arguments")?;
    for k in schema["required"].as_array().into_iter().flatten() {
        if !fields.contains_key(k.as_str().unwrap_or("")) {
            return Err("Missing required arguments".into());
        }
    }
    for (k, v) in fields {
        let spec = &schema["properties"][k];
        let valid = match spec["type"].as_str() {
            Some("string") => {
                v.as_str().is_some_and(|s| {
                    s.chars().count() >= spec["minLength"].as_u64().unwrap_or(0) as usize
                }) && spec["enum"].as_array().is_none_or(|vs| vs.contains(v))
            }
            Some("integer") => v.as_u64().is_some_and(|n| {
                n >= spec["minimum"].as_u64().unwrap_or(0)
                    && n <= spec["maximum"].as_u64().unwrap_or(100000000)
            }),
            Some("array") => v.as_array().is_some_and(|a| a.iter().all(Value::is_string)),
            Some("boolean") => v.is_boolean(),
            _ => false,
        };
        if !valid {
            return Err(format!("Invalid {k}").into());
        }
    }
    if args["server"].as_str().is_some_and(|s| {
        s.is_empty()
            || !s
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    }) {
        return Err("Invalid server".into());
    }
    if args["workspace"]
        .as_str()
        .is_some_and(|s| s.contains(['\r', '\n', '\0']))
    {
        return Err("Invalid workspace".into());
    }
    Ok(())
}

impl Host {
    pub(crate) fn delivery_check(agent: &str) -> Result<Self> {
        let root = std::env::var_os("KUROMIMI_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::home_dir().map(|p| p.join("kuromimi")))
            .ok_or("Missing workspace root")?;
        let agy = agent == "antigravity";
        Ok(Self {
            root,
            agy,
            client: if agy { "antigravity" } else { "codex" },
            plugin: std::env::current_exe()?
                .parent()
                .ok_or("Missing plugin")?
                .to_owned(),
            reader: Default::default(),
            pool: Default::default(),
            catalog: Value::Null,
            prefix: String::new(),
            html: OnceLock::new(),
        })
    }
    pub fn new() -> Result<Self> {
        let plugin = if std::env::args_os()
            .nth(1)
            .is_some_and(|a| a == "--plugin-dir")
        {
            PathBuf::from(
                std::env::args_os()
                    .nth(2)
                    .ok_or("Missing plugin directory")?,
            )
            .canonicalize()?
        } else {
            std::env::current_exe()?
                .parent()
                .ok_or("Missing plugin")?
                .to_owned()
        };
        let root = std::env::var_os("KUROMIMI_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::home_dir().map(|p| p.join("kuromimi")))
            .ok_or("No local home")?;
        for name in ["config", "private", "cache", "conversations", "workspaces"] {
            let dir = root.join(name);
            if dir.is_symlink() {
                return Err("Linked data directory".into());
            }
            if !dir.is_dir() {
                let mut builder = fs::DirBuilder::new();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::DirBuilderExt;
                    builder.mode(0o700);
                }
                builder.recursive(true).create(dir)?;
            }
        }
        let agy = plugin.join("mcp_config.json").is_file();
        let client = if agy { "antigravity" } else { "codex" };
        let version = read(&plugin.join("plugin.json"))?["version"]
            .as_str()
            .ok_or("Missing version")?
            .to_owned();
        let prefix = format!("ui://kuromimi/workspace-{version}");
        let stamp = fs::read_dir(plugin.join("ui"))?
            .flatten()
            .filter_map(|p| p.metadata().ok())
            .filter(|m| m.is_file())
            .filter_map(|m| m.modified().ok()?.duration_since(UNIX_EPOCH).ok())
            .max()
            .unwrap_or_default()
            .as_nanos();
        let raw = include_str!("../protocol.json");
        let mut catalog: Value =
            serde_json::from_str(&raw.replace("__KM_RESOURCE__", &format!("{prefix}-{stamp}")))?;
        let mut overlay = catalog
            .as_object_mut()
            .unwrap()
            .remove("antigravity")
            .unwrap();
        if agy {
            let patches = overlay.as_object_mut().unwrap().remove("tools").unwrap();
            let items = catalog["tools"].as_array_mut().unwrap();
            for (name, patch) in patches.as_object().unwrap() {
                if let Some(item) = items.iter_mut().find(|v| v["name"] == name.as_str()) {
                    item.as_object_mut()
                        .unwrap()
                        .extend(patch.as_object().unwrap().clone());
                } else {
                    items.push(patch.clone());
                }
            }
            catalog
                .as_object_mut()
                .unwrap()
                .extend(overlay.as_object().unwrap().clone());
        }
        catalog["initialize"]["serverInfo"]["version"] = json!(version);
        if !agy {
            let png = STANDARD.encode(fs::read(plugin.join("assets/kuromimi.png"))?);
            for tool in catalog["tools"].as_array_mut().unwrap() {
                if tool["_meta"]["ui"]["resourceUri"].is_string() {
                    tool["icons"] = json!([{"src":format!("data:image/png;base64,{png}"),"mimeType":"image/png"}]);
                }
            }
        }
        Ok(Self {
            reader: Default::default(),
            pool: Default::default(),
            plugin,
            root,
            client,
            agy,
            catalog,
            prefix,
            html: OnceLock::new(),
        })
    }
    pub fn schema(&self, name: &str) -> Result<&Value> {
        self.catalog["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["name"] == name)
            .map(|t| &t["inputSchema"])
            .ok_or_else(|| "Unknown tool".into())
    }
    pub fn rpc(&self, msg: &Value) -> Result<Value> {
        let p = &msg["params"];
        match msg["method"].as_str().unwrap_or("") {
            "sidecar/html"
                if self.agy && std::env::args_os().nth(1).is_some_and(|s| s == "--sidecar") =>
            {
                let module = match p["module"].as_str() {
                    Some("Monitor") => "Monitor",
                    Some("Sync") => "Sync",
                    _ => "Explore",
                };
                if self.html.get().is_none() {
                    let _ = self.html.set(self.render()?);
                }
                Ok(Value::String(self.html.get().unwrap().replacen(
                    "data-module=\"Explore\"",
                    &format!("data-module=\"{module}\""),
                    1,
                )))
            }
            "initialize" => {
                let mut v = self.catalog["initialize"].clone();
                if let Some(id) = p["protocolVersion"].as_str() {
                    if (self.agy && !id.is_empty())
                        || matches!(
                            id,
                            "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25"
                        )
                    {
                        v["protocolVersion"] = json!(id)
                    }
                }
                Ok(v)
            }
            "tools/list" => {
                let mut tools = self.catalog["tools"].clone();
                if self.agy {
                    for tool in tools.as_array_mut().unwrap() {
                        crate::agy_call::extend_schema(tool);
                    }
                }
                Ok(json!({"tools":tools}))
            }
            "resources/list" => Ok(json!({"resources":self.catalog["resources"]})),
            "resources/read" => {
                let uri = field(p, "uri")?;
                let suffix = uri
                    .strip_prefix(&self.prefix)
                    .and_then(|s| s.strip_suffix(".html"))
                    .ok_or("Unknown resource")?;
                let (module, stamp) = if let Some(s) = suffix.strip_suffix("-monitor") {
                    ("Monitor", s)
                } else if let Some(s) = suffix.strip_suffix("-sync") {
                    ("Sync", s)
                } else {
                    ("Explore", suffix)
                };
                if !stamp.is_empty()
                    && !stamp
                        .strip_prefix('-')
                        .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
                {
                    return Err("Unknown resource".into());
                }
                let mut entry = self.catalog["resources"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|r| {
                        r["uri"]
                            .as_str()
                            .unwrap()
                            .ends_with(&format!("-{}.html", module.to_ascii_lowercase()))
                    })
                    .unwrap_or(&self.catalog["resources"][0])
                    .clone();
                if self.html.get().is_none() {
                    let _ = self.html.set(self.render()?);
                }
                entry["uri"] = json!(uri);
                entry["text"] = Value::String(self.html.get().unwrap().replacen(
                    "data-module=\"Explore\"",
                    &format!("data-module=\"{module}\""),
                    1,
                ));
                entry["_meta"] = json!({"ui":{"prefersBorder":false,"permissions":{"clipboardWrite":{}},"csp":{"connectDomains":[],"resourceDomains":[]}}});
                if !self.agy {
                    entry["_meta"]["openai/widgetPrefersBorder"] = json!(false)
                }
                Ok(json!({"contents":[entry]}))
            }
            _ => Err("Unknown method".into()),
        }
    }
    fn render(&self) -> Result<String> {
        let ui = self.plugin.join("ui");
        let read = |name: &str| fs::read_to_string(ui.join(name));
        let mut html = read("panel.html")?;
        let mut bundles = json!({});
        for (name, paths) in [
            ("terminal", ["xterm/xterm.css", "xterm/xterm.js"]),
            ("pdf", ["pdfjs/pdf.worker.min.mjs", "pdfjs/pdf.min.mjs"]),
            ("math", ["katex/katex.min.css", "katex/katex.min.js"]),
        ] {
            let mut entries = vec![];
            for path in paths {
                let data = read(&format!("vendor/{path}"))?;
                let mut gz = GzEncoder::new(Vec::new(), Compression::new(3));
                gz.write_all(
                    data.split("//# sourceMappingURL=")
                        .next()
                        .unwrap()
                        .as_bytes(),
                )?;
                entries.push(json!([
                    format!(".{}", path.rsplit('.').next().unwrap()),
                    STANDARD.encode(gz.finish()?)
                ]));
            }
            bundles[name] = Value::Array(entries);
        }
        if self.agy && std::env::args_os().nth(1).is_some_and(|s| s == "--sidecar") {
            html = html
                .replacen(
                    "data-module=\"Explore\"",
                    "data-module=\"Explore\" data-kuromimi-host=\"sidecar\"",
                    1,
                )
                .replacen("<style>", "<script src=\"/preload.js\"></script><style>", 1)
                .replacen("<script>/*EXT_APPS*/</script>", "", 1)
                .replacen("/*HOST*/", &escape(&read("host.js")?), 1)
                .replacen("/*HOST_STYLE*/", &read("host.css")?, 1);
        } else if self.agy {
            let sdk = read("vendor/ext-apps/app-with-deps.js")?;
            let (src, exports) = sdk
                .rsplit_once("export")
                .ok_or("Missing host SDK exports")?;
            let items = exports
                .trim()
                .trim_end_matches(';')
                .trim()
                .trim_start_matches('{')
                .trim_end_matches('}');
            let mut bindings = vec![];
            for field in ["App", "applyDocumentTheme", "applyHostStyleVariables"] {
                let key = items
                    .split(',')
                    .map(str::trim)
                    .map(|s| s.split_once(" as ").unwrap_or((s, s)))
                    .find(|(_, k)| *k == field)
                    .ok_or("Missing SDK binding")?
                    .0;
                bindings.push(format!("{field}:{key}"));
            }
            let wrapped = format!(
                "(function(){{\n{src}\nglobalThis.McpExtApps={{{}}};\n}})();",
                bindings.join(",")
            );
            html = html
                .replacen("/*EXT_APPS*/", &escape(&wrapped), 1)
                .replacen("/*HOST*/", &escape(&read("host.js")?), 1)
                .replacen("/*HOST_STYLE*/", &read("host.css")?, 1);
        }
        let style = ["panel.css", "reader.css", "explore.css", "workbench.css"]
            .into_iter()
            .map(read)
            .collect::<io::Result<String>>()?;
        html = html
            .replacen("<!--MASCOT-->", &read("../assets/kuromimi.svg")?, 1)
            .replace("/*STYLE*/", &style)
            .replacen("/*WORKBENCH*/", &escape(&read("workbench.js")?), 1)
            .replacen("/*PANEL*/", &escape(&read("panel.js")?), 1)
            .replace(
                "/*MARKED*/",
                read("vendor/marked/marked.umd.js")?
                    .split("//# sourceMappingURL=")
                    .next()
                    .unwrap(),
            )
            .replace(
                "__KUROMIMI_VERSION__",
                field(&self.catalog["initialize"]["serverInfo"], "version")?,
            )
            .replace("/*BUNDLES*/null", &bundles.to_string());
        Ok(html)
    }
}
fn escape(s: &str) -> String {
    let mut escaped = String::new();
    let mut rem = s;
    while let Some(pos) = rem
        .as_bytes()
        .windows(8)
        .position(|w| w.eq_ignore_ascii_case(b"</script"))
    {
        escaped.push_str(&rem[..pos]);
        escaped.push_str("<\\/script");
        rem = &rem[pos + 8..];
    }
    escaped.push_str(rem);
    escaped
}
