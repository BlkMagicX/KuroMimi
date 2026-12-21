use crate::{generate::draft, host::*, remote::Connection, sync::save};
use serde_json::{json, Value};
use std::{collections::HashSet, time::Instant};
pub struct Plan {
    at: Instant,
    scope: Value,
    profile: Value,
    view: Value,
}
fn public(v: &Value) -> Value {
    let mut out = v.clone();
    for row in out["issues"].as_array_mut().unwrap() {
        row.as_object_mut().unwrap().remove("move");
    }
    out
}
impl Connection {
    pub fn layout(&mut self, h: &Host, op: &str, a: &Value) -> Result<Value> {
        let server = field(a, "server")?;
        let ws = field(a, "workspace")?;
        let scope = json!({"server":server,"workspace":ws,"id":a["id"]});
        let profile = read(&h.root.join("config/servers.json"))?[server].clone();
        crate::settings::bridge(h, server, &profile)?;
        self.plans.retain(|_, p| p.at.elapsed().as_secs() < 600);
        let cache = h.root.join("cache/layout.json");
        let mut saved = optional(&cache)?;
        let key = |m: &Value| {
            use sha2::{Digest, Sha256};
            format!(
                "{:x}",
                Sha256::digest(json!([scope, profile, m]).to_string())
            )
        };
        if matches!(op, "layout_prepare" | "audit_layout") {
            let mut view = self.rpc(h, server, ws, &profile, "occam_scan", a)?;
            let rows = view["issues"].as_array_mut().ok_or("Invalid layout")?;
            if op == "audit_layout" {
                let lines = rows
                    .iter()
                    .map(|r| {
                        format!(
                            "{}  [{}]",
                            r["path"].as_str().unwrap_or(""),
                            r["reason"].as_str().unwrap_or("")
                        )
                    })
                    .collect::<Vec<_>>();
                return Ok(text_result(
                    json!({"output":lines.join("\n"),"exit":if lines.is_empty(){0}else{1}}),
                ));
            }
            let mut pending = vec![];
            for r in rows.iter_mut().filter(|r| r["move"].is_object()) {
                let k = key(&r["move"]);
                if a["action"] != "retry" && saved[&k].is_string() {
                    r["state"] = saved[&k].clone();
                    continue;
                }
                let name = field(r, "path")?.rsplit('/').next().unwrap().to_lowercase();
                let hints = name
                    .split(|c: char| !c.is_ascii_alphabetic())
                    .filter(|s| {
                        matches!(
                            *s,
                            "table"
                                | "summary"
                                | "metrics"
                                | "observations"
                                | "records"
                                | "results"
                                | "report"
                                | "ablation"
                                | "plot"
                                | "figure"
                                | "curve"
                                | "input"
                                | "example"
                                | "sample"
                                | "source"
                                | "data"
                                | "reference"
                                | "baseline"
                                | "template"
                                | "demo"
                                | "test"
                                | "dataset"
                                | "target"
                        )
                    })
                    .collect::<Vec<_>>();
                pending.push(json!({"id":r["id"],"extension":name.rsplit('.').next(),"hints":hints,"raw":field(r,"target")?.contains("/raw/")}));
            }
            if !pending.is_empty() {
                let answer=draft(h,"a JSON array of string IDs inside content. Include only unambiguous generated artifacts suitable to move. Omit ambiguous inputs, references and examples. No tools.",20000,&json!(pending),&[]).ok().and_then(|s|serde_json::from_str::<HashSet<String>>(&s).ok());
                for item in pending {
                    let id = field(&item, "id")?;
                    let r = &mut rows[id.parse::<usize>()?];
                    if let Some(ids) = &answer {
                        r["state"] = json!(if ids.contains(id) { "ready" } else { "review" });
                        saved[key(&r["move"])] = r["state"].clone();
                    } else {
                        r["state"] = json!("failed");
                    }
                }
                save(&cache, &saved)?;
            }
            let ticket = format!("{:032x}", rand::random::<u128>());
            view["ticket"] = json!(ticket);
            view["client"] = json!(if h.agy { "Antigravity" } else { "Codex" });
            let out = public(&view);
            self.plans.insert(
                ticket,
                Plan {
                    scope,
                    profile,
                    at: Instant::now(),
                    view,
                },
            );
            return Ok(result(out));
        }
        let ticket = field(a, "ticket")?;
        let plan = self
            .plans
            .get_mut(ticket)
            .filter(|p| p.scope == scope && p.profile == profile)
            .ok_or("方案已过期，请重新检查。")?;
        if op == "layout_history" {
            return Ok(result(public(&plan.view)));
        }
        let mut chosen = vec![];
        let mut seen = HashSet::new();
        for id in a["arguments"].as_array().into_iter().flatten() {
            let index = id.as_str().ok_or("Invalid selection")?.parse::<usize>()?;
            let row = plan.view["issues"]
                .as_array_mut()
                .unwrap()
                .get_mut(index)
                .ok_or("Invalid selection")?;
            if !seen.insert(index) || row["id"] != *id || row["state"] != "ready" {
                return Err("请重新检查所选文件。".into());
            }
            chosen.push(row["move"].clone());
            if op == "layout_ignore" {
                saved[key(&row["move"])] = json!("ignored");
                row["state"] = json!("ignored");
            }
        }
        if op == "layout_ignore" {
            save(&cache, &saved)?;
            return Ok(result(public(&plan.view)));
        }
        let action = field(a, "action")?;
        if !matches!(action, "undo" | "apply") || a["confirm"] != action {
            return Err("请确认本次整理。".into());
        }
        let moves = if action == "undo" {
            plan.view["history"][field(a, "experiment")?].clone()
        } else {
            json!(chosen)
        };
        let req = json!({"id":a["id"],"moves":moves,"experiment":a["experiment"],"undo":action=="undo","revision":plan.view["revision"]});
        self.plans.remove(ticket);
        Ok(result(self.rpc(
            h,
            server,
            ws,
            &profile,
            "occam_apply",
            &req,
        )?))
    }
}
