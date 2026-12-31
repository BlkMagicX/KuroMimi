// Metadata is advisory. It must never block a command or change the journal cursor.
use super::*;

fn store(dir: &Path, step: &V) -> R<()> {
    let mut tmp = NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut tmp, step)?;
    tmp.persist(dir.join("step.json"))?;
    Ok(())
}

fn load(path: &Path) -> Option<(V, f64)> {
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let m = file.metadata().ok()?;
    if !m.is_file() || m.nlink() != 1 || m.len() > 4096 || m.uid() != unsafe { libc::geteuid() } {
        return None;
    }
    let age = m
        .modified()
        .ok()?
        .elapsed()
        .unwrap_or_default()
        .as_secs_f64();
    Some((serde_json::from_reader(file.take(4097)).ok()?, age))
}

pub(super) fn stamp(time: time::OffsetDateTime) -> String {
    let t = time.to_offset(time::UtcOffset::from_hms(8, 0, 0).unwrap());
    format!(
        "{} {:02}:{:02}:{:02} UTC+8",
        t.date(),
        t.hour(),
        t.minute(),
        t.second()
    )
}

pub(super) struct Step<'a> {
    dir: &'a Path,
    state: V,
    event: PathBuf,
    start: Instant,
}

impl<'a> Step<'a> {
    pub(super) fn begin(dir: &'a Path, label: &str, cmd: &mut Command) -> Self {
        let start = Instant::now();
        let now = time::OffsetDateTime::now_utc();
        let id = now.unix_timestamp_nanos().to_string();
        let event = dir.join(format!("progress-{id}.json"));
        let state = json!({"id":id,"label":label,"started":now.unix_timestamp_nanos()/1_000_000,
            "offset":dir.join("output").symlink_metadata().map(|m| m.len()).unwrap_or(0)});
        if store(dir, &state).is_ok() {
            cmd.env("KUROMIMI_PROGRESS_FILE", &event)
                .env("KUROMIMI_RUN_ID", &id);
        } else {
            let _ = fs::remove_file(dir.join("step.json"));
        }
        println!("\n── {}  {} ──", stamp(now), label);
        Self {
            dir,
            state,
            event,
            start,
        }
    }
    pub(super) fn finish(mut self, code: i32) {
        let seconds = self.start.elapsed().as_secs_f64();
        self.state["exit"] = json!(code);
        self.state["elapsed"] = json!(seconds);
        let _ = store(self.dir, &self.state);
        let _ = fs::remove_file(self.event);
        let status = if code == 0 {
            "Done"
        } else {
            "Failed or interrupted"
        };
        println!("\n── {status} · exit {code} · {seconds:.1}s ──");
    }
}

fn clean(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).take(100).collect()
}

fn sample(dir: &Path, id: &str) -> Option<V> {
    let (v, age) = load(&dir.join(format!("progress-{id}.json")))?;
    let seq = v["seq"].as_u64()?;
    let done = v["done"].as_u64()?;
    let total = v["total"].as_u64();
    if v["run_id"] != id
        || (!v["total"].is_null() && total.is_none())
        || total.is_some_and(|t| t == 0 || t < done)
    {
        return None;
    }
    Some(json!({"seq":seq,"done":done,"total":total,"age":age,
        "stage":clean(get(&v,"stage")),"current":clean(get(&v,"current")),
        "unit":clean(get(&v,"unit")),"eta":v["eta_s"].as_f64().filter(|n|n.is_finite()&&*n>=0.),
        "rate":v["rate"].as_f64().filter(|n|n.is_finite()&&*n>0.)}))
}

// Even when the reader is browsing older pages, look only at the current
// step's recent output. Send a single candidate line, never replay the tail.
pub(super) fn snapshot(dir: &Path, file: &mut File, total: u64) -> Option<V> {
    let (mut step, _) = load(&dir.join("step.json"))?;
    let id = step["id"].as_str()?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) || id.len() > 30 {
        return None;
    }
    let offset = step["offset"].as_u64()?;
    if offset > total {
        return None;
    }
    if step["exit"].is_null() {
        let event = sample(dir, id);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64;
        step["elapsed"] = json!(now.saturating_sub(step["started"].as_u64()?) as f64 / 1000.);
        if let Some(event) = event {
            step["sample"] = event;
            return Some(step);
        }
    } else if step["exit"] == 0 {
        return Some(step);
    }
    let begin = offset.max(total.saturating_sub(8192));
    file.seek(SeekFrom::Start(begin)).ok()?;
    let mut buf = vec![0; (total - begin) as usize];
    file.read_exact(&mut buf).ok()?;
    let text = sgr(&String::from_utf8_lossy(&buf));
    let mut lines = text.rsplit(['\r', '\n']).filter(|s| s.len() <= 1024);
    if step["exit"].is_null() {
        if let Some(line) = lines.find(|s| s.contains("%|") && s.contains('/') && s.contains('[')) {
            step["candidate"] = json!(line);
            step["age"] = json!(file
                .metadata()
                .ok()?
                .modified()
                .ok()?
                .elapsed()
                .unwrap_or_default()
                .as_secs_f64());
        }
    } else if let Some(line) = lines.find(|s| {
        s.contains("Error:") || s.contains("Exception:") || s.contains("Segmentation fault")
    }) {
        step["error"] = json!(clean(line));
    }
    Some(step)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_rolls_over_to_beijing_date() {
        let time = time::OffsetDateTime::from_unix_timestamp(16 * 3600 + 4).unwrap();
        assert_eq!(stamp(time), "1970-01-02 00:00:04 UTC+8");
    }

    #[test]
    fn samples_are_scoped_and_exit_is_authoritative() -> R<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("output");
        fs::write(&path, "old: 100%|#| 1/1 [00:01<00:00, 1it/s]\n")?;
        let mut file = File::open(&path)?;
        let mut cmd = Command::new("sh");
        let step = Step::begin(dir.path(), "Train", &mut cmd);
        let mut snap =
            || snapshot(dir.path(), &mut file, fs::metadata(&path).unwrap().len()).unwrap();
        assert!(snap()["candidate"].is_null());
        let mut out = File::options().append(true).open(&path)?;
        writeln!(
            out,
            "accuracy 19.2%\rTrain:  50%|# | 5/10 [00:03<00:03, 1.5it/s]"
        )?;
        assert!(get(&snap(), "candidate").starts_with("Train:"));
        let id = step.state["id"].clone();
        for invalid in [
            json!({"run_id":"other","seq":1,"done":2}),
            json!({"run_id":id,"seq":1,"done":3,"total":2}),
        ] {
            fs::write(&step.event, invalid.to_string())?;
            assert!(snap()["sample"].is_null());
        }
        fs::write(&step.event, vec![0; 5000])?;
        assert!(snap()["sample"].is_null());
        fs::remove_file(&step.event)?;
        std::os::unix::fs::symlink(&path, &step.event)?;
        assert!(snap()["sample"].is_null());
        fs::remove_file(&step.event)?;
        cmd.args(["-c",r#"printf '{"run_id":"%s","seq":2,"done":5,"total":10,"rate":1.5,"eta_s":3}' "$KUROMIMI_RUN_ID" > "$KUROMIMI_PROGRESS_FILE""#]);
        assert!(cmd.status()?.success());
        assert_eq!(snap()["sample"]["done"], 5);
        assert_eq!(snap()["sample"]["eta"].as_f64(), Some(3.));
        writeln!(out, "TypeError: invalid input")?;
        step.finish(1);
        assert_eq!(snap()["exit"], 1);
        assert!(snap()["sample"].is_null());
        assert_eq!(snap()["error"], "TypeError: invalid input");
        let next = Step::begin(dir.path(), "Retry", &mut cmd);
        assert_ne!(snap()["id"], id);
        assert!(snap()["candidate"].is_null());
        next.finish(0);
        assert_eq!(snap()["exit"], 0);
        Ok(())
    }
}
