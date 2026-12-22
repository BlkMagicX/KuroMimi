use super::*;
use crate::lifecycle::{valid_exp, Stage};
use time::OffsetDateTime;
fn snapshot(src: &Path, dst: &Path, configs: bool) -> R<usize> {
    copy_sources(src, src, dst, configs, &HashSet::new())
}
fn copy_sources(
    base: &Path,
    src: &Path,
    dst: &Path,
    configs: bool,
    selected: &HashSet<&str>,
) -> R<usize> {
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
            count += copy_sources(base, &e.path(), &out, configs, selected)?;
            continue;
        }
        if !e.file_type()?.is_file() {
            continue;
        }
        let ext = n
            .rsplit_once('.')
            .map(|v| v.1.to_lowercase())
            .unwrap_or_default();
        if !selected.is_empty(){
            if !selected.contains(e.path().strip_prefix(base)?.to_str().ok_or("Invalid file")?){continue;}
        }else if !"py pyi r m jl sh bash ps1 c cc cpp h hpp cu cuh rs go java js ts lua scala ipynb"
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
const DOCUMENT_BYTES: usize = 128 << 20;

// Only a verified one-shot publication reaches this point. Stage bytes before
// moving any file and bind every stream to its signed length and digest.
fn receive(input: &mut impl io::Read, raw: &V, out: &mut impl Write) -> R<()> {
    use sha2::{Digest, Sha256};
    if let Some(encoded) = raw.as_str() {
        out.write_all(&STANDARD.decode(encoded)?)?;
        return Ok(());
    }
    let size = raw["size"].as_u64().ok_or("无效的文件长度。")?;
    check(
        raw["stream"].is_u64() && (1..=4u64 << 30).contains(&size),
        "请检查上传文件。",
    )?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 256 << 10];
    let mut remaining = size;
    while remaining > 0 {
        let n = remaining.min(buffer.len() as u64) as usize;
        input.read_exact(&mut buffer[..n])?;
        hash.update(&buffer[..n]);
        out.write_all(&buffer[..n])?;
        remaining -= n as u64;
    }
    check(
        raw["sha256"] == format!("{:x}", hash.finalize()),
        "文件校验失败，请重新上传。",
    )
}
fn uploaded_document(raw: &V) -> R<Vec<u8>> {
    check(
        raw["size"].as_u64().unwrap_or_default() <= DOCUMENT_BYTES as u64,
        "主线正文超过 128 MiB。",
    )?;
    let mut bytes = Vec::new();
    receive(&mut io::stdin().lock(), raw, &mut bytes)?;
    Ok(bytes)
}

fn document(bytes: &[u8]) -> R<&str> {
    let s = std::str::from_utf8(bytes)?.trim_start_matches('\u{feff}');
    check(
        !s.trim().is_empty() && !s.contains('\0') && bytes.len() <= DOCUMENT_BYTES,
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
    // Bind a review to exactly the inputs it can replace or use as evidence.
    // File digests also detect edits outside the metadata revision mechanism.
    pub(crate) fn publication_scope(&self, p: &V) -> R<V> {
        use sha2::{Digest, Sha256};
        fn digest(path: &Path) -> R<V> {
            if !path.try_exists()? {
                return Ok(V::Null);
            }
            let mut hash = Sha256::new();
            io::copy(&mut File::open(path)?, &mut hash)?;
            Ok(json!(format!("{:x}", hash.finalize())))
        }
        let action = field(p, "action")?;
        check(
            self.role == "full" && matches!(action, "publish" | "baseline" | "revise"),
            "请核对主线权限。",
        )?;
        let mut scope = json!({"head":self.head,"documents":{}});
        if self.head > 0 {
            let row = &self.data["versions"][self.head - 1];
            for name in ["mainline.md", "baseline.md", "evolution.md"] {
                if action == "publish" || p["files"].get(name).is_some() {
                    scope["documents"][name] =
                        digest(&safe(format!(".explore/{}/{name}", self.head))?)?;
                }
            }
            if action == "publish" || p.get("summary").is_some() {
                scope["summary"] = json!(format!("{:x}", Sha256::digest(get(row, "summary"))));
            }
            if action == "baseline" {
                scope["baseline"] = row["baseline"].clone();
            }
        }
        if action == "publish" {
            scope["goal"] = json!(format!("{:x}", Sha256::digest(get(&self.data, "goal"))));
            for basis in list(&p["basis"]) {
                let name = basis.as_str().ok_or("无效的演进依据。")?;
                let leaf = &self.data["leaves"][name];
                scope["basis"][name] = json!([
                    format!("{:x}", Sha256::digest(serde_json::to_vec(leaf)?)),
                    digest(&conclusion(name)?)?
                ]);
            }
        }
        Ok(scope)
    }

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
                    && acl["isolated"] != true
                    && acl["accessRevision"] == p["accessRevision"]
                    && acl["workspace"] == json!(self.root)
                    && acl["id"] == self.id,
                "授权记录已变化。",
            )?;
            slots(&mut acl)?;
            if role != "full" && acl["successor"] == key {
                acl.as_object_mut().unwrap().remove("successor");
            }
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
                    let mut selected = HashSet::new();
                    for path in list(&p["sources"]) {
                        let path = path.as_str().ok_or("无效的继承文件。")?;
                        check(
                            path.split('/').all(valid) && selected.insert(path),
                            "请核对继承文件。",
                        )?;
                    }
                    let count = copy_sources(&from, &from, &code, false, &selected)?;
                    check(
                        count > 0 && (selected.is_empty() || count == selected.len()),
                        "请核对继承文件，不能包含链接、隐藏文件、数据或输出目录。",
                    )?;
                    fs::create_dir(tmp.join("out"))?;
                    fs::create_dir_all("outputs")?;
                    stage.mv(code, format!("experiments/{dest}"))?;
                    stage.mv(tmp.join("out"), format!("outputs/{dest}"))?;
                }
                "publish" => {
                    let same_members = |given: &V, actual: &[String]| {
                        let Some(names) = given.as_array() else {
                            return false;
                        };
                        let mut names = names.iter().filter_map(V::as_str).collect::<Vec<_>>();
                        let mut expected = actual.iter().map(String::as_str).collect::<Vec<_>>();
                        names.sort_unstable();
                        expected.sort_unstable();
                        names == expected && given.as_array().unwrap().len() == actual.len()
                    };
                    check(
                        v == self.head + 1
                            && p["scope"].as_array().is_some_and(|a| a.len() == 2)
                            && same_members(&p["scope"][0], &self.active)
                            && same_members(&p["scope"][1], &self.archived),
                        "冻结实验范围或主线版本已变化，请重新核对。",
                    )?;
                    check(
                        files.contains_key("mainline.md")
                            && (v == 1
                                || files.contains_key("baseline.md")
                                    && files.contains_key("evolution.md")),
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
                        if matches!(
                            name.as_str(),
                            "mainline.md" | "baseline.md" | "evolution.md"
                        ) {
                            let bytes = if raw["inherit"] == true {
                                check(v > 1, "首版没有可继承文档。")?;
                                fs::read(safe(root.join((v - 1).to_string()).join(name))?)?
                            } else {
                                uploaded_document(raw)?
                            };
                            document(&bytes)?;
                            fs::write(edition.join(name), bytes)?;
                        } else {
                            attachments.push(name);
                            fs::create_dir_all(edition.join("attachments"))?;
                            let mut file =
                                File::create_new(edition.join("attachments").join(name))?;
                            receive(&mut io::stdin().lock(), raw, &mut file)?;
                        }
                    }
                    let bytes = fs::read(edition.join("mainline.md"))?;
                    let body = document(&bytes)?;
                    let mut basis = vec![];
                    for exp in p["basis"].as_array().ok_or("无效的演进依据。")? {
                        let n = exp.as_str().ok_or("Invalid basis")?;
                        let historical = self.past.get(&fold(n)).is_some_and(|&k| {
                            k > 0
                                && k < self.head
                                && self.edition_members(k).contains(&n)
                                && !list(&self.data["versions"][k - 1]["archived"]).any(|s| s == n)
                        });
                        check(
                            (self.active.iter().any(|s| s == n) || historical)
                                && safe(format!("experiments/{n}"))?.is_dir()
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
                        // Advancing the edition leaves experiment directories and
                        // existing jobs in place. Only snapshot shared sources here.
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
                        self.data["goal"] = json!(clean(&p["goal"], TEXT_BYTES)?);
                    }
                    let summary = clean(&json!(get(p, "summary")), TEXT_BYTES)?;
                    self.data["versions"].as_array_mut().unwrap().push(json!({"version":v,"date":date,"title":title(body),"summary":summary,"basis":basis,"evolution":files.contains_key("evolution.md"),"baseline":files.contains_key("baseline.md"),"attachments":attachments}));
                    stage.mv(edition, root.join(v.to_string()))?;
                }
                "revise" | "baseline" => {
                    check(
                        v > 0
                            && v == self.head
                            && !files.is_empty()
                            && (action == "revise" || files.len() == 1),
                        "只能编辑当前主线。",
                    )?;
                    for (name, encoded) in files {
                        let row = &mut self.data["versions"][v - 1];
                        let dst = safe(root.join(v.to_string()).join(name))?;
                        let bytes = uploaded_document(encoded)?;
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
                                ) && dst.is_file(),
                                "请选择当前主线的现有文档。",
                            )?;
                            let summary = if p["summary"].is_string() {
                                clean(&p["summary"], TEXT_BYTES)?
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
                            stage.mv(&dst, tmp.join(format!("old-{name}")))?;
                        }
                        row["updated"] = json!(updated);
                        fs::write(tmp.join("replacement"), bytes)?;
                        if tmp.join(format!("old-{name}")).exists() {
                            fs::set_permissions(
                                tmp.join("replacement"),
                                fs::metadata(tmp.join(format!("old-{name}")))?.permissions(),
                            )?;
                        }
                        stage.mv(tmp.join("replacement"), dst)?;
                    }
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
    let founder = URL_SAFE_NO_PAD.encode(Sha256::digest(get(acl, "activityOwner").as_bytes()));
    let slots = acl["memberOrder"]
        .as_array_mut()
        .ok_or("Invalid memberOrder")?;
    let mut missing = ids
        .iter()
        .map(|(_, v)| json!(v))
        .filter(|v| *v != founder && !slots.contains(v))
        .collect::<Vec<_>>();
    missing.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
    slots.extend(missing);
    let mut out = json!({});
    for (k, v) in ids {
        out[k] = json!(if v == founder {
            0
        } else {
            slots.iter().position(|s| *s == v).unwrap() + 1
        })
    }
    Ok(out)
}

#[cfg(test)]
mod upload_tests {
    use super::*;
    use sha2::{Digest, Sha256};
    #[test]
    fn publication_stream_framing() -> R<()> {
        let data = vec![0xAB; (768 << 10) + 7];
        let mut meta =
            json!({"size":data.len(),"stream":0,"sha256":format!("{:x}",Sha256::digest(&data))});
        let mut out = vec![];
        receive(&mut data.as_slice(), &meta, &mut out)?;
        assert_eq!(out, data);
        assert!(receive(&mut &data[..41], &meta, &mut io::sink()).is_err());
        meta["sha256"] = json!("changed");
        assert!(receive(&mut data.as_slice(), &meta, &mut io::sink()).is_err());
        assert_eq!(uploaded_document(&json!("dGVzdA=="))?, b"test");
        Ok(())
    }
}
