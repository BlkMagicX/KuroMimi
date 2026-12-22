use super::*;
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
fn gpu(info: &mut V) {
    let mut indices = HashMap::new();
    let mut devices = vec![];
    let mut jobs = BTreeMap::new();
    let number = |s: &str| json!(s.parse::<f64>().ok().filter(|x| x.is_finite() && *x >= 0.));
    if let Ok(rows)=output("nvidia-smi",&["--query-gpu=index,uuid,name,temperature.gpu,power.draw,power.limit,fan.speed,pstate,memory.used,memory.total,utilization.gpu","--format=csv,noheader,nounits"]){
 for line in rows.lines(){let row=line.split(',').map(str::trim).collect::<Vec<_>>();if row.len()!=11{continue}
 if let Ok(index)=row[0].parse::<u32>(){indices.insert(row[1].to_owned(),index);
 devices.push(json!({"index":index,"name":row[2],"temperature":number(row[3]),"power":number(row[4]),"limit":number(row[5]),"fan":number(row[6]),"state":row[7].strip_prefix('P').and_then(|n|n.parse::<u8>().ok()).map(|_|row[7]),"usedMiB":number(row[8]),"totalMiB":number(row[9]),"utilization":number(row[10])}));}}
 info["devices"]=json!(devices)
 }else{info["devices"]=V::Null}
    let Ok(rows) = output(
        "nvidia-smi",
        &[
            "--query-compute-apps=gpu_uuid,pid,process_name",
            "--format=csv,noheader,nounits",
        ],
    ) else {
        info["processes"] = V::Null;
        return;
    };
    for line in rows.lines() {
        let mut fields = line.splitn(3, ',').map(str::trim);
        let uuid = fields.next().unwrap_or_default();
        let Some(pid) = fields.next().and_then(|p| p.parse::<u32>().ok()) else {
            continue;
        };
        let command = fields.next().and_then(process_name).unwrap_or("—");
        let item=jobs.entry(pid).or_insert_with(||json!({"pid":pid,"user":"—","cpu":"—","mem":"—","time":"—","command":command,"devices":[]}));
        if let Some(id) = indices.get(uuid) {
            let cards = item["devices"].as_array_mut().unwrap();
            if !cards.contains(&json!(id)) {
                cards.push(json!(id))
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
fn sgr(text: &str) -> String {
    let mut chars = text.chars().peekable();
    let mut out = String::new();
    while let Some(c) = chars.next() {
        if c == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            let args = chars
                .by_ref()
                .take(98)
                .take_while(|c| c.is_ascii_digit() || ";:".contains(*c))
                .collect::<String>();
            if args.len() <= 96 {
                out.push_str(&format!("\x1b[{args}m"))
            }
        } else if c == '\n' || !c.is_control() {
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
        let fields="session_name session_path pane_id window_active pane_active pane_dead pane_current_path pane_start_path @kuromimi_task @kuromimi_title pane_current_command pane_width pane_height cursor_x cursor_y".split_whitespace().map(|s|format!("#{{{s}}}")).collect::<Vec<_>>().join("\t");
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
            if r.len() != 15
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
            gpu(&mut info)
        }
        if op == "gpu_status" || a["component"] == "gpu" {
            return Ok(info);
        }
        let groups = self.panes()?;
        let frames = groups
            .iter()
            .filter_map(|(name, rows)| {
                rows.iter()
                    .filter(|p| p[9] != "nvitop" && p[10] != "nvitop")
                    .max_by_key(|p| (busy(p), p[8] == "1", p[3] == "1", p[4] == "1"))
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
        let rows = groups
            .get(target)
            .into_iter()
            .flatten()
            .filter(|p| p[9] != "nvitop" && p[10] != "nvitop")
            .collect::<Vec<_>>();
        let selected = get(a, "pane");
        let pane = if selected.is_empty() {
            frames.get(target).copied()
        } else {
            rows.iter().copied().find(|p| p[2] == selected)
        };
        info["tasks"] = json!(rows
            .iter()
            .map(|p| json!({"id":p[2],"command":p[10],"running":busy(p),"finished":p[5]=="1"}))
            .collect::<Vec<_>>());
        info["pane"] = json!(pane.map(|p| &p[2]));
        let status = json!({"connected":true,"experiments":self.active,"experiment":target,"sessions":frames.keys().collect::<Vec<_>>(),"selected":if pane.is_some(){target}else{""},"frames":[],"running":pane.is_some_and(|p|busy(p))});
        info.as_object_mut()
            .unwrap()
            .extend(status.as_object().unwrap().clone());
        if let Some(p) = pane.filter(|_| matches!(op, "monitor_frame" | "terminal_output")) {
            let capture = |id: &str| {
                output(
                    "tmux",
                    &["capture-pane", "-p", "-e", "-S", "-120", "-t", id],
                )
                .map(|text| sgr(&text))
            };
            let mut p = p;
            let mut text = capture(&p[2])?;
            if selected.is_empty() && !visible_text(&text) {
                // Only inspect the filtered panes of this experiment. Never change tmux focus.
                for other in rows.iter().copied() {
                    if other[2] == p[2] {
                        continue;
                    }
                    if let Ok(candidate) = capture(&other[2]) {
                        if visible_text(&candidate) {
                            p = other;
                            text = candidate;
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
            let nums = p[11..]
                .iter()
                .map(|v| v.parse::<u32>())
                .collect::<Result<Vec<_>, _>>()?;
            info["frames"] = json!([{"cols":nums[0],"rows":nums[1],"cursor":[nums[2],nums[3]],"gpu":false,"text":text.chars().skip(text.chars().count().saturating_sub(400000)).collect::<String>()}]);
        }
        Ok(info)
    }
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
        let groups = self.panes()?;
        let rows = groups.get(name);
        let managed = rows
            .into_iter()
            .flatten()
            .filter(|row| row[8] == "1")
            .collect::<Vec<_>>();
        let existing = managed.first().map(|p| p[0].as_str());
        let managed = managed
            .into_iter()
            .filter(|p| selected.is_empty() || p[2] == selected)
            .collect::<Vec<_>>();
        check(
            selected.is_empty() || managed.len() == 1,
            "任务窗格已变化，请刷新。",
        )?;
        if op == "stop_experiment" {
            check(
                managed.len() == 1 && managed[0][5] == "0",
                "无活动的托管任务。",
            )?;
            output("tmux", &["send-keys", "-t", &managed[0][2], "C-c"])?;
            return Ok(json!({"session":name,"interrupt_requested":true}));
        }
        let additional = op == "start_experiment" && a["additional"] == true;
        check(!additional || selected.is_empty(), "新任务不能指定旧窗格。")?;
        if !managed.is_empty() && !additional {
            check(
                op == "resume_experiment" && managed.len() == 1,
                "已有同名会话。",
            )?;
            if managed[0][5] == "0" {
                return Ok(json!({"session":name,"state":"running"}));
            }
        }
        let gate = r#"for i in {1..100}; do
  if [[ "$(tmux show-options -pqv -t "$TMUX_PANE" @kuromimi_task)" == 1 ]]; then exec bash -lc "$1"; fi
  sleep 0.1
done
exit 1"#;
        let alias = self.session_name(name);
        let session = managed
            .first()
            .map(|p| p[0].as_str())
            .or(existing)
            .unwrap_or(alias.as_str());
        let target = format!("={session}:");
        let mut args = if existing.is_none() {
            vec!["new-session", "-s", session]
        } else {
            vec!["new-window", "-t", &target]
        };
        args.extend([
            "-d",
            "-P",
            "-F",
            "#{pane_id}",
            "-c",
            self.root.to_str().ok_or("Invalid workspace")?,
            "bash",
            "-c",
            gate,
            "kuromimi",
            cmd,
        ]);
        let pane = output("tmux", &args)?;
        for (k, v) in [("remain-on-exit", "on"), ("@kuromimi_task", "1")] {
            output("tmux", &["set-option", "-p", "-t", &pane, k, v])?;
        }
        if let Some(old) = managed.first().filter(|_| !additional) {
            output("tmux", &["select-window", "-t", &pane])?;
            if output(
                "tmux",
                &[
                    "display-message",
                    "-p",
                    "-t",
                    &old[2],
                    "#{pane_dead}:#{@kuromimi_task}",
                ],
            )? == "1:1"
            {
                output("tmux", &["kill-pane", "-t", &old[2]])?;
            }
        }
        Ok(
            json!({"session":name,"pane":pane,"state":if managed.is_empty() || additional {"started"}else{"resumed"}}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn empty_terminal_ignores_color_and_whitespace() {
        assert!(!visible_text("\x1b[0m  \n\x1b[38;5;2m"));
        assert!(visible_text("\x1b[38;5;2m训练\x1b[0m"));
    }
    #[test]
    fn gpu_names_ignore_driver_placeholders() {
        for value in ["[Not Found]", "[N/A]", "", "unknown"] {
            assert_eq!(process_name(value), None);
        }
        assert_eq!(process_name("/opt/venv/bin/python3"), Some("python3"));
    }
}
