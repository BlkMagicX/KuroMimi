use super::*;

// The trailing slash in the local ledger distinguishes tracked (including
// empty) directories from files. Never accept native path syntax from a peer.
pub(super) fn valid(path: &str) -> bool {
    path.split('/').all(|s| {
        !s.is_empty()
            && !matches!(s, "." | "..")
            && !s.eq_ignore_ascii_case("raw")
            && !s.contains(['\\', ':'])
            && !s.chars().any(char::is_control)
            && (!cfg!(windows) || windows_part(s.trim_start_matches('.')))
    })
}

pub(super) fn same_time(stat: &fs::Metadata, remote: u64) -> Result<bool> {
    let precision = if cfg!(windows) { 100 } else { 1 };
    Ok(
        stat.modified()?.duration_since(UNIX_EPOCH)?.as_nanos() / precision
            == remote as u128 / precision,
    )
}

pub(super) fn metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(m) => Ok(Some(m)),
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

impl Plan {
    // Never infer deletion from missing entries, policy filters or a broken
    // connection. Validate all batches before moving the first local file.
    pub(super) fn confirm(&self, c: &Client) -> Result<Vec<String>> {
        let Some(rev) = &self.revision else {
            return Ok(vec![]);
        };
        let mut confirmed = vec![];
        let mut pending = &self.removals[..];
        while !pending.is_empty() {
            let mut count = pending.len().min(256);
            while count > 1 && serde_json::to_vec(&pending[..count])?.len() > 120 << 10 {
                count /= 2;
            }
            let (paths, rest) = pending.split_at(count);
            pending = rest;
            let data = c.packet("verify", &[], Some(&json!({"rev":rev,"paths":paths})))?;
            if data["rev"] != *rev {
                return Err("同步清单已变化，请重试。".into());
            }
            let absent: HashSet<String> = serde_json::from_value(data["absent"].clone())?;
            confirmed.extend(paths.iter().filter(|k| absent.contains(*k)).cloned());
        }
        Ok(confirmed)
    }

    pub(super) fn commit_mirror(
        &self,
        h: &Host,
        c: &Client,
        l: &Local,
        staging: &Path,
    ) -> Result<usize> {
        let mut absent = self.confirm(c)?;
        let mut files = self.files.clone();
        let mut old = Vec::new();
        let mut dirs = Vec::new();
        // Move files first, then prune only empty tracked directories, deepest first.
        absent.sort_by_key(|n| std::cmp::Reverse(n.len()));
        for key in &absent {
            files.as_object_mut().unwrap().remove(key);
            let name = key.trim_end_matches('/');
            let path = l.base.join(name);
            checked(&h.root, &path)?;
            let Some(m) = metadata(&path)? else { continue };
            if key.ends_with('/') {
                if m.is_dir() {
                    dirs.push(name);
                }
            } else if m.is_file() {
                old.push(name);
            }
        }
        let mut count = old.len();
        for item in &self.changes {
            let name = field(item, "path")?;
            let path = l.base.join(name);
            checked(&h.root, &path)?;
            if metadata(&path)?.is_some_and(|m| m.is_file()) {
                if item["before"].is_null() {
                    return Err("本地文件已变化，请重新同步。".into());
                }
                old.push(name);
            }
        }
        // Keep the original relative paths for recovery. Never let TempDir's
        // recursive destructor own any user data, including on an I/O error.
        let mut backup = None;
        let mut moved = vec![];
        let mut removed_dirs = vec![];
        let mut installed = vec![];
        let mut created = vec![];
        let mut reserve = || -> Result<PathBuf> {
            if backup.is_none() {
                backup = Some(
                    tempfile::Builder::new()
                        .prefix("KuroMimi-outputs-")
                        .tempdir_in(l.source.parent().unwrap())?
                        .keep(),
                );
            }
            Ok(backup.clone().unwrap())
        };
        let result = (|| -> Result<()> {
            for name in old {
                let from = l.base.join(name);
                checked(&h.root, &from)?;
                let Some(m) = metadata(&from)? else { continue };
                if !m.is_file() {
                    return Err("本地路径类型已变化。".into());
                }
                let to = reserve()?.join(name);
                fs::create_dir_all(to.parent().unwrap())?;
                if to.try_exists()? {
                    return Err("本地路径冲突。".into());
                }
                fs::rename(&from, &to)?;
                moved.push((from, to));
            }
            for name in dirs {
                let path = l.base.join(name);
                checked(&h.root, &path)?;
                if !path.is_dir() || fs::read_dir(&path)?.next().is_some() {
                    continue;
                }
                fs::create_dir_all(reserve()?.join(name))?;
                fs::remove_dir(&path)?;
                removed_dirs.push(path);
                count += 1;
            }
            for path in &self.folders {
                checked(&h.root, path)?;
                if !path.try_exists()? {
                    fs::create_dir_all(path)?;
                    created.push(path);
                } else if !path.is_dir() {
                    return Err("本地文件占用远端目录位置。".into());
                }
            }
            for item in &self.changes {
                let name = field(item, "path")?;
                let from = staging.join(name);
                let dest = l.base.join(name);
                checked(&h.root, &dest)?;
                fs::create_dir_all(dest.parent().unwrap())?;
                // Same-volume atomic install which cannot overwrite a concurrent edit.
                fs::hard_link(&from, &dest)?;
                installed.push(dest);
            }
            if files != l.previous()? {
                save(&l.source.with_extension("files.json"), &files)?
            }
            Ok(())
        })();
        if let Err(err) = result {
            for path in installed.into_iter().rev() {
                // Never move a concurrent edit into the temporary download directory.
                if let Ok(rel) = path.strip_prefix(&l.base) {
                    if checked(&h.root, &path).is_ok()
                        && metadata(&path).is_ok_and(|m| m.is_some_and(|m| m.is_file()))
                    {
                        let rollback = tempfile::Builder::new()
                            .prefix("KuroMimi-rollback-")
                            .tempdir_in(l.source.parent().unwrap())?
                            .keep();
                        let copy = rollback.join(rel);
                        fs::create_dir_all(copy.parent().unwrap())?;
                        fs::rename(&path, copy)?;
                        let _ = crate::lifecycle::recycle(&rollback);
                    }
                }
            }
            for path in created.into_iter().rev() {
                let _ = fs::remove_dir(path);
            }
            for path in removed_dirs.into_iter().rev() {
                let _ = fs::create_dir_all(path);
            }
            for (from, to) in moved.into_iter().rev() {
                if !from.exists() && checked(&h.root, &from).is_ok() {
                    let _ = fs::rename(to, from);
                }
            }
            if let Some(dir) = backup {
                return Err(format!("{err} 未能恢复的副本保存在 {}", dir.display()).into());
            }
            return Err(err);
        }
        if let Some(dir) = backup {
            if crate::lifecycle::recycle(&dir).is_err() {
                return Err(
                    format!("同步完成，废纸篓不可用，旧副本保存在 {}", dir.display()).into(),
                );
            }
        }
        Ok(count)
    }
}
