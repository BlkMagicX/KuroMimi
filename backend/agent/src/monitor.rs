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
        let command = fields
            .next()
            .and_then(|p| p.rsplit('/').next())
            .unwrap_or("—");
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
        if let Ok(rows) = output("ps", &["-p", &pids, "-o", "pid=,user=,pcpu=,pmem=,etime="]) {
            for line in rows.lines() {
                let row = line.split_whitespace().collect::<Vec<_>>();
                if row.len() != 5 {
                    continue;
                }
                if let Some(job) = row[0]
                    .parse::<u32>()
                    .ok()
                    .and_then(|pid| jobs.get_mut(&pid))
                {
                    for (key, v) in ["user", "cpu", "mem", "time"].iter().zip(&row[1..]) {
                        job[*key] = json!(v)
                    }
                }
            }
        }
    }
    info["processes"] = json!(jobs.into_values().collect::<Vec<_>>());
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
    fn panes(&self) -> R<BTreeMap<String, Vec<Vec<String>>>> {
        let fields="session_name session_path pane_id window_active pane_active pane_dead pane_current_path pane_start_path @kuromimi_task @kuromimi_title pane_current_command pane_width pane_height cursor_x cursor_y".split_whitespace().map(|s|format!("#{{{s}}}")).collect::<Vec<_>>().join("\t");
        let mut groups = BTreeMap::<String, Vec<Vec<String>>>::new();
        let mut invalid = HashSet::new();
        let raw = output("tmux", &["list-panes", "-a", "-F", &fields])?;
        for line in raw.lines() {
            let r = line.split('\t').map(str::to_owned).collect::<Vec<_>>();
            let n = &r[0];
            if !self.active.contains(n) || !lifecycle::valid_exp(n) || n.contains('.') {
                continue;
            }
            if r.len() != 15
                || !r[2]
                    .strip_prefix('%')
                    .is_some_and(|v| v.parse::<u64>().is_ok())
            {
                invalid.insert(n.clone());
                continue;
            }
            let path = if r[5] == "1" {
                if r[7].is_empty() && r[8] == "1" {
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
                if session != self.root && session != self.root.join("experiments").join(n) {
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
                invalid.insert(n.clone());
                continue;
            }
            groups.entry(n.clone()).or_default().push(r);
        }
        groups.retain(|k, _| !invalid.contains(k));
        Ok(groups)
    }
    fn frames(&self) -> R<BTreeMap<String, Vec<String>>> {
        Ok(self
            .panes()?
            .into_iter()
            .filter_map(|(n, panes)| {
                panes
                    .into_iter()
                    .filter(|p| p[3] == "1" && p[9] != "nvitop" && p[10] != "nvitop")
                    .max_by_key(|p| p[4] == "1")
                    .map(|p| (n, p))
            })
            .collect())
    }
    pub fn busy(&self) -> R<Vec<String>> {
        if self.role == "pending" || self.active.is_empty() {
            return Ok(vec![]);
        }
        Ok(self
            .frames()
            .unwrap_or_default()
            .into_iter()
            .filter(|(_, p)| busy(p))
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
        let frames = self.frames()?;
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
        let pane = frames.get(target);
        let status = json!({"connected":true,"experiments":self.active,"experiment":target,"sessions":frames.keys().collect::<Vec<_>>(),"selected":if pane.is_some(){target}else{""},"frames":[],"running":pane.is_some_and(|p|busy(p))});
        info.as_object_mut()
            .unwrap()
            .extend(status.as_object().unwrap().clone());
        if let Some(p) = pane.filter(|_| matches!(op, "monitor_frame" | "terminal_output")) {
            let text = output(
                "tmux",
                &["capture-pane", "-p", "-e", "-S", "-120", "-t", &p[2]],
            )?;
            check(
                self.frames()?.get(target).is_some_and(|row| row[2] == p[2]),
                "监控会话已变化。",
            )?;
            let text = sgr(&text);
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
        && !matches!(
            p[10].trim_start_matches('-'),
            "" | "bash" | "sh" | "zsh" | "fish" | "dash" | "tmux" | "login" | "nvitop"
        )
}
impl Workspace {
    pub fn task(&self, op: &str, name: &str, cmd: &str) -> R<V> {
        check(
            self.active.iter().any(|n| n == name) && !name.contains('.'),
            "请选择当前实验。",
        )?;
        let groups = self.panes()?;
        let rows = groups.get(name);
        let managed = rows
            .into_iter()
            .flatten()
            .filter(|row| row[8] == "1")
            .collect::<Vec<_>>();
        if op == "stop_experiment" {
            check(
                managed.len() == 1 && managed[0][5] == "0",
                "无活动的托管任务。",
            )?;
            output("tmux", &["send-keys", "-t", &managed[0][2], "C-c"])?;
            return Ok(json!({"session":name,"interrupt_requested":true}));
        }
        if rows.is_some() {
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
        let target = format!("={name}:");
        let mut args = if rows.is_none() {
            vec!["new-session", "-s", name]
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
        if let Some(old) = managed.first() {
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
        Ok(json!({"session":name,"pane":pane,"state":if rows.is_none(){"started"}else{"resumed"}}))
    }
}
