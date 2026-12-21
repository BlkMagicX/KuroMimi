use super::*;
use crate::lifecycle::{idle, valid_exp, Stage};
use time::OffsetDateTime;
fn snapshot(src: &Path, dst: &Path, configs: bool) -> R<usize> {
    let mut count = 0;
    fs::create_dir(dst)?;
    for ent in fs::read_dir(src)? {
        let e = ent?;
        let name = e.file_name();
        let n = name.to_str().ok_or("Invalid filename")?;
        if n.starts_with('.')
            || matches!(
                n,
                "__pycache__" | "node_modules" | "venv" | "raw" | "models" | "outputs" | "data"
            )
        {
            continue;
        }
        let out = dst.join(n);
        if e.file_type()?.is_dir() {
            count += snapshot(&e.path(), &out, configs)?;
            continue;
        }
        if !e.file_type()?.is_file() {
            continue;
        }
        let ext = n
            .rsplit_once('.')
            .map(|v| v.1.to_lowercase())
            .unwrap_or_default();
        if !"py pyi r m jl sh bash ps1 c cc cpp h hpp cu cuh rs go java js ts lua scala ipynb"
            .split_whitespace()
            .any(|s| s == ext)
            && !(configs
                && "toml yaml yml ini cfg json txt conf xml"
                    .split_whitespace()
                    .any(|s| s == ext))
        {
            continue;
        }
        if ext == "ipynb" {
            let mut notebook = read(e.path())?;
            for cell in notebook["cells"].as_array_mut().ok_or("Invalid notebook")? {
                cell.as_object_mut()
                    .ok_or("Invalid cell")?
                    .remove("attachments");
                if cell["cell_type"] == "code" {
                    cell["outputs"] = json!([]);
                    cell["execution_count"] = V::Null;
                }
            }
            fs::write(out, serde_json::to_vec(&notebook)?)?;
        } else {
            fs::copy(e.path(), out)?;
        }
        count += 1;
    }
    Ok(count)
}
fn document(bytes: &[u8]) -> R<&str> {
    let s = std::str::from_utf8(bytes)?.trim_start_matches('\u{feff}');
    check(
        !s.trim().is_empty() && !s.contains('\0') && bytes.len() <= 24 << 20,
        "无效的主线文档。",
    )?;
    Ok(s)
}
fn title(s: &str) -> String {
    s.lines()
        .find(|s| s.starts_with("# "))
        .unwrap_or_default()
        .trim_start_matches(['#', ' '])
        .trim()
        .chars()
        .take(120)
        .collect()
}
impl Workspace {
    fn approve(&self, p: &V) -> R<()> {
        let key = field(p, "target")?;
        let role = field(p, "role")?;
        let note = clean(&p["label"], 48)?;
        check(
            self.actor == self.data["admin"]
                && key != self.actor
                && matches!(role, "read" | "full" | "experiment" | "revoke")
                && !note.chars().any(char::is_control)
                && key
                    .strip_prefix("ssh-ed25519 ")
                    .is_some_and(|s| s.len() == 68 && STANDARD.decode(s).is_ok()),
            "请核对设备权限。",
        )?;
        let lock = self.acl_dir.join(format!(".{}.lock", self.id));
        fs::create_dir(&lock)?;
        let result = (|| -> R<()> {
            let file = self.acl_dir.join(format!("{}.json", self.id));
            let mut acl = read(&file)?;
            check(
                acl["admin"] == self.actor
                    && acl["accessRevision"] == p["accessRevision"]
                    && acl["workspace"] == json!(self.root)
                    && acl["id"] == self.id,
                "授权记录已变化。",
            )?;
            slots(&mut acl)?;
            if role == "revoke" {
                check(
                    acl["members"]
                        .as_object_mut()
                        .ok_or("Invalid ACL")?
                        .remove(key)
                        .is_some(),
                    "设备未授权。",
                )?;
            } else {
                acl["members"][key] = json!({"role":role,"label":note});
            }
            slots(&mut acl)?;
            acl["accessRevision"] = json!(format!(
                "{:032x}",
                SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
            ));
            write(&file, &serde_json::to_vec(&acl)?)
        })();
        fs::remove_dir(&lock)?;
        result
    }
    pub fn publish(&mut self, p: &V) -> R<V> {
        let action = field(p, "action")?;
        if action == "approve" {
            self.approve(p)?;
            return Ok(json!({"version":self.head}));
        }
        let v = version(p, 0)?;
        let root = safe(".explore")?;
        let new = !root.try_exists()?;
        if new {
            fs::create_dir(&root)?;
        }
        let mut stage = Stage::new(&root)?;
        let tmp = stage.path.clone();
        let result = (|| -> R<()> {
            let files = p["files"].as_object().ok_or("无效文档列表。")?;
            let now = OffsetDateTime::now_utc();
            let date = now.date().to_string();
            let updated = format!(
                "{}T{:02}:{:02}:{:02}.{:06}+00:00",
                date,
                now.hour(),
                now.minute(),
                now.second(),
                now.microsecond()
            );
            match action {
                "inherit" => {
                    let n = field(p, "experiment")?;
                    let dest = field(p, "target")?;
                    check(
                        v > 0
                            && v < self.head
                            && self.past.get(&fold(n)) == Some(&v)
                            && valid_exp(dest)
                            && !dest.contains('.')
                            && dest.chars().count() <= 80
                            && !self.past.contains_key(&fold(dest)),
                        "请核对继承实验。",
                    )?;
                    for folder in ["experiments", "outputs", ".archive"] {
                        check(
                            !safe(Path::new(folder).join(dest))?.try_exists()?,
                            "新名称已使用。",
                        )?;
                    }
                    let from = safe(format!("experiments/{n}"))?;
                    let code = tmp.join("code");
                    check(snapshot(&from, &code, false)? > 0, "未找到可继承的代码。")?;
                    fs::create_dir(tmp.join("out"))?;
                    fs::create_dir_all("outputs")?;
                    stage.mv(code, format!("experiments/{dest}"))?;
                    stage.mv(tmp.join("out"), format!("outputs/{dest}"))?;
                }
                "publish" => {
                    check(
                        v == self.head + 1
                            && (v == 1 || self.data["versions"][v - 2]["baseline"] == true)
                            && p["scope"] == json!([self.active, self.archived]),
                        "实验范围或版本已变化。",
                    )?;
                    check(
                        files.contains_key("mainline.md")
                            && if v == 1 {
                                !files.contains_key("evolution.md")
                            } else {
                                files.contains_key("baseline.md")
                                    && files.contains_key("evolution.md")
                            },
                        "请补齐发布文档。",
                    )?;
                    let mut attachments = vec![];
                    let mut names = HashSet::new();
                    let edition = tmp.join("edition");
                    fs::create_dir(&edition)?;
                    for (name, raw) in files {
                        check(
                            valid(name)
                                && names.insert(fold(name))
                                && !name.chars().any(char::is_control),
                            "无效或重复的文件名。",
                        )?;
                        let bytes = STANDARD.decode(raw.as_str().ok_or("Invalid file")?)?;
                        if matches!(
                            name.as_str(),
                            "mainline.md" | "baseline.md" | "evolution.md"
                        ) {
                            document(&bytes)?;
                            fs::write(edition.join(name), bytes)?;
                        } else {
                            attachments.push(name);
                            fs::create_dir_all(edition.join("attachments"))?;
                            fs::write(edition.join("attachments").join(name), bytes)?;
                        }
                    }
                    let bytes = fs::read(edition.join("mainline.md"))?;
                    let body = document(&bytes)?;
                    let mut basis = vec![];
                    for exp in p["basis"].as_array().ok_or("无效的演进依据。")? {
                        let n = exp.as_str().ok_or("Invalid basis")?;
                        check(
                            self.active.iter().any(|s| s == n)
                                && self.data["leaves"][n]["included"] == true
                                && !text(&conclusion(n)?)?.trim().is_empty(),
                            "请核对演进依据。",
                        )?;
                        if !basis.contains(&n) {
                            basis.push(n)
                        }
                    }
                    if v > 1 {
                        let prior = root.join((v - 1).to_string());
                        check(
                            document(&fs::read(safe(prior.join("mainline.md"))?)?)?.trim()
                                != body.trim(),
                            "新版本总纲需有实质变化。",
                        )?;
                        for n in &self.active {
                            idle(
                                n,
                                &[
                                    Path::new("experiments").join(n),
                                    Path::new("outputs").join(n),
                                ],
                            )?;
                        }
                        for folder in ["core", "configs"] {
                            let src = safe(folder)?;
                            if src.is_dir() {
                                snapshot(&src, &tmp.join(folder), folder == "configs")?;
                                stage.mv(tmp.join(folder), prior.join(folder))?;
                            }
                        }
                        let goal = self.data["goal"].clone();
                        let last = &mut self.data["versions"][v - 2];
                        last["goal"] = goal;
                        last["experiments"] =
                            json!(self.active.iter().chain(&self.archived).collect::<Vec<_>>());
                        last["archived"] = json!(self.archived);
                    }
                    if p["goal"].is_string() {
                        self.data["goal"] = json!(clean(&p["goal"], 300)?);
                    }
                    let summary = clean(&json!(get(p, "summary")), 400)?;
                    self.data["versions"].as_array_mut().unwrap().push(json!({"version":v,"date":date,"title":title(body),"summary":summary,"basis":basis,"baseline":files.contains_key("baseline.md"),"attachments":attachments}));
                    stage.mv(edition, root.join(v.to_string()))?;
                }
                "revise" | "baseline" => {
                    check(
                        v > 0 && v == self.head && files.len() == 1,
                        "只能编辑当前主线的一份文档。",
                    )?;
                    let (name, encoded) = files.iter().next().unwrap();
                    let row = &mut self.data["versions"][v - 1];
                    let dst = safe(root.join(v.to_string()).join(name))?;
                    let bytes = STANDARD.decode(encoded.as_str().ok_or("Invalid file")?)?;
                    let body = document(&bytes)?;
                    if action == "baseline" {
                        check(
                            v == 1 && name == "baseline.md" && row["baseline"] == false,
                            "首版已有基线。",
                        )?;
                        row["baseline"] = json!(true);
                    } else {
                        check(
                            matches!(
                                name.as_str(),
                                "mainline.md" | "baseline.md" | "evolution.md"
                            ) && dst.is_file()
                                && (v > 1 || name != "evolution.md"),
                            "请选择当前主线的现有文档。",
                        )?;
                        let summary = if p["summary"].is_string() {
                            clean(&p["summary"], 400)?
                        } else {
                            get(row, "summary").to_string()
                        };
                        check(
                            fs::read(&dst)? != bytes || summary != get(row, "summary"),
                            "文档没有变化。",
                        )?;
                        row["summary"] = json!(summary);
                        if name == "mainline.md" {
                            row["title"] = json!(title(body));
                        }
                        stage.mv(&dst, tmp.join("old"))?;
                    }
                    row["updated"] = json!(updated);
                    fs::write(tmp.join("replacement"), bytes)?;
                    if tmp.join("old").exists() {
                        fs::set_permissions(
                            tmp.join("replacement"),
                            fs::metadata(tmp.join("old"))?.permissions(),
                        )?;
                    }
                    stage.mv(tmp.join("replacement"), dst)?;
                }
                _ => return Err("未知主线操作。".into()),
            }
            self.persist()
        })();
        if let Err(e) = stage.finish(result) {
            if new {
                let _ = fs::remove_dir(root);
            }
            return Err(e);
        }
        if action != "inherit" {
            let _ = self.activity(
                if action == "publish" {
                    "publish"
                } else {
                    "edit"
                },
                &format!("v:{v}"),
                "",
            );
        }
        Ok(json!({"version":self.data["versions"].as_array().unwrap().len()}))
    }
}
pub fn slots(acl: &mut V) -> R<V> {
    use sha2::{Digest, Sha256};
    let ids = acl["members"]
        .as_object()
        .ok_or("Invalid members")?
        .keys()
        .map(|k| {
            (
                k.clone(),
                URL_SAFE_NO_PAD.encode(Sha256::digest(k.as_bytes())),
            )
        })
        .collect::<Vec<_>>();
    if acl.get("memberOrder").is_none() {
        acl["memberOrder"] = json!([])
    }
    let slots = acl["memberOrder"]
        .as_array_mut()
        .ok_or("Invalid memberOrder")?;
    let mut missing = ids
        .iter()
        .map(|(_, v)| json!(v))
        .filter(|v| !slots.contains(v))
        .collect::<Vec<_>>();
    missing.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
    slots.extend(missing);
    let mut out = json!({});
    for (k, v) in ids {
        out[k] = json!(slots.iter().position(|s| *s == v).unwrap() + 1)
    }
    Ok(out)
}
