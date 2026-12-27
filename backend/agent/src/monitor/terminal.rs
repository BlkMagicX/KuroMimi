//! A batch owns one existing or newly created tmux pane. The pane survives
//! worker exit (remain-on-exit); a later batch respawns only a dead pane.
//! The SSH connection is never the owner of a running experiment.
use super::*;
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const PAGE: u64 = 65536;
static INTERRUPTED: AtomicBool = AtomicBool::new(false);
extern "C" fn interrupted(_: libc::c_int) {
    INTERRUPTED.store(true, Ordering::SeqCst);
}

fn private_dir(path: &Path, create: bool) -> R<()> {
    if create && !path.try_exists()? {
        match fs::DirBuilder::new().mode(0o700).create(path) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e.into()),
            _ => {}
        }
    }
    let m = path.symlink_metadata()?;
    check(
        m.is_dir() && m.uid() == unsafe { libc::geteuid() } && m.mode() & 0o077 == 0,
        "终端记录目录权限异常。",
    )
}
fn lock(dir: &Path) -> R<File> {
    let f = File::options()
        .create(true)
        .append(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dir.join("lock"))?;
    f.lock()?;
    Ok(f)
}
fn reg() -> R<PathBuf> {
    Ok(std::env::home_dir()
        .ok_or("Missing home")?
        .join(".local/share/kuromimi"))
}
impl Workspace {
    fn terminal_dir(&self, name: &str) -> R<PathBuf> {
        use sha2::{Digest, Sha256};
        let meta = safe(Path::new("experiments").join(name))?.metadata()?;
        let key = json!([
            self.session_name(name),
            self.id,
            self.head,
            meta.dev(),
            meta.ino()
        ]);
        Ok(reg()?
            .join("terminals")
            .join(format!("{:x}", Sha256::digest(key.to_string()))))
    }

    pub(super) fn journal(&self, name: &str, a: &V) -> R<Option<V>> {
        if !self.active.iter().any(|n| n == name) {
            return Ok(None);
        }
        let dir = self.terminal_dir(name)?;
        if !dir.try_exists()? {
            return Ok(None);
        }
        private_dir(dir.parent().unwrap(), false)?;
        private_dir(&dir, false)?;
        let mut file = match File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(dir.join("output"))
        {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        let m = file.metadata()?;
        check(m.is_file() && m.nlink() == 1, "Invalid journal")?;
        let id = format!("{}-{}", dir.file_name().unwrap().to_string_lossy(), m.ino());
        let total = m.len();
        let same = get(a, "journal") == id;
        let pos = |k: &str| a[k].as_u64().filter(|v| same && *v <= total);
        let before = pos("before");
        let offset = pos("offset").filter(|_| before.is_none());
        let mut end = before
            .or_else(|| offset.map(|o| o.saturating_add(PAGE).min(total)))
            .unwrap_or(total);
        let mut start = offset.unwrap_or_else(|| end.saturating_sub(PAGE));
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = vec![0; (end - start) as usize];
        file.read_exact(&mut bytes)?;
        let mut skip = 0;
        if start > 0 && offset.is_none() {
            if let Some(idx) = bytes
                .iter()
                .take((PAGE / 2) as usize)
                .position(|b| *b == b'\n')
            {
                skip = idx + 1;
            } else {
                skip = bytes
                    .iter()
                    .take(3)
                    .take_while(|b| **b & 0xc0 == 0x80)
                    .count();
            }
            start += skip as u64;
        }
        // Keep any trailing partial codepoint for the next refresh.
        if before.is_none() {
            let tail = bytes.iter().rposition(|b| b & 0xc0 != 0x80).unwrap_or(0);
            if tail >= skip
                && std::str::from_utf8(&bytes[tail..]).is_err_and(|e| e.error_len().is_none())
            {
                end -= (bytes.len() - tail) as u64;
                bytes.truncate(tail);
            }
        }
        let text = sgr(&String::from_utf8_lossy(&bytes[skip..]));
        Ok(Some(
            json!({"id":id,"start":start,"end":end,"total":total,"text":text,"reset":before.is_none()&&offset.is_none()}),
        ))
    }

    pub(crate) fn execute_step(
        &self,
        name: &str,
        cmd: &str,
        label: &str,
    ) -> R<std::process::Output> {
        let result = tempfile::tempdir()?;
        let launch = self.submit(name, "", cmd, label, false, Some(result.path()))?;
        check(
            launch["state"] != "running",
            "实验终端正在执行其他步骤，本次命令未运行。可通过 start_experiment 显式排队。",
        )?;
        let start = Instant::now();
        let done = result.path().join("exit");
        let mut last_check = Instant::now();
        while !done.try_exists()? {
            check(
                start.elapsed() < Duration::from_secs(285),
                "等待超时，请在监控页确认执行状态，勿重复提交。",
            )?;
            std::thread::sleep(Duration::from_millis(75));
            if last_check.elapsed() >= Duration::from_secs(1) && !done.try_exists()? {
                last_check = Instant::now();
                let alive = self
                    .panes()?
                    .get(name)
                    .is_some_and(|v| v.iter().any(|r| r[2] == launch["pane"] && r[5] == "0"));
                check(
                    alive || done.try_exists()?,
                    "实验终端已中断，请检查监控页。",
                )?;
            }
        }
        // Give tmux time to mark a completed pane dead before the next
        // synchronous command arrives. A queued successor may already be running.
        for _ in 0..12 {
            if !self
                .panes()?
                .get(name)
                .is_some_and(|v| v.iter().any(|r| r[2] == launch["pane"] && r[5] == "0"))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        use std::os::unix::process::ExitStatusExt;
        let code = fs::read_to_string(done)?.parse::<i32>()?;
        Ok(std::process::Output {
            status: std::process::ExitStatus::from_raw(code << 8),
            stdout: fs::read(result.path().join("stdout"))?,
            stderr: fs::read(result.path().join("stderr"))?,
        })
    }

    pub(super) fn submit(
        &self,
        name: &str,
        selected: &str,
        cmd: &str,
        label: &str,
        enqueue: bool,
        result: Option<&Path>,
    ) -> R<V> {
        check(
            self.active.iter().any(|n| n == name) && lifecycle::valid_exp(name),
            "请选择当前实验。",
        )?;
        let dir = self.terminal_dir(name)?;
        private_dir(dir.parent().unwrap(), true)?;
        private_dir(&dir, true)?;
        let _lock = lock(&dir)?;
        let groups = self.panes()?;
        let rows = groups.get(name);
        let managed = rows
            .into_iter()
            .flatten()
            .filter(|r| r[8] == "1")
            .collect::<Vec<_>>();
        check(managed.len() <= 1, "存在旧版并行任务，请先确认原任务。")?;
        let old = managed.first();
        check(
            selected.is_empty() || old.is_some_and(|r| r[2] == selected),
            "任务窗格已变化，请刷新。",
        )?;
        let job = json!({"actor":self.actor,"experiment":name,"command":cmd,"label":label,"result":result});
        let queue = dir.join("queue");
        if let Some(p) = old.filter(|p| p[5] == "0") {
            if !enqueue {
                return Ok(json!({"session":name,"pane":p[2],"state":"running"}));
            }
            let mut q = read(&queue).map_err(|_| "当前终端未启用排队，请等待任务结束。")?;
            let batch = output(
                "tmux",
                &["display-message", "-p", "-t", &p[2], "#{@kuromimi_batch}"],
            )?;
            check(
                !batch.is_empty() && q["batch"] == batch && q["pane"] == p[2],
                "终端已切换，请刷新。",
            )?;
            let pending = q["jobs"].as_array_mut().ok_or("Invalid queue")?;
            pending.push(job);
            let position = pending.len();
            write(&queue, &serde_json::to_vec(&q)?)?;
            return Ok(json!({"session":name,"pane":p[2],"state":"queued","position":position}));
        }
        let cwd = self.root.to_str().ok_or("Invalid path")?;
        let exe = std::env::current_exe()?;
        let exe = exe.to_str().ok_or("Invalid executable")?;
        let path = dir.to_str().ok_or("Invalid path")?;
        let batch = SystemTime::now()
            .duration_since(UNIX_EPOCH)?
            .as_nanos()
            .to_string();
        let pane = if let Some(p) = old {
            check(
                output(
                    "tmux",
                    &[
                        "display-message",
                        "-p",
                        "-t",
                        &p[2],
                        "#{pane_dead}:#{@kuromimi_task}",
                    ],
                )? == "1:1",
                "终端状态已变化，请刷新。",
            )?;
            let pipe = output(
                "tmux",
                &[
                    "display-message",
                    "-p",
                    "-t",
                    &p[2],
                    "#{pane_pipe}:#{@kuromimi_journal}",
                ],
            )?;
            check(
                !pipe.starts_with("1:")
                    || pipe == format!("1:{}", dir.file_name().unwrap().to_string_lossy()),
                "该终端已有其他输出管道，未启动任务。",
            )?;
            // Never use -k, even if an external client wins the race.
            output(
                "tmux",
                &[
                    "respawn-pane",
                    "-t",
                    &p[2],
                    "-c",
                    cwd,
                    exe,
                    "--terminal-worker",
                    path,
                    &batch,
                    "@kuromimi_task",
                ],
            )?;
            p[2].clone()
        } else {
            check(
                rows.is_none(),
                "此实验已有手动管理的 tmux 终端，请在原终端继续。",
            )?;
            output(
                "tmux",
                &[
                    "new-session",
                    "-s",
                    &self.session_name(name),
                    "-d",
                    "-P",
                    "-F",
                    "#{pane_id}",
                    "-c",
                    cwd,
                    exe,
                    "--terminal-worker",
                    path,
                    &batch,
                    "@kuromimi_task",
                ],
            )?
        };
        for (k, v) in [
            ("remain-on-exit", "on"),
            ("@kuromimi_task", "1"),
            ("@kuromimi_batch", batch.as_str()),
        ] {
            output("tmux", &["set-option", "-p", "-t", &pane, k, v])?;
        }
        write(
            &queue,
            &serde_json::to_vec(&json!({"pane":pane,"batch":batch,"jobs":[job]}))?,
        )?;
        Ok(json!({"session":name,"pane":pane,"state":if old.is_some(){"resumed"}else{"started"}}))
    }
}

// Tee synchronous MCP output without merging its stdout and stderr response.
fn forward(mut stream: impl Read, mut copy: File) -> io::Result<()> {
    let mut buf = [0u8; 16384];
    loop {
        let n = stream.read(&mut buf)?;
        if n == 0 {
            return Ok(());
        }
        copy.write_all(&buf[..n])?;
        let mut tty = io::stdout().lock();
        tty.write_all(&buf[..n])?;
        tty.flush()?;
    }
}

fn run(job: &V, dir: &Path) -> R<i32> {
    let registry = reg()?;
    let name = field(job, "experiment")?;
    {
        let registry_lock = File::open(&registry)?;
        registry_lock.lock_shared()?;
        let project = File::open(".")?;
        project.lock_shared()?;
        let w = Workspace::load(&registry, field(job, "actor")?)?;
        check(
            matches!(w.role, "experiment" | "full")
                && w.active.iter().any(|e| e == name)
                && w.terminal_dir(name)? == dir,
            "实验已变化或授权失效，已取消待执行步骤。",
        )?;
    }
    let label = get(job, "label")
        .chars()
        .filter(|c| !c.is_control())
        .take(100)
        .collect::<String>();
    let started = Instant::now();
    let stamp = time::OffsetDateTime::now_utc();
    println!(
        "\n── {:02}:{:02}:{:02} UTC  {} ──",
        stamp.hour(),
        stamp.minute(),
        stamp.second(),
        label
    );
    let mut cmd = Command::new("bash");
    cmd.args(["-lc", field(job, "command")?])
        .env("PYTHONUNBUFFERED", "1");
    let status = if let Some(result) = job["result"].as_str() {
        let result = Path::new(result);
        let out = File::create_new(result.join("stdout"))?;
        let err = File::create_new(result.join("stderr"))?;
        let mut child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let a = std::thread::spawn(move || forward(stdout, out));
        let b = std::thread::spawn(move || forward(stderr, err));
        let status = child.wait()?;
        a.join().map_err(|_| "stdout")??;
        b.join().map_err(|_| "stderr")??;
        status
    } else {
        cmd.status()?
    };
    use std::os::unix::process::ExitStatusExt;
    let code = status
        .code()
        .unwrap_or_else(|| 128 + status.signal().unwrap_or(1));
    println!(
        "\n── {} · exit {} · {:.1}s ──",
        if code == 0 {
            "完成"
        } else {
            "失败或中断"
        },
        code,
        started.elapsed().as_secs_f64()
    );
    Ok(code)
}

pub(crate) fn worker() -> R<i32> {
    let dir = PathBuf::from(std::env::args().nth(2).ok_or("Missing directory")?);
    let batch = std::env::args().nth(3).ok_or("Missing batch")?;
    check(
        dir.parent() == Some(reg()?.join("terminals").as_path()),
        "Invalid terminal",
    )?;
    private_dir(&dir, false)?;
    let pane = std::env::var("TMUX_PANE")?;
    let queue = dir.join("queue");
    // Catch Ctrl-C in the supervisor only. exec resets the caught handler for children.
    unsafe {
        libc::signal(libc::SIGINT, interrupted as *const () as libc::sighandler_t);
    }
    let mut first = true;
    let mut result = None;
    let mut code = 0;
    loop {
        let job = {
            let _lock = lock(&dir)?;
            let mut q = read(&queue)?;
            check(q["batch"] == batch && q["pane"] == pane, "Terminal changed")?;
            let jobs = q["jobs"].as_array_mut().ok_or("Invalid queue")?;
            if jobs.is_empty() || code != 0 || INTERRUPTED.load(Ordering::SeqCst) {
                if !jobs.is_empty() {
                    println!("已取消后续 {} 个步骤。", jobs.len())
                }
                fs::remove_file(&queue)?;
                break;
            }
            let job = jobs.remove(0);
            write(&queue, &serde_json::to_vec(&q)?)?;
            job
        };
        if first {
            first = false;
            let path = dir.join("output");
            let file = File::options()
                .create(true)
                .append(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .mode(0o600)
                .open(&path)?;
            check(
                file.metadata()?.is_file() && file.metadata()?.nlink() == 1,
                "Invalid output",
            )?;
            let escaped = path
                .to_str()
                .ok_or("Invalid path")?
                .replace('\'', "'\\''")
                .replace('#', "##");
            // On tmux 3.2 the previous pipe survives remain-on-exit. -o would
            // toggle it off on the second batch. Reuse only our own recorder.
            let recording = output(
                "tmux",
                &[
                    "display-message",
                    "-p",
                    "-t",
                    &pane,
                    "#{pane_pipe}:#{@kuromimi_journal}",
                ],
            )?;
            let key = dir.file_name().unwrap().to_str().ok_or("Invalid journal")?;
            if recording.starts_with("1:") {
                check(
                    recording == format!("1:{key}"),
                    "该终端已配置其他输出管道。",
                )?;
            } else {
                output(
                    "tmux",
                    &["set-option", "-p", "-t", &pane, "@kuromimi_journal", key],
                )?;
                output(
                    "tmux",
                    &[
                        "pipe-pane",
                        "-t",
                        &pane,
                        &format!("exec cat >> '{escaped}'"),
                    ],
                )?;
            }
            check(
                output(
                    "tmux",
                    &["display-message", "-p", "-t", &pane, "#{pane_pipe}"],
                )? == "1",
                "终端记录启动失败。",
            )?;
        }
        if let Some(path) = job["result"].as_str() {
            result = Some(PathBuf::from(path))
        }
        code = run(&job, &dir).unwrap_or_else(|err| {
            eprintln!("步骤启动失败：{err}");
            1
        });
        if let Some(path) = result.take() {
            let _ = write(&path.join("exit"), code.to_string().as_bytes());
        }
    }
    Ok(code)
}
