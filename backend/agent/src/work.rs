use super::*;
mod scope;
pub fn environments() -> V {
    let mut out = json!({"system":"python3"});
    if let Some(home) = std::env::home_dir() {
        let mut add = |path: PathBuf| {
            if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                let py = path.join("bin/python");
                if py.is_file() && path.is_absolute() && out.get(name).is_none() {
                    out[name] = json!(py)
                }
            }
        };
        if let Ok(root) = std::env::current_dir() {
            for v in [".venv", "venv", "env"] {
                add(root.join(v));
            }
        }
        // Optional list of virtual environment directories managed by the remote user.
        if let Ok(lines) = fs::read_to_string(home.join(".config/kuromimi/environments.txt")) {
            for line in lines
                .lines()
                .map(str::trim)
                .filter(|s| !s.starts_with('#') && !s.is_empty())
            {
                add(line.into());
            }
        }
        if let Ok(entries) = fs::read_dir(home.join(".virtualenvs")) {
            for e in entries.flatten() {
                add(e.path());
            }
        }
        for dir in [
            ".conda",
            "anaconda3",
            "mambaforge",
            "miniconda3",
            "miniforge3",
        ] {
            if let Ok(entries) = fs::read_dir(home.join(dir).join("envs")) {
                for e in entries.flatten() {
                    if e.path().join("conda-meta").is_dir() {
                        add(e.path())
                    }
                }
            }
        }
        if let Ok(lines) = fs::read_to_string(home.join(".conda/environments.txt")) {
            for line in lines.lines() {
                add(line.into());
            }
        }
    }
    out
}
pub fn registry(reg: &Path, op: &str, a: &V, proof: &V) -> R<V> {
    let index = reg.join("workspaces.json");
    let mut map = if index.try_exists()? {
        read(&index)?
    } else {
        json!({})
    };
    use sha2::{Digest, Sha256};
    let hash = |s: &str| URL_SAFE_NO_PAD.encode(Sha256::digest(s.as_bytes()));
    let pointer = reg.join("access-root");
    let base = if pointer.try_exists()? {
        PathBuf::from(fs::read_to_string(pointer)?.trim())
    } else {
        reg.join("access")
    };
    if op == "list_workspaces" {
        let mut result = json!({"workspaces":map});
        for (id, path) in map.as_object().ok_or("Invalid registry")? {
            if valid(id) {
                if let Ok(acl) = read(base.join(format!("{id}.json"))) {
                    if acl["workspace"] == *path && acl["label"].is_string() {
                        result["labels"][id] = acl["label"].clone();
                    }
                }
            }
        }
        return Ok(result);
    }
    let root = std::env::current_dir()?;
    let label = field(a, "id")?;
    let generated;
    let id = if label.len() <= 180
        && label
            .chars()
            .all(|c| c.is_alphanumeric() || "_-".contains(c))
    {
        label
    } else {
        generated = format!("ws-{}", hash(label));
        &generated
    };
    check(
        !label.trim().is_empty()
            && !label.chars().any(char::is_control)
            && root.parent().is_some()
            && a["workspace"] == json!(root),
        "请核对工作区。",
    )?;
    let actor = field(proof, "device")?;
    let mut req = proof.clone();
    req.as_object_mut().unwrap().remove("signature");
    req["action"] = json!(op);
    req["arguments"] = a.clone();
    verify(
        actor,
        &req,
        field(proof, "signature")?,
        "kuromimi-workspace",
    )?;
    let action = get(a, "succession");
    let isolated = a["isolated"] == true;
    let binding = reg.join(format!(
        ".owner-{}.json",
        hash(root.to_str().ok_or("Invalid path")?)
    ));
    check(
        base.is_absolute() && !base.starts_with(&root),
        "Invalid access root",
    )?;
    fs::create_dir_all(&base)?;
    let guard = base.join(format!(".{id}.lock"));
    fs::create_dir(&guard)?;
    let result = (|| -> R<V> {
        let acl = base.join(format!("{id}.json"));
        let exists = acl.try_exists()?;
        let mut record = json!({});
        if exists {
            record = read(&acl)?;
            check(
                (record["admin"] == actor || action == "accept")
                    && record["id"] == id
                    && record["workspace"] == json!(root),
                "仅原管理员可以更改工作区注册。",
            )?;
        }
        if !action.is_empty() {
            check(
                op == "register_workspace"
                    && exists
                    && map[id] == json!(root)
                    && record["isolated"] != true
                    && a["accessRevision"].is_string()
                    && record["accessRevision"] == a["accessRevision"],
                "授权记录已变化，请刷新。",
            )?;
            match action {
                "nominate" => {
                    let key = field(a, "target")?;
                    check(
                        key != actor && record["members"][key]["role"] == "full",
                        "只能指定已有完整权限的设备。",
                    )?;
                    record["successor"] = json!(key);
                }
                "cancel" => {
                    record.as_object_mut().unwrap().remove("successor");
                }
                "accept" => {
                    check(
                        record["successor"] == actor && record["members"][actor]["role"] == "full",
                        "本机未获管理员接管授权。",
                    )?;
                    let admin = field(&record, "admin")?.to_owned();
                    if record.get("activityOwner").is_none() {
                        record["activityOwner"] = json!(admin);
                    }
                    tree::publish::slots(&mut record)?;
                    record["members"].as_object_mut().unwrap().remove(actor);
                    record["members"][&admin] = json!({"role":"full","label":""});
                    record["admin"] = json!(actor);
                    record.as_object_mut().unwrap().remove("successor");
                    record.as_object_mut().unwrap().remove("invitations");
                }
                _ => return Err("无效的管理员操作。".into()),
            }
            record["accessRevision"] = json!(format!(
                "{:032x}",
                SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
            ));
            write(&acl, &serde_json::to_vec(&record)?)?;
            return Ok(json!({"workspaces":map,"id":id}));
        }
        if op == "register_workspace" {
            for (k, v) in map.as_object().ok_or("Invalid registry")? {
                let p = Path::new(v.as_str().ok_or("Invalid workspace")?);
                check(
                    if id == k {
                        p == root && exists
                    } else {
                        if p.starts_with(&root) || root.starts_with(p) {
                            // Only explicitly private trees may overlap, outside all managed roots.
                            let other = read(base.join(format!("{k}.json")))?;
                            let (parent, child) = if p.starts_with(&root) {
                                (root.as_path(), p)
                            } else {
                                (p, root.as_path())
                            };
                            valid(k)
                                && other["workspace"] == *v
                                && other["admin"] == actor
                                && other["isolated"] == true
                                && other["members"] == json!({})
                                && (if exists {
                                    record["isolated"] == true
                                } else {
                                    isolated
                                })
                                && child.starts_with(parent.join("workspaces"))
                                && child != parent.join("workspaces")
                        } else {
                            true
                        }
                    },
                    "工作区 ID 已占用或目录重叠。",
                )?;
            }
            if !exists {
                let mut previous = V::Null;
                if binding.try_exists()? {
                    previous = read(&binding)?;
                    check(
                        previous["workspace"] == json!(root) && previous["admin"] == actor,
                        "请使用最近一次取消注册的管理员设备。",
                    )?;
                    if safe(".explore")?.exists() {
                        check(
                            previous["revision"] == read(".explore/index.json")?["revision"],
                            "注销后科研记录发生变化，请核对归属。",
                        )?;
                    }
                } else if safe(".explore")?.exists() {
                    check(
                        read(".explore/index.json")?["devices"][0] == actor,
                        "请使用原发布设备注册。",
                    )?
                }
                let s = root.to_str().ok_or("Invalid path")?;
                let native = if s.starts_with("/mnt/")
                    && s.as_bytes().get(5).is_some_and(u8::is_ascii_lowercase)
                    && s.as_bytes().get(6) == Some(&b'/')
                {
                    format!("{}:{}", &s[5..6].to_uppercase(), &s[6..])
                } else {
                    s.into()
                };
                record = json!({"workspace":root,"id":id,"admin":actor,"root":native,"members":{},"accessRevision":format!("{:032x}",SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos())});
                if id != label {
                    record["label"] = json!(label);
                }
                if isolated {
                    record["isolated"] = json!(true);
                }
                if previous["id"] == id {
                    for key in ["memberOrder", "activityOwner"] {
                        if let Some(value) = previous.get(key) {
                            record[key] = value.clone();
                        }
                    }
                }
                write(&acl, &serde_json::to_vec(&record)?)?;
            }
            map[id] = json!(root);
        } else {
            check(exists && map[id] == json!(root), "注册记录不匹配。")?;
            map.as_object_mut().unwrap().remove(id);
            // Retain only verified ownership and activity slots, never stale grants or invites.
            let mut owner = json!({"id":id,"workspace":root,"admin":actor});
            if safe(".explore")?.exists() {
                owner["revision"] = read(".explore/index.json")?["revision"].clone();
            }
            for key in ["memberOrder", "activityOwner"] {
                if let Some(value) = record.get(key) {
                    owner[key] = value.clone();
                }
            }
            write(&binding, &serde_json::to_vec(&owner)?)?;
            fs::remove_file(&acl)?;
        }
        if let Err(e) = write(&index, &serde_json::to_vec_pretty(&map)?) {
            if op == "unregister_workspace" {
                write(&acl, &serde_json::to_vec(&record)?)?
            } else if !exists {
                fs::remove_file(&acl)?
            }
            return Err(e);
        }
        Ok(json!({"workspaces":map,"id":id}))
    })();
    fs::remove_dir(&guard)?;
    result
}
fn ok(s: &str) -> V {
    json!({"output":s,"exit":0,"truncated":false})
}
// Match the experiment path component, not a prefix of a different active
// experiment (including a name reused with an edition-specific directory key).
fn mentions_history(line: &str, past: &HashMap<String, usize>) -> bool {
    let lower = fold(line);
    ["experiments/", "outputs/"].iter().any(|folder| {
        lower.match_indices(folder).any(|(i, _)| {
            let path = &lower[i + folder.len()..];
            past.keys().any(|n| {
                path.strip_prefix(n).is_some_and(|rest| {
                    rest.is_empty()
                        || rest.starts_with(|c: char| !c.is_alphanumeric() && !"_-.+".contains(c))
                })
            })
        })
    })
}

// Parse literal path operations independently of shell expansion. A cleanup
// group is accepted only if every operand is below an active experiment.
fn literal_cleanup(line: &str, active: &[String]) -> bool {
    let line = line.trim().trim_end_matches(';');
    line.split("&&")
        .flat_map(|part| part.split(';'))
        .all(|part| {
            let mut words = part.split_ascii_whitespace();
            if !matches!(words.next(), Some("rm" | "rmdir" | "unlink")) {
                return false;
            }
            let mut seen = false;
            for word in words {
                if !seen
                    && (word == "--"
                        || word.starts_with('-') && word[1..].chars().all(|c| "fvrRd".contains(c)))
                {
                    continue;
                }
                let p = word.trim_end_matches('/');
                if !p
                    .chars()
                    .all(|c| c.is_alphanumeric() || "_-./+".contains(c))
                {
                    return false;
                }
                let mut components = p.split('/');
                if !matches!(components.next(), Some("experiments" | "outputs"))
                    || !components
                        .next()
                        .is_some_and(|name| active.iter().any(|n| n == name))
                {
                    return false;
                }
                let parts = components.collect::<Vec<_>>();
                if parts.is_empty()
                    || !parts.iter().all(|c| valid(c))
                    || safe(p).is_err()
                    || !scope::removable(p)
                {
                    return false;
                }
                seen = true;
            }
            seen
        })
}
// Read-only access to managed texts through fixed utilities. This does not
// grant access to the private index, archives or a later edition.
fn literal_document_read(cmd: &str, head: usize) -> bool {
    if !cmd
        .chars()
        .all(|c| c.is_alphanumeric() || " _.-/".contains(c))
    {
        return false;
    }
    let mut words = cmd.split_whitespace();
    if !matches!(words.next(), Some("cat" | "head" | "tail" | "wc")) {
        return false;
    }
    let mut found = false;
    for path in words {
        if matches!(path, "--" | "-c" | "-l" | "-w") {
            continue;
        }
        let pieces = path.split('/').collect::<Vec<_>>();
        if !(path == "core/mainline.md"
            || matches!(&pieces[..],
            [".explore",k,"mainline.md"|"baseline.md"|"evolution.md"] if k.parse::<usize>().is_ok_and(|v|v>0&&v<=head&&v.to_string()==*k)))
            || !safe(path).is_ok_and(|p| p.is_file())
        {
            return false;
        }
        found = true;
    }
    found
}
impl Workspace {
    fn layout(&self, op: &str, a: &V) -> R<V> {
        let area = if op == "extend_layout" {
            field(a, "area")?
        } else {
            "experiment"
        };
        let n = if op == "extend_layout" {
            get(a, "name")
        } else {
            field(a, "experiment")?
        };
        check(
            self.role == "full" || matches!(area, "experiment" | "output"),
            "仅完整权限可管理共享项目目录。",
        )?;
        let mut module = "";
        let mut condition = "";
        let args = list(&a["arguments"]).collect::<Vec<_>>();
        for pair in args.chunks(2) {
            let value = pair.get(1).and_then(|v| v.as_str()).ok_or("缺少目录名。")?;
            check(
                value.split('/').all(|part| {
                    valid(part)
                        && !part.starts_with('~')
                        && !part.chars().any(char::is_control)
                        && !matches!(
                            fold(part).as_str(),
                            "__pycache__" | "node_modules" | "venv" | "raw"
                        )
                }),
                "无效的目录名。",
            )?;
            match pair[0].as_str() {
                Some("--condition") => condition = value,
                Some("--module") => module = value,
                _ => return Err("无效的目录参数。".into()),
            }
        }
        check(
            module.is_empty()
                || area == "output" && matches!(module, "fig" | "tab" | "report" | "raw"),
            "无效的输出模块。",
        )?;
        check(
            condition.is_empty()
                || matches!(area, "output" | "features")
                    && !matches!(fold(condition).as_str(), "raw" | "venv" | "node_modules"),
            "无效的子实验名。",
        )?;
        let mut dirs = vec![];
        let mut target = match area {
            "experiment" | "output" => {
                check(
                    lifecycle::valid_exp(n)
                        && !self.past.contains_key(&fold(n))
                        && !self.archived.iter().any(|x| fold(x) == fold(n))
                        && !self.active.iter().any(|x| fold(x) == fold(n) && x != n),
                    "实验名称已保留或无效。",
                )?;
                let exists = self.active.iter().any(|x| x == n);
                check(
                    (exists || area == "experiment") && (op != "create_experiment" || !exists),
                    "实验已存在或名称无效。",
                )?;
                let code = Path::new("experiments").join(n);
                let out = Path::new("outputs").join(n);
                dirs.push(code.clone());
                dirs.push(out.clone());
                if !condition.is_empty() {
                    dirs.push(code.join(condition))
                }
                if area == "experiment" {
                    code
                } else {
                    out.join(module)
                }
            }
            "data" | "configs" if n.is_empty() => PathBuf::from(area),
            "method" if valid(n) && !n.eq_ignore_ascii_case("mainline.md") => {
                Path::new("core").join(n)
            }
            "model" | "features" if valid(n) => {
                let p = Path::new("models").join(n);
                if area == "features" {
                    p.join("features")
                } else {
                    p
                }
            }
            _ => return Err("无效的项目目录。".into()),
        };
        if !condition.is_empty() {
            target.push(condition);
        }
        dirs.push(target.clone());
        for d in &dirs {
            safe(d)?;
            check(!d.try_exists()? || d.is_dir(), "目录类型异常。")?;
        }
        for d in dirs {
            fs::create_dir_all(d)?;
        }
        if area == "experiment" && op != "ensure_layout" {
            let _ = self.activity("create", &format!("e:{n}"), "");
        }
        Ok(if op == "ensure_layout" {
            json!({"ready":true})
        } else {
            ok(&target.display().to_string())
        })
    }
    fn execution_target<'a>(&self, a: &'a V) -> R<Option<&'a str>> {
        let bound = get(a, "boundExperiment");
        let explicit = get(a, "experiment");
        check(
            bound.is_empty() || explicit.is_empty() || explicit == bound,
            "请使用对话绑定的实验。",
        )?;
        let name = if !bound.is_empty() { bound } else { explicit };
        if name.is_empty() {
            return Ok(None);
        }
        check(
            self.active.iter().any(|v| v == name)
                && a.get("ceiling")
                    .is_none_or(|v| *v == self.head && a["registration"] == self.id),
            "实验已变化。",
        )?;
        self.layout("ensure_layout", &json!({"experiment":name}))?;
        Ok(Some(name))
    }
    pub fn work(&mut self, op: &str, a: &V) -> R<V> {
        let bound = self.validate_target(op, a)?;
        match op {
            "create_experiment" | "extend_layout" | "ensure_layout" => {
                let made = self.layout(op, a)?;
                if op == "create_experiment" && !get(a, "hypothesis").trim().is_empty() {
                    let name = field(a, "experiment")?;
                    self.active.push(name.into());
                    self.tree("explore_leaf_save", a)?;
                }
                Ok(made)
            }
            "write_file" => {
                let p = safe(field(a, "path")?)?;
                let parts = p
                    .iter()
                    .filter_map(|s| s.to_str())
                    .filter(|s| *s != ".")
                    .collect::<Vec<_>>();
                check(
                    !parts.is_empty()
                        && !parts
                            .iter()
                            .any(|s| matches!(*s, ".archive" | ".explore" | ".git"))
                        && !parts.ends_with(&["core", "mainline.md"]),
                    "受保护的目录。",
                )?;
                if matches!(parts[0], "experiments" | "outputs") {
                    check(
                        parts.len() >= 3 && self.active.iter().any(|e| e == parts[1]),
                        "请核对当前实验。",
                    )?;
                }
                if self.role == "experiment" {
                    check(
                        matches!(parts[0], "experiments" | "outputs"),
                        "仅可编辑实验目录。",
                    )?;
                }
                self.write_scope(a, &p, &parts, bound)?;
                fs::create_dir_all(p.parent().ok_or("Invalid path")?)?;
                write(&p, field(a, "content")?.as_bytes())?;
                Ok(ok(""))
            }
            _ => {
                let original = field(a, "command")?;
                let mut cmd = original.to_owned();
                let envs = environments();
                let env = a["environment"].as_str().unwrap_or("system");
                if env != "system" {
                    let py = Path::new(field(&envs, env)?);
                    let prefix = py
                        .parent()
                        .and_then(Path::parent)
                        .ok_or("无效环境。")?
                        .to_string_lossy()
                        .replace('\'', "'\"'\"'");
                    cmd=format!("export CONDA_PREFIX='{prefix}'; export PATH=\"$CONDA_PREFIX/bin:$PATH\"; {cmd}");
                }
                let line = cmd.replace(['\'', '"', '\\'], "");
                check(
                    op == "run_command"
                        && self.role == "full"
                        && literal_document_read(original, self.head)
                        || !line.contains(".explore")
                            && !line.contains("core/mainline.md")
                            && !line.contains(".archive")
                            && !line.contains("tmux kill")
                            && !mentions_history(&line, &self.past),
                    "请通过探索页管理主线及历史实验。",
                )?;
                if let Some(name) = bound {
                    check(
                        scope::explicit_operands(&line, name),
                        "请仅操作对话绑定的实验，跨实验修改需提交审核。",
                    )?;
                }
                if original
                    .split(|c: char| c.is_whitespace() || ";|&()".contains(c))
                    .any(|s| {
                        matches!(
                            s.rsplit('/').next(),
                            Some("rm" | "rmdir" | "unlink" | "-delete")
                        )
                    })
                    || line.contains("rmtree(")
                {
                    let owner = bound.map(str::to_owned);
                    let targets = owner.as_ref().map(std::slice::from_ref).unwrap_or(&self.active);
                    check(
                        literal_cleanup(original, targets),
                        "请使用当前实验内的明确路径。整项删除必须由用户在面板确认。",
                    )?;
                }
                if op != "run_command" {
                    self.layout("ensure_layout", a)?;
                    return self.task(op, a, &cmd);
                }
                let proc = if let Some(name) = self.execution_target(a)? {
                    self.execute_step(name, &cmd, monitor::step_label(a, op))?
                } else {
                    Command::new("bash")
                        .args(["-lc", &cmd])
                        .stdin(Stdio::null())
                        .output()?
                };
                let output = String::from_utf8_lossy(&proc.stdout);
                if !proc.status.success() {
                    return Err(String::from_utf8_lossy(&proc.stderr)
                        .chars()
                        .collect::<String>()
                        .into());
                }
                // Preserve the first page for old clients. Remaining pages belong
                // to the same execution, including for non-idempotent commands.
                let mut chars = output.chars();
                let first = chars.by_ref().take(120000).collect::<String>();
                let mut pages = vec![];
                while !chars.as_str().is_empty() {
                    pages.push(chars.by_ref().take(120000).collect::<String>());
                }
                Ok(
                    json!({"output":first,"exit":0,"truncated":!pages.is_empty(),"continuation":pages,"stderr":String::from_utf8_lossy(&proc.stderr)}),
                )
            }
        }
    }
}

// These resources are inputs to the user's plotting interpreter. No control
// operation starts the project interpreter.
impl Workspace {
    pub fn figure(&self, op: &str, a: &V) -> R<V> {
        let path = safe(field(a, "path")?)?;
        check(path.is_file(), "找不到科研绘图文件。")?;
        if let Some(name) = self.validate_target(op, a)? {
            let relative = path.strip_prefix(".").unwrap_or(&path);
            check(
                ["experiments", "outputs"].iter().any(|base| relative.starts_with(Path::new(base).join(name))),
                "请使用绑定实验内的绘图文件。",
            )?;
        }
        let dir = tempfile::tempdir()?;
        let scripts = dir.path().join("scripts");
        let palette = dir.path().join("skills/cube-plot-style/references");
        fs::create_dir_all(&scripts)?;
        fs::create_dir_all(&palette)?;
        fs::write(
            scripts.join("cube_plot.py"),
            include_bytes!("../../../research/cube/cube_plot.py"),
        )?;
        fs::write(
            scripts.join("check_palette.py"),
            include_bytes!("../../../research/cube/check_palette.py"),
        )?;
        fs::write(
            palette.join("palette.json"),
            include_bytes!(
                "../../../plugins/kuromimi/skills/cube-plot-style/references/palette.json"
            ),
        )?;
        let envs = environments();
        let env = a["environment"].as_str().unwrap_or("system");
        let interp = if Path::new(env).is_absolute()
            && Path::new(env)
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| {
                    n.starts_with("python")
                        && n[6..].chars().all(|c| c.is_ascii_digit() || c == '.')
                }) {
            env
        } else {
            field(&envs, env)?
        };
        let mut cmd = Command::new(interp);
        cmd.env("PYTHONPATH", &scripts).arg("--");
        if op == "validate_figure" {
            cmd.arg(scripts.join("check_palette.py"));
        }
        cmd.arg(path)
            .args(list(&a["arguments"]).filter_map(V::as_str));
        let output = if let Some(name) = self.execution_target(a)? {
            let quote =
                |s: &std::ffi::OsStr| format!("'{}'", s.to_string_lossy().replace('\'', "'\\''"));
            let command = format!(
                "PYTHONPATH={} {} {}",
                quote(scripts.as_os_str()),
                quote(cmd.get_program()),
                cmd.get_args().map(quote).collect::<Vec<_>>().join(" ")
            );
            self.execute_step(name, &command, monitor::step_label(a, op))?
        } else {
            cmd.stdin(Stdio::null()).output()?
        };
        check(
            output.status.success(),
            &String::from_utf8_lossy(&output.stderr),
        )?;
        Ok(ok(&String::from_utf8_lossy(&output.stdout)))
    }
}

#[cfg(test)]
mod cleanup_tests {
    use super::*;
    #[test]
    fn historical_path_components() {
        let past = HashMap::from([("pilot".to_owned(), 1usize)]);
        assert!(mentions_history("cat experiments/pilot/source", &past));
        assert!(mentions_history("touch outputs/pilot", &past));
        assert!(!mentions_history(
            "python experiments/pilot--KM2/main.py",
            &past
        ));
        assert!(!mentions_history(
            "python experiments/pilot.v2/main.py",
            &past
        ));
    }
    #[test]
    fn scoped_operands() {
        let active = vec!["pilot".to_string()];
        let ok = |s| literal_cleanup(s, &active);
        assert!(ok(
            "rm -rf outputs/pilot/scratch && rm experiments/pilot/result.csv"
        ));
        for cmd in [
            "rm -rf experiments/pilot/",
            "rm -rf outputs/pilot/.",
            "rm outputs/pilot/*",
            "rm outputs/pilot/../other/a",
            "rm outputs/pilot/a; rm outputs/pilot",
            "rm outputs/pilot/a && cd /",
            "rm outputs/other/file",
        ] {
            assert!(!ok(cmd), "{cmd}");
        }
    }
}
