use super::*;
pub(crate) mod terminal;
use std::collections::BTreeMap;
fn output(program: &str, args: &[&str]) -> R<String> {
    // In the C locale tmux otherwise replaces tabs and non-ASCII output with underscores.
    let utf8 = (program == "tmux").then_some("-u");
    let mut cmd = Command::new("timeout");
    cmd.args(["5", program])
        .args(utf8)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null());
    let output = match cmd.output() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Command::new(program)
            .args(utf8)
            .args(args)
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .output()?,
        v => v?,
    };
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        if program == "tmux"
            && args[0] == "list-panes"
            && [
                "no server running",
                "no sessions",
                "No such file",
                "failed to run command",
            ]
            .iter()
            .any(|msg| err.contains(msg))
        {
            return Ok(String::new());
        }
        return Err(format!("{program} command failed").into());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end_matches('\n')
        .into())
}
fn process_name(raw: &str) -> Option<&str> {
    let name = raw.trim();
    (!name.is_empty()
        && !matches!(
            name.to_ascii_lowercase().as_str(),
            "[not found]" | "[unknown]" | "[n/a]" | "n/a" | "unknown" | "-"
        ))
    .then(|| name.rsplit('/').next().unwrap_or_default())
    .filter(|s| !s.is_empty())
}
fn basename(s: &str) -> &str {
    s.rsplit('/').next().unwrap_or(s)
}

// Identify the entry point before looking at arguments (a data file may also end in .py).
fn entry_point<'a>(args: &[&'a str]) -> Option<&'a str> {
    let exe = basename(args.first()?);
    let python = exe.starts_with("python") || exe.starts_with("pypy");
    if !python
        && !matches!(
            exe,
            "bash"
                | "sh"
                | "zsh"
                | "node"
                | "nodejs"
                | "Rscript"
                | "julia"
                | "ruby"
                | "perl"
                | "torchrun"
        )
    {
        return Some(exe);
    }
    let mut rest = args[1..].iter().copied();
    while let Some(arg) = rest.next() {
        match arg {
            "-m" if python => return rest.next(),
            "-c" | "-e" | "-p" | "-" => return Some(exe),
            "--" => return rest.next().map(basename),
            "-X" | "-W" | "--check-hash-based-pycs" if python => {
                rest.next();
            }
            a if a.starts_with('-') => continue,
            a if exe == "torchrun" && !a.ends_with(".py") => continue,
            a => return Some(basename(a)),
        }
    }
    Some(exe)
}

fn quote_arg(s: &str) -> String {
    if !s.is_empty()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_@%+=:,./-".contains(&c))
    {
        s.to_owned()
    } else {
        format!("'{}'", s.replace('\'', "'\\''"))
    }
}

fn command_line(raw: &[u8]) -> Option<(String, String)> {
    let raw = raw.strip_suffix(&[0])?;
    let args = std::str::from_utf8(raw)
        .ok()?
        .split('\0')
        .collect::<Vec<_>>();
    if args.first()?.is_empty() {
        return None;
    }
    let script = entry_point(&args)?.to_owned();
    let mut hide_next = false;
    let mut words = Vec::with_capacity(args.len());
    for arg in args {
        let key = arg.split('=').next()?;
        let flag = key
            .trim_start_matches('-')
            .to_ascii_lowercase()
            .replace('_', "-");
        let private = matches!(
            flag.as_str(),
            "password"
                | "passwd"
                | "secret"
                | "token"
                | "api-key"
                | "apikey"
                | "authorization"
                | "access-key"
                | "private-key"
        ) || flag.ends_with("-token")
            || flag.ends_with("-password")
            || flag.ends_with("-secret")
            || flag.ends_with("-api-key");
        if hide_next {
            words.push("***".to_owned());
            hide_next = false;
        } else if private && arg.contains('=') {
            words.push(format!("{key}=***"));
        } else if arg.contains("://")
            && (arg.contains('@')
                || arg.split(['?', '&']).skip(1).any(|pair| {
                    let k = pair
                        .split('=')
                        .next()
                        .unwrap_or_default()
                        .to_ascii_lowercase();
                    k.contains("token")
                        || k.contains("secret")
                        || k.contains("password")
                        || k.contains("signature")
                        || k.contains("key")
                }))
        {
            words.push("***".to_owned());
        } else {
            hide_next = private && arg.starts_with('-');
            words.push(quote_arg(arg));
        }
    }
    Some((script, words.join(" ")))
}

// Only follow Python's own multiprocessing bootstrap. A shared executable or
// matching script name alone is not evidence that two jobs belong together.
fn spawn_worker(raw: &[u8]) -> bool {
    let Ok(cmd) = std::str::from_utf8(raw) else {
        return false;
    };
    let args: Vec<_> = cmd.trim_end_matches('\0').split('\0').collect();
    let exe = basename(args[0]);
    (exe.starts_with("python") || exe.starts_with("pypy"))
        && args.windows(2).any(|a| {
            a[0] == "-c"
                && ((a[1].starts_with("from multiprocessing.spawn import spawn_main;")
                    && args.contains(&"--multiprocessing-fork"))
                    || a[1].starts_with("from multiprocessing.forkserver import main;"))
        })
}

fn process_identity(stat: &str) -> Option<(u32, u64)> {
    // comm can contain spaces and parentheses. Fields 4 and 22 are ppid and starttime.
    let mut fields = stat.rsplit_once(')')?.1.split_whitespace();
    Some((fields.nth(1)?.parse().ok()?, fields.nth(17)?.parse().ok()?))
}

fn process_args(root: &Path, pid: u32) -> Option<V> {
    use std::io::Read;
    let mut current = pid;
    let mut job = json!({});
    let mut child_start = u64::MAX;
    for _ in 0..8 {
        let dir = root.join(current.to_string());
        let identity = || process_identity(&fs::read_to_string(dir.join("stat")).ok()?);
        let Some((parent, start)) = identity() else {
            break;
        };
        if start > child_start {
            break;
        }
        // Check the opened file for each ancestor and recheck PID identity after reading.
        let Ok(mut file) = File::open(dir.join("cmdline")) else {
            break;
        };
        if file.metadata().ok().map(|m| m.uid()) != Some(unsafe { libc::geteuid() }) {
            break;
        }
        let mut raw = Vec::new();
        if file.read_to_end(&mut raw).is_err() || identity() != Some((parent, start)) {
            break;
        }
        let Some((script, command)) = command_line(&raw) else {
            break;
        };
        let worker = spawn_worker(&raw);
        if current == pid {
            job = json!({"script":script,"command":command,"started":start});
        } else if !worker {
            let exe = basename(std::str::from_utf8(&raw).ok()?.split('\0').next()?);
            if (exe.starts_with("python") || exe.starts_with("pypy") || exe == "torchrun")
                && script != exe
                && !script.is_empty()
            {
                job["task"] =
                    json!({"pid":current,"started":start,"script":script,"command":command});
            }
        }
        if !worker || parent <= 1 || parent == current {
            break;
        }
        child_start = start;
        current = parent;
    }
    job.get("command")?;
    Some(job)
}

// Query the Python library once per sample. No TUI, tmux client, daemon or
// workspace-selected interpreter participates in the hardware monitor.
fn nvitop() -> Option<(Vec<V>, String, V)> {
    const SAMPLE: &str = r#"
import json, math
from nvitop import Device, host
def number(v, scale=1):
    return v/scale if isinstance(v, (int, float)) and math.isfinite(v) and v>=0 else None
# A new process samples each frame, so the first non-blocking CPU reading
# would always be zero. Sample over a short interval without a resident agent.
cpu = None
try:
    utilization = host.cpu_percent(interval=0.12)
    memory = host.virtual_memory()
    cpu = dict(threads=host.cpu_count(), utilization=number(utilization),
               usedMiB=number(memory.total-memory.available,1048576),
               totalMiB=number(memory.total,1048576))
except (AttributeError, OSError, ValueError):
    pass
devices, processes = [], []
for device in Device.all():
    s = device.as_snapshot()
    devices.append(dict(index=s.index, uuid=s.uuid, name=s.name,
        temperature=number(s.temperature), power=number(s.power_usage,1000),
        limit=number(s.power_limit,1000), fan=number(s.fan_speed), state=s.performance_state,
        usedMiB=number(s.memory_used,1048576), totalMiB=number(s.memory_total,1048576),
        utilization=number(s.gpu_utilization)))
    for pid, proc in device.processes().items():
        try:
            used = number(proc.gpu_memory(), 1048576)
            sm = number(proc.gpu_sm_utilization())
        except (AttributeError, OSError, ValueError):
            used = sm = None
        processes.append(f'{s.uuid},{int(pid)},{used},{sm},')
print(json.dumps([devices, '\n'.join(processes), cpu], allow_nan=False))
"#;
    let path = std::env::home_dir()?.join(".config/kuromimi/nvitop-python");
    let configured = fs::read_to_string(path).ok();
    let interpreter = configured
        .as_deref()
        .map(str::trim)
        .filter(|p| Path::new(p).is_absolute() && Path::new(p).is_file())
        .unwrap_or("python3");
    let data = output(interpreter, &["-I", "-B", "-c", SAMPLE]).ok()?;
    let (devices, processes, cpu): (Vec<V>, String, V) = serde_json::from_str(&data).ok()?;
    if devices.is_empty()
        || devices
            .iter()
            .any(|d| !d["index"].is_u64() || !d["uuid"].is_string() || !d["name"].is_string())
    {
        return None;
    }
    Some((devices, processes, cpu))
}

fn gpu(info: &mut V, show_args: bool) {
    let mut indices = HashMap::new();
    let mut devices = vec![];
    let mut jobs = BTreeMap::new();
    let number = |s: &str| json!(s.parse::<f64>().ok().filter(|x| x.is_finite() && *x >= 0.));
    let mut sm_samples = HashMap::new();
    let rows = if let Some((cards, processes, cpu)) = nvitop() {
        info["cpu"] = cpu;
        for card in &cards {
            indices.insert(
                card["uuid"].as_str().unwrap().to_owned(),
                card["index"].as_u64().unwrap() as u32,
            );
        }
        info["devices"] = json!(cards);
        info["gpuSource"] = json!("nvitop");
        processes
    } else {
        info["gpuSource"] = json!("nvidia-smi");
        if let Ok(rows)=output("nvidia-smi",&["--query-gpu=index,uuid,name,temperature.gpu,power.draw,power.limit,fan.speed,pstate,memory.used,memory.total,utilization.gpu","--format=csv,noheader,nounits"]){
 for line in rows.lines(){let row=line.split(',').map(str::trim).collect::<Vec<_>>();if row.len()!=11{continue}
 if let Ok(index)=row[0].parse::<u32>(){indices.insert(row[1].to_owned(),index);
 devices.push(json!({"index":index,"name":row[2],"temperature":number(row[3]),"power":number(row[4]),"limit":number(row[5]),"fan":number(row[6]),"state":row[7].strip_prefix('P').and_then(|n|n.parse::<u8>().ok()).map(|_|row[7]),"usedMiB":number(row[8]),"totalMiB":number(row[9]),"utilization":number(row[10])}));}}
 info["devices"]=json!(devices)
 }else{info["devices"]=V::Null}
        let Ok(rows) = output(
            "nvidia-smi",
            &[
                "--query-compute-apps=gpu_uuid,pid,used_gpu_memory,process_name",
                "--format=csv,noheader,nounits",
            ],
        ) else {
            info["processes"] = V::Null;
            return;
        };
        if !rows.trim().is_empty() {
            // The first three pmon fields are the physical GPU, PID and task type.
            if let Ok(samples) = output("nvidia-smi", &["pmon", "-c", "1", "-s", "u"]) {
                for line in samples.lines() {
                    let mut f = line.split_whitespace();
                    if let (Some(index), Some(pid), Some(_), Some(sm)) =
                        (f.next(), f.next(), f.next(), f.next())
                    {
                        if let (Ok(index), Ok(pid)) = (index.parse::<u32>(), pid.parse::<u32>()) {
                            sm_samples.insert((index, pid), number(sm));
                        }
                    }
                }
            }
        }
        rows
    };
    for line in rows.lines() {
        let mut fields = line
            .splitn(if info["gpuSource"] == "nvitop" { 5 } else { 4 }, ',')
            .map(str::trim);
        let uuid = fields.next().unwrap_or_default();
        let Some(pid) = fields.next().and_then(|p| p.parse::<u32>().ok()) else {
            continue;
        };
        let used = number(fields.next().unwrap_or_default());
        let utilization = if info["gpuSource"] == "nvitop" {
            number(fields.next().unwrap_or_default())
        } else {
            indices
                .get(uuid)
                .and_then(|&id| sm_samples.remove(&(id, pid)))
                .unwrap_or(V::Null)
        };
        let command = fields.next().and_then(process_name).unwrap_or("—");
        let item=jobs.entry(pid).or_insert_with(||json!({"pid":pid,"user":"—","cpu":"—","mem":"—","time":"—","command":command,"devices":[],"gpuUsage":{}}));
        if let Some(id) = indices.get(uuid) {
            let cards = item["devices"].as_array_mut().unwrap();
            if !cards.contains(&json!(id)) {
                cards.push(json!(id));
                item["gpuUsage"][id.to_string()] = json!({
                    "usedMiB": used,
                    "utilization": utilization.as_f64().filter(|x| *x <= 100.0)
                });
            }
        }
    }
    if !jobs.is_empty() {
        let pids = jobs
            .keys()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        if let Ok(rows) = output(
            "ps",
            &["-p", &pids, "-o", "pid=,user=,pcpu=,pmem=,etime=,comm="],
        ) {
            for line in rows.lines() {
                let row = line.split_whitespace().collect::<Vec<_>>();
                if row.len() < 5 {
                    continue;
                }
                if let Some(job) = row[0]
                    .parse::<u32>()
                    .ok()
                    .and_then(|pid| jobs.get_mut(&pid))
                {
                    if job["command"] == "—" {
                        // comm has no arguments, even for processes owned by other users.
                        let comm = row[5..].join(" ");
                        job["command"] = json!(process_name(&comm).unwrap_or("进程名不可用"));
                    }
                    for (key, v) in ["user", "cpu", "mem", "time"].iter().zip(&row[1..]) {
                        job[*key] = json!(v)
                    }
                }
            }
        }
    }
    if show_args {
        for (&pid, job) in &mut jobs {
            if let Some(V::Object(fields)) = process_args(Path::new("/proc"), pid) {
                job.as_object_mut().unwrap().extend(fields);
            }
        }
    }
    info["processes"] = json!(jobs.into_values().collect::<Vec<_>>());
}
// A cleared tmux screen may still contain color resets.
fn visible_text(text: &str) -> bool {
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            chars.by_ref().take_while(|v| *v != 'm').for_each(drop);
        } else if !c.is_whitespace() && !c.is_control() {
            return true;
        }
    }
    false
}
fn log_layout(op: &str, alternate: &str, command: &str) -> bool {
    op == "monitor_frame"
        && alternate == "0"
        && !matches!(
            command.trim_start_matches('-'),
            "vi" | "vim"
                | "nvim"
                | "emacs"
                | "nano"
                | "less"
                | "more"
                | "man"
                | "watch"
                | "top"
                | "htop"
                | "btop"
                | "nvtop"
                | "tmux"
                | "screen"
                | "mc"
                | "fzf"
        )
}
fn sgr(text: &str) -> String {
    let mut chars = text.chars();
    let mut out = String::new();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.next() {
                Some('[') => {
                    let mut args = String::new();
                    for v in chars.by_ref() {
                        if ('@'..='~').contains(&v) {
                            if v == 'm'
                                && args.len() <= 96
                                && args.chars().all(|c| c.is_ascii_digit() || ";:".contains(c))
                            {
                                out.push_str(&format!("\x1b[{args}m"));
                            }
                            break;
                        }
                        if args.len() <= 96 {
                            args.push(v)
                        }
                    }
                }
                Some(']' | 'P' | '_' | '^') => {
                    let mut esc = false;
                    for v in chars.by_ref() {
                        if v == '\x07' || (esc && v == '\\') {
                            break;
                        }
                        esc = v == '\x1b';
                    }
                }
                _ => {}
            }
        } else if matches!(c, '\r' | '\n' | '\t') || !c.is_control() {
            out.push(c)
        }
    }
    out
}
impl Workspace {
    pub(super) fn session_name(&self, name: &str) -> String {
        use sha2::{Digest, Sha256};
        let scope = format!("{}\0{name}", self.root.display());
        format!("km-{:x}", Sha256::digest(scope.as_bytes()))
    }
    fn panes(&self) -> R<BTreeMap<String, Vec<Vec<String>>>> {
        let fields="session_name session_path pane_id window_active pane_active pane_dead pane_current_path pane_start_path @kuromimi_task @kuromimi_title pane_current_command pane_width pane_height cursor_x cursor_y @forceps_title window_index alternate_on".split_whitespace().map(|s|format!("#{{{s}}}")).collect::<Vec<_>>().join("\t");
        let mut groups = BTreeMap::<String, Vec<Vec<String>>>::new();
        let aliases: HashMap<_, _> = self
            .active
            .iter()
            .map(|n| (self.session_name(n), n))
            .collect();
        let raw = output("tmux", &["list-panes", "-a", "-F", &fields])?;
        for line in raw.lines() {
            let r = line.split('\t').map(str::to_owned).collect::<Vec<_>>();
            let n = aliases.get(&r[0]).copied().unwrap_or(&r[0]);
            if !self.active.contains(n) || !lifecycle::valid_exp(n) {
                continue;
            }
            // Older Forceps hooks run nvitop under bash. Exclude those panes before
            // ranking, empty-screen fallback, explicit selection and status reporting.
            if r.len() != 18
                || [9, 10, 15].iter().any(|&i| r[i] == "nvitop")
                || !r[2]
                    .strip_prefix('%')
                    .is_some_and(|v| v.parse::<u64>().is_ok())
            {
                continue;
            }
            let path = if r[5] == "1" {
                if r[7].is_empty() {
                    &r[1]
                } else {
                    &r[7]
                }
            } else {
                &r[6]
            };
            let scope = || -> Option<bool> {
                let session = fs::canonicalize(&r[1]).ok()?;
                let cwd = fs::canonicalize(path).ok()?;
                if session != self.root
                    && !session.starts_with(self.root.join("experiments").join(n))
                    && !cwd.starts_with(self.root.join("experiments").join(n))
                    && !cwd.starts_with(self.root.join("outputs").join(n))
                {
                    return None;
                }
                let mut parts = cwd.strip_prefix(&self.root).ok()?.iter();
                Some(
                    !matches!(
                        parts.next().and_then(|s| s.to_str()),
                        Some("experiments" | "outputs")
                    ) || parts.next().is_none_or(|p| p == n.as_str()),
                )
            };
            if scope() != Some(true) {
                continue;
            }
            groups.entry(n.clone()).or_default().push(r);
        }
        Ok(groups)
    }
    pub fn running_in(&self, experiment: &str) -> bool {
        self.panes()
            .ok()
            .and_then(|mut groups| groups.remove(experiment))
            .is_some_and(|rows| rows.iter().any(|p| busy(p)))
    }
    pub fn busy(&self) -> R<Vec<String>> {
        if self.role == "pending" || self.active.is_empty() {
            return Ok(vec![]);
        }
        Ok(self
            .panes()
            .unwrap_or_default()
            .into_iter()
            .filter(|(_, rows)| rows.iter().any(|p| busy(p)))
            .map(|v| v.0)
            .collect())
    }
    pub fn monitor(&self, op: &str, a: &V) -> R<V> {
        let mut info = json!({"id":self.id});
        if op == "experiment_status" {
            let target = get(a, "experiment");
            check(
                target.is_empty() || self.active.iter().any(|n| n == target),
                "未知实验。",
            )?;
            let mut sessions = json!({});
            for (n, rows) in self.panes()? {
                if target.is_empty() || target == n {
                    sessions[n]=json!(rows.iter().map(|p|json!({"id":p[2],"command":p[10],"finished":p[5]=="1","managed":p[8]=="1"})).collect::<Vec<_>>())
                }
            }
            return Ok(json!({"sessions":sessions}));
        }
        if matches!(op, "gpu_status" | "dashboard" | "monitor_frame")
            && a["component"] != "terminal"
        {
            gpu(&mut info, self.role == "full")
        }
        if op == "gpu_status" || a["component"] == "gpu" {
            return Ok(info);
        }
        let groups = self.panes()?;
        let frames = groups
            .iter()
            .filter_map(|(name, rows)| {
                rows.iter()
                    .max_by_key(|p| (p[8] == "1", busy(p), p[3] == "1", p[4] == "1"))
                    .map(|p| (name.clone(), p))
            })
            .collect::<BTreeMap<_, _>>();
        let session = get(a, "session");
        let exp = get(a, "experiment");
        check(
            session.is_empty()
                || frames.contains_key(session) && (exp.is_empty() || exp == session),
            "未知监控会话。",
        )?;
        let target = if !exp.is_empty() {
            exp
        } else if !session.is_empty() {
            session
        } else {
            frames
                .keys()
                .next()
                .or_else(|| self.active.first())
                .map_or("", String::as_str)
        };
        let rows = groups.get(target).into_iter().flatten().collect::<Vec<_>>();
        let selected = get(a, "pane");
        let pane = if selected.is_empty() {
            frames.get(target).copied()
        } else {
            rows.iter().copied().find(|p| p[2] == selected)
        };
        info["tasks"] = json!(rows
            .iter()
            .map(|p| json!({"id":p[2],"window":p[16],"command":p[10],"running":busy(p),"finished":p[5]=="1"}))
            .collect::<Vec<_>>());
        info["pane"] = json!(pane.map(|p| &p[2]));
        let status = json!({"connected":true,"experiments":self.active,"experiment":target,"sessions":frames.keys().collect::<Vec<_>>(),"selected":if pane.is_some(){target}else{""},"frames":[],"running":pane.is_some_and(|p|busy(p))});
        info.as_object_mut()
            .unwrap()
            .extend(status.as_object().unwrap().clone());
        if op == "monitor_frame"
            && (selected.is_empty() || pane.is_some())
            && pane.is_none_or(|p| p[8] == "1")
        {
            if let Ok(Some(journal)) = self.journal(target, a) {
                // Keep full snapshots for the first request, interactive programs and
                // older clients. A journal reader only needs the next byte range.
                let incremental = journal["id"] == a["journal"]
                    && journal["total"] != 0
                    && pane.is_none_or(|p| !busy(p) || log_layout(op, &p[17], &p[10]));
                info["journal"] = journal;
                if incremental {
                    return Ok(info);
                }
            }
        }
        if let Some(p) = pane.filter(|_| matches!(op, "monitor_frame" | "terminal_output")) {
            let capture = |row: &[String]| -> R<(String, bool)> {
                let id = row[2].as_str();
                // Join only tmux soft wraps. Never resize a shared session or send keys.
                if log_layout(op, &row[17], &row[10]) {
                    if let Ok(text) = output(
                        "tmux",
                        &["capture-pane", "-p", "-e", "-J", "-S", "-120", "-t", id],
                    ) {
                        return Ok((sgr(&text), true));
                    }
                }
                output(
                    "tmux",
                    &["capture-pane", "-p", "-e", "-S", "-120", "-t", id],
                )
                .map(|text| (sgr(&text), false))
            };
            let mut p = p;
            let (mut text, mut reflow) = capture(p)?;
            if selected.is_empty() && p[8] != "1" && !visible_text(&text) {
                // Only inspect the filtered panes of this experiment. Never change tmux focus.
                for other in rows.iter().copied() {
                    if other[2] == p[2] {
                        continue;
                    }
                    if let Ok((candidate, joined)) = capture(other) {
                        if visible_text(&candidate) {
                            p = other;
                            text = candidate;
                            reflow = joined;
                            info["pane"] = json!(p[2]);
                            info["running"] = json!(busy(p));
                            break;
                        }
                    }
                }
            }
            check(
                self.panes()?
                    .get(target)
                    .is_some_and(|rows| rows.iter().any(|row| row[2] == p[2] && row[0] == p[0])),
                "监控会话已变化。",
            )?;
            let text = text
                .lines()
                .skip(text.lines().count().saturating_sub(600))
                .collect::<Vec<_>>()
                .join("\n");
            let nums = p[11..15]
                .iter()
                .map(|v| v.parse::<u32>())
                .collect::<Result<Vec<_>, _>>()?;
            info["frames"] = json!([{"cols":nums[0],"rows":nums[1],"reflow":reflow,"cursor":(!reflow).then_some([nums[2],nums[3]]),"gpu":false,"text":text.chars().skip(text.chars().count().saturating_sub(400000)).collect::<String>()}]);
        }
        Ok(info)
    }
}
pub(super) fn step_label<'a>(a: &'a V, op: &'a str) -> &'a str {
    a["step"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(match op {
            "run_command" => "Run command",
            "plot_figure" => "Plot figure",
            "validate_figure" => "Validate figure",
            "resume_experiment" => "Resume experiment",
            "start_experiment" => "Run experiment",
            _ => op,
        })
}
fn busy(p: &[String]) -> bool {
    p[5] == "0"
        && (p[8] == "1"
            || !matches!(
                p[10].trim_start_matches('-'),
                "" | "bash" | "sh" | "zsh" | "fish" | "dash" | "tmux" | "login" | "nvitop"
            ))
}
impl Workspace {
    pub fn task(&self, op: &str, a: &V, cmd: &str) -> R<V> {
        let name = field(a, "experiment")?;
        let selected = get(a, "pane");
        check(
            self.active.iter().any(|n| n == name) && lifecycle::valid_exp(name),
            "请选择当前实验。",
        )?;
        check(
            get(a, "boundExperiment").is_empty() || get(a, "boundExperiment") == name,
            "请使用对话绑定的实验。",
        )?;
        if op == "stop_experiment" {
            let groups = self.panes()?;
            let managed = groups
                .get(name)
                .into_iter()
                .flatten()
                .filter(|p| p[8] == "1" && (selected.is_empty() || p[2] == selected))
                .collect::<Vec<_>>();
            check(
                managed.len() == 1 && managed[0][5] == "0",
                "无活动的托管任务。",
            )?;
            output("tmux", &["send-keys", "-t", &managed[0][2], "C-c"])?;
            return Ok(json!({"session":name,"interrupt_requested":true}));
        }
        check(a["additional"] != true, "每个实验复用一个独立终端。")?;
        self.submit(
            name,
            selected,
            cmd,
            step_label(a, op),
            a["enqueue"] == true,
            None,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn journal_keeps_progress_and_colors_only() {
        assert_eq!(
            sgr("\x1b]0;title\x07ab\x1b[2K\r\x1b[32m完成\x1b[0m\r\n"),
            "ab\r\x1b[32m完成\x1b[0m\r\n"
        );
    }
    #[test]
    fn join_soft_wraps_only_for_log_snapshots() {
        assert!(log_layout("monitor_frame", "0", "python3"));
        assert!(!log_layout("terminal_output", "0", "python3"));
        assert!(!log_layout("monitor_frame", "1", "python3"));
        assert!(!log_layout("monitor_frame", "", "bash"));
        assert!(!log_layout("monitor_frame", "0", "htop"));
    }
    #[test]
    fn empty_terminal_ignores_color_and_whitespace() {
        assert!(!visible_text("\x1b[0m  \n\x1b[38;5;2m"));
        assert!(visible_text("\x1b[38;5;2m训练\x1b[0m"));
    }
    #[test]
    fn script_and_launch_arguments_override_thread_names() {
        let (script, cmd) = command_line(
            b"/env/bin/python3\0-u\0-X\0dev\0work dir/train.py\0--seed\x0042\0\0O'Neil\0",
        )
        .unwrap();
        assert_eq!(script, "train.py");
        assert_eq!(
            cmd,
            r"/env/bin/python3 -u -X dev 'work dir/train.py' --seed 42 '' 'O'\''Neil'"
        );
        assert_eq!(command_line(b"python\0-m\0pkg.run\0").unwrap().0, "pkg.run");
        assert_eq!(command_line(b"bash\0./run.sh\0").unwrap().0, "run.sh");
        assert_eq!(
            command_line(b"torchrun\0--nproc_per_node\x002\0src/fit.py\0")
                .unwrap()
                .0,
            "fit.py"
        );
        assert!(command_line(b"").is_none());
        assert!(command_line(b"python\0partial").is_none());
    }
    #[test]
    fn multiprocessing_uses_verified_ancestor_only() {
        let temp = tempfile::tempdir().unwrap();
        let write = |pid: u32, parent: u32, start: u64, cmd: &[u8]| {
            let dir = temp.path().join(pid.to_string());
            fs::create_dir_all(&dir).unwrap();
            fs::write(
                dir.join("stat"),
                format!("{pid} (a ) name) S {parent} {}{start} 0", "0 ".repeat(17)),
            )
            .unwrap();
            fs::write(dir.join("cmdline"), cmd).unwrap();
        };
        let worker=b"/env/python\0-c\0from multiprocessing.spawn import spawn_main; spawn_main(pipe_handle=6)\0--multiprocessing-fork\0";
        write(21, 20, 30, worker);
        assert!(process_args(temp.path(), 21).unwrap()["task"].is_null());
        write(20, 19, 29, worker);
        write(19, 1, 10, b"python3\0-u\0src/train.py\0--token\0private\0");
        let job = process_args(temp.path(), 21).unwrap();
        assert_eq!(job["task"]["pid"], 19);
        assert_eq!(job["task"]["script"], "train.py");
        assert_eq!(
            job["task"]["command"],
            "python3 -u src/train.py --token ***"
        );
        assert!(job["command"].as_str().unwrap().contains("spawn_main"));
        write(19, 1, 31, b"python\0other.py\0");
        assert!(process_args(temp.path(), 21).unwrap()["task"].is_null());
        write(21, 20, 30, b"python\0-c\0print(1)\0");
        assert!(process_args(temp.path(), 21).unwrap()["task"].is_null());
    }
    #[test]
    fn credentials_are_masked_before_transfer() {
        let (_, cmd) =
            command_line(b"python\0run.py\0--api_key=test\0--hf-token\0test\0--seed\x003\0")
                .unwrap();
        assert_eq!(cmd, "python run.py --api_key=*** --hf-token *** --seed 3");
    }
    #[test]
    fn gpu_names_ignore_driver_placeholders() {
        for value in ["[Not Found]", "[N/A]", "", "unknown"] {
            assert_eq!(process_name(value), None);
        }
        assert_eq!(process_name("/opt/venv/bin/python3"), Some("python3"));
    }
}
