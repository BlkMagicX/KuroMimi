mod agy_call;
mod wire;
// Route independent reads concurrently. Confirmation tickets and preview
// chunks stay on their owning lane.
mod chats;
mod cli;
mod context;
mod desktop;
mod generate;
mod hooks;
mod host;
mod layout;
mod lifecycle;
mod markdown;
mod memory;
mod panel;
mod planning;
mod publication;
mod reader;
mod remote;
mod settings;
mod shared;
mod ssh;
mod sync;
mod team;
mod theory;
mod transport;
mod updates;
use serde_json::{json, Value};
use std::sync::Arc;
use std::{
    collections::HashMap,
    io::{self, BufRead, Write},
    sync::mpsc,
    thread,
};

#[derive(Clone, Copy, Hash, Eq, PartialEq)]
enum Lane {
    Control,
    Activity,
    Workspace,
    Overview,
    Chats,
    Reader,
    Transfer(usize),
    Monitor,
    Agent,
    Background,
    Files,
    Updates,
    Terminal,
}
fn lane(method: &str, name: &str, arguments: &Value) -> Lane {
    if method != "tools/call" {
        return Lane::Control;
    }
    match name {
        "panel_session" => Lane::Control,
        "activity_panel" => Lane::Activity,
        "context_budget" | "explore_state" | "explore_read" | "explore_files" | "conclusion_read" => Lane::Overview,
        "chat_list" | "panel_transfer" => Lane::Chats,
        "theory_read" | "math_check" | "mainline_read" | "list_files" | "search_files"
        | "read_file" | "experiment_status" => Lane::Files,
        "update_check" | "update_prepare" | "update_confirm" | "update_status" => Lane::Updates,
        "published_files" | "published_read" | "native_preview" => Lane::Reader,
        "sync_outputs" | "review_sync" | "preview_changes" | "review_diff" => Lane::Transfer(0),
        "sync_status" => Lane::Reader,
        "monitor_frame" if arguments["component"] == "terminal" => Lane::Terminal,
        "monitor_frame" => Lane::Monitor,
        "theory_manage" if arguments["operation"] == "delegate_analysis" => Lane::Agent,
        "explore_fill" | "explore_summarize" | "explore_suggest" => Lane::Agent,
        "layout_prepare" | "layout_history" | "layout_ignore" | "layout_confirm"
        | "audit_layout" | "diagnose_server" | "team_panel" => Lane::Background,
        "chat_project" | "panel_start" | "open_workspace" => Lane::Workspace,
        _ => Lane::Workspace,
    }
}
#[test]
fn analysis_does_not_block_workspace_operations() {
    let request = json!({"operation":"delegate_analysis"});
    assert!(lane("tools/call", "theory_manage", &request) == Lane::Agent);
    assert!(lane("tools/call", "theory_manage", &json!({"operation":"list"})) == Lane::Workspace);
    assert!(lane("tools/call", "monitor_frame", &json!({"component":"terminal"})) == Lane::Terminal);
}

enum Event {
    Input(Value),
    Done(Option<String>, Value, Option<uuid::Uuid>),
    Closed,
}
fn error(id: &Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
fn lane_worker(
    host: Arc<host::Host>,
    tx: mpsc::Sender<Event>,
    group: Lane,
) -> mpsc::Sender<(Option<String>, Value)> {
    let (send, recv) = mpsc::channel::<(Option<String>, Value)>();
    thread::spawn(move || {
        let mut connection = remote::Connection::default();
        for (key, mut msg) in recv {
            if msg["method"] != "tools/call" {
                let out = match host.rpc(&msg) {
                    Ok(data) => json!({"jsonrpc":"2.0","id":msg["id"],"result":data}),
                    Err(e) => error(
                        &msg["id"],
                        if e.to_string() == "Unknown method" {
                            -32601
                        } else {
                            -32602
                        },
                        &e.to_string(),
                    ),
                };
                if tx.send(Event::Done(key, out, None)).is_err() {
                    break;
                }
                continue;
            }
            let transfer = matches!(group, Lane::Transfer(_))
                .then(|| sync::transfer_id(&msg["params"]["arguments"]).unwrap_or_default());
            let data = match agy_call::resolve(&host, &mut msg)
                .and_then(|_| host.native(&msg, &mut connection))
            {
                Ok(Some(data)) => data,
                Ok(None) => host::fail("此工作区未配置所需服务。"),
                Err(err) => host::fail(&err.to_string()),
            };
            if data["isError"] != true {
                let _ = host.record_read(&msg, &data);
            }
            let out = json!({"jsonrpc":"2.0","id":msg["id"],"result":data});
            if tx.send(Event::Done(key, out, transfer)).is_err() {
                break;
            }
        }
    });
    send
}
fn main() -> io::Result<()> {
    let hook = std::env::args().nth(1).unwrap_or_default();
    if matches!(
        hook.as_str(),
        "--agy-hook" | "--codex-hook" | "--agy-history"
    ) {
        let root = std::env::var_os("KUROMIMI_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::home_dir().map(|p| p.join("kuromimi")));
        let event: Value = serde_json::from_reader(io::stdin().lock()).unwrap_or(Value::Null);
        match hook.as_str() {
            "--agy-hook" => println!("{}", hooks::handle(root.as_deref(), &event)),
            "--codex-hook" => println!(
                "{}",
                root.and_then(|r| memory::codex_hook(&r, &event).ok())
                    .unwrap_or(json!({}))
            ),
            _ => {
                if let Some(path) = root {
                    let _ = memory::agy_event(&path, &event);
                }
            }
        }
        return Ok(());
    }
    let host = Arc::new(host::Host::new().map_err(io::Error::other)?);
    if hook == "--onboard" {
        return team::onboard(&host, &serde_json::from_reader(io::stdin().lock())?, None)
            .map_err(io::Error::other);
    }
    if hook == "--join" {
        return team::receive(&host, &std::env::args().nth(2).unwrap_or_default())
            .map_err(io::Error::other);
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--init-memory")
    {
        memory::open(&host.root).map_err(io::Error::other)?;
        return Ok(());
    }
    if std::env::args_os().nth(1).is_some_and(|a| a == "--cli") {
        match host.cli(&std::env::args().skip(2).collect::<Vec<_>>()) {
            Ok(0) => return Ok(()),
            Ok(code) => std::process::exit(code),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1)
            }
        }
    }
    if std::env::args_os().nth(1).is_some_and(|a| a == "--sync") {
        return host
            .sync_cli(std::env::args().skip(2))
            .map_err(io::Error::other);
    }
    let (tx, rx) = mpsc::channel();
    let input = tx.clone();
    thread::spawn(move || {
        for line in io::stdin()
            .lock()
            .lines()
            .map_while(std::result::Result::ok)
        {
            let msg = serde_json::from_str(&line).unwrap_or(Value::Null);
            if input.send(Event::Input(msg)).is_err() {
                return;
            }
        }
        let _ = input.send(Event::Closed);
    });
    let mut lanes = HashMap::new();
    let mut transfers = sync::TransferQueue::default();
    let mut pending: HashMap<String, Vec<Value>> = HashMap::new();
    let (mut epoch, mut outstanding, mut closed) = (0u64, 0usize, false);
    let mut stdout = io::stdout().lock();
    for ev in rx {
        match ev {
            Event::Input(msg) => {
                if !msg.is_object() {
                    writeln!(stdout, "{}", error(&Value::Null, -32700, "Invalid JSON"))?;
                    continue;
                }
                if msg.get("id").is_none() {
                    continue;
                }
                let method = msg["method"].as_str().unwrap_or("");
                if matches!(method, "ping" | "resources/templates/list") {
                    let result = if method == "ping" {
                        json!({})
                    } else {
                        json!({"resourceTemplates":[]})
                    };
                    writeln!(
                        stdout,
                        "{}",
                        json!({"id":msg["id"],"jsonrpc":"2.0","result":result})
                    )?;
                    continue;
                }
                let name = msg["params"]["name"].as_str().unwrap_or("");
                let group = lane(method, name, &msg["params"]["arguments"]);
                let key = if method == "tools/call"
                    && matches!(
                        name,
                        "context_budget" | "explore_state"
                            | "chat_list"
                            | "explore_read"
                            | "published_files"
                            | "review_sync"
                            | "sync_status"
                            | "conclusion_read"
                            | "monitor_frame"
                    ) {
                    // Includes panel lease, thread metadata, scope and edition. Writes form a barrier.
                    let k = format!("{epoch}:{}", msg["params"]);
                    if let Some(ids) = pending.get_mut(&k) {
                        ids.push(msg["id"].clone());
                        continue;
                    }
                    pending.insert(k.clone(), Vec::new());
                    Some(k)
                } else {
                    if method == "tools/call" {
                        epoch += 1
                    }
                    None
                };
                let group = if matches!(group, Lane::Transfer(_)) {
                    Lane::Transfer(transfers.acquire(
                        sync::transfer_id(&msg["params"]["arguments"]).unwrap_or_default(),
                    ))
                } else {
                    group
                };
                let sender = lanes
                    .entry(group)
                    .or_insert_with(|| lane_worker(host.clone(), tx.clone(), group));
                sender.send((key, msg)).map_err(io::Error::other)?;
                outstanding += 1;
            }
            Event::Done(key, mut response, transfer) => {
                if let Some(id) = transfer {
                    transfers.release(id);
                }
                outstanding -= 1;
                if key.is_none() {
                    epoch += 1
                }
                writeln!(stdout, "{response}")?;
                if let Some(ids) = key.and_then(|k| pending.remove(&k)) {
                    for id in ids {
                        response["id"] = id;
                        writeln!(stdout, "{response}")?;
                    }
                }
            }
            Event::Closed => closed = true,
        }
        stdout.flush()?;
        if closed && outstanding == 0 {
            break;
        }
    }
    Ok(())
}
