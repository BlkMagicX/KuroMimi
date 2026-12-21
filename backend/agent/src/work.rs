use super::*;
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
    if op == "list_workspaces" {
        return Ok(json!({"workspaces":map}));
    }
    let root = std::env::current_dir()?;
    let id = field(a, "id")?;
    check(
        !id.is_empty()
            && id.chars().all(|c| c.is_alphanumeric() || "_-".contains(c))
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
    let pointer = reg.join("access-root");
    let base = if pointer.try_exists()? {
        PathBuf::from(fs::read_to_string(pointer)?.trim())
    } else {
        reg.join("access")
    };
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
                record["admin"] == actor
                    && record["id"] == id
                    && record["workspace"] == json!(root),
                "仅原管理员可以更改工作区注册。",
            )?;
        }
        if op == "register_workspace" {
            for (k, v) in map.as_object().ok_or("Invalid registry")? {
                let p = Path::new(v.as_str().ok_or("Invalid workspace")?);
                check(
                    if id == k {
                        p == root && exists
                    } else {
                        !p.starts_with(&root) && !root.starts_with(p)
                    },
                    "工作区 ID 已占用或目录重叠。",
                )?;
            }
            if !exists {
                if safe(".explore")?.exists() {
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
                write(&acl, &serde_json::to_vec(&record)?)?;
            }
            map[id] = json!(root);
        } else {
            check(exists && map[id] == json!(root), "注册记录不匹配。")?;
            map.as_object_mut().unwrap().remove(id);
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
        Ok(json!({"workspaces":map}))
    })();
    fs::remove_dir(&guard)?;
    result
}
fn ok(s: &str) -> V {
    json!({"output":s,"exit":0,"truncated":false})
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
        let mut module = "";
        let mut condition = "";
        let args = list(&a["arguments"]).collect::<Vec<_>>();
        for pair in args.chunks(2) {
            let value = pair.get(1).and_then(|v| v.as_str()).ok_or("缺少目录名。")?;
            check(valid(value) && !value.starts_with("__"), "无效的目录名。")?;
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
                    && !matches!(
                        fold(condition).as_str(),
                        "raw" | "fig" | "tab" | "report" | "venv" | "node_modules"
                    ),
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
                    (exists || !n.contains('.') && area == "experiment")
                        && (op != "create_experiment" || !exists),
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
            "model" | "features"
                if valid(n)
                    && n.rsplit_once("-M").is_some_and(|(prefix, num)| {
                        !prefix.is_empty() && num.parse::<u32>().is_ok_and(|i| i > 0)
                    }) =>
            {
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
    pub fn work(&mut self, op: &str, a: &V) -> R<V> {
        if let Some(k) = a["ceiling"].as_u64() {
            check(
                k == self.head as u64
                    && a["registration"] == self.id
                    && self.active.iter().any(|n| a["boundExperiment"] == *n),
                "对话所属实验已冻结。",
            )?;
        }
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
                fs::create_dir_all(p.parent().ok_or("Invalid path")?)?;
                write(&p, field(a, "content")?.as_bytes())?;
                Ok(ok(""))
            }
            _ => {
                let mut cmd = field(a, "command")?.to_owned();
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
                    !line.contains(".explore")
                        && !line.contains("core/mainline.md")
                        && !line.contains(".archive")
                        && !line.contains("tmux kill")
                        && !self.past.keys().any(|n| {
                            fold(&line).contains(&format!("experiments/{n}"))
                                || fold(&line).contains(&format!("outputs/{n}"))
                        }),
                    "请通过探索页管理主线及历史实验。",
                )?;
                if line
                    .split_whitespace()
                    .any(|s| matches!(s, "rm" | "rmdir" | "unlink" | "-delete"))
                    || line.contains("rmtree(")
                {
                    let roots = self
                        .active
                        .iter()
                        .flat_map(|n| [format!("experiments/{n}"), format!("outputs/{n}")])
                        .collect::<Vec<_>>();
                    check(
                        !line.contains("rmtree(")
                            && !line.contains("-delete")
                            && !line.contains("cd ")
                            && line
                                .split_whitespace()
                                .filter(|s| {
                                    !s.starts_with('-') && !matches!(*s, "rm" | "rmdir" | "unlink")
                                })
                                .all(|s| {
                                    roots.iter().any(|r| {
                                        s.strip_prefix(r)
                                            .and_then(|v| v.strip_prefix('/'))
                                            .is_some_and(|p| {
                                                !p.is_empty()
                                                    && !p.starts_with(['*', '?', '['])
                                                    && !p.contains("..")
                                                    && !p.contains([';', '&', '$', '|'])
                                            })
                                    })
                                }),
                        "整项删除必须由用户在面板确认。",
                    )?;
                }
                if op != "run_command" {
                    self.layout("ensure_layout", a)?;
                    return self.task(op, field(a, "experiment")?, &cmd);
                }
                let proc = Command::new("bash")
                    .args(["-lc", &cmd])
                    .stdin(Stdio::null())
                    .output()?;
                let output = String::from_utf8_lossy(&proc.stdout);
                if !proc.status.success() {
                    return Err(String::from_utf8_lossy(&proc.stderr)
                        .chars()
                        .take(2000)
                        .collect::<String>()
                        .into());
                }
                Ok(
                    json!({"output":output.chars().take(120000).collect::<String>(),"exit":0,"truncated":output.chars().count()>120000}),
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
        let output = cmd
            .arg(path)
            .args(list(&a["arguments"]).filter_map(V::as_str))
            .stdin(Stdio::null())
            .output()?;
        check(
            output.status.success(),
            &String::from_utf8_lossy(&output.stderr),
        )?;
        Ok(ok(&String::from_utf8_lossy(&output.stdout)))
    }
}
