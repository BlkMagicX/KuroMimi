// File events and published artifacts only. Monitoring stays on SSH.
mod access;
mod activity;
mod index;
use access::*;
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path as Route, Query},
    http::{HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use index::Project;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
type Map<T> = BTreeMap<String, T>;
type Result<T> = std::result::Result<T, StatusCode>;
const DENIED: StatusCode = StatusCode::FORBIDDEN;
const MISSING: StatusCode = StatusCode::NOT_FOUND;
const BUSY: StatusCode = StatusCode::SERVICE_UNAVAILABLE;
const STALE: StatusCode = StatusCode::CONFLICT;
const BAD: StatusCode = StatusCode::BAD_REQUEST;
type ProjectSlot = Arc<Mutex<Option<Arc<Project>>>>;
static PROJECTS: Mutex<Map<ProjectSlot>> = Mutex::new(Map::new());
static TRANSFERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(12);
fn project(a: &Access) -> Result<Arc<Project>> {
    // Scanning a cold workspace must not block a different project's readers.
    let slot = PROJECTS
        .lock()
        .map_err(|_| BUSY)?
        .entry(a.id.clone())
        .or_default()
        .clone();
    let mut current = slot.lock().map_err(|_| BUSY)?;
    if let Some(p) = current.as_ref() {
        if p.a.workspace == a.workspace
            && p.a.root == a.root
            && p.a.admin == a.admin
            && !p.index.read().map_err(|_| BUSY)?.broken
        {
            return Ok(p.clone());
        }
    }
    let p = Project::start(Access::load(&a.id)?)?;
    if p.a.root != a.root || p.a.workspace != a.workspace || p.a.admin != a.admin {
        return Err(STALE);
    }
    *current = Some(p.clone());
    Ok(p)
}
fn param<'a>(q: &'a Map<String>, s: &str) -> &'a str {
    q.get(s).map_or("", String::as_str)
}
fn events(p: Arc<Project>, token: String, q: Map<String>) -> Response {
    let mut channel = if param(&q, "channel") == "activity" {
        p.activity.subscribe()
    } else {
        p.files.subscribe()
    };
    let mut since = param(&q, "since").to_owned();
    let stream = async_stream::stream! {
    loop{
    let Ok(a)=Access::load(&p.a.id)else{break};
    if a.root!=p.a.root||a.workspace!=p.a.workspace||lookup(&a,&token,false).is_err()||p.index.read().map_or(true,|x|x.broken){break}
    let rev=channel.borrow_and_update().clone();
    let frame=if since!=rev{since=rev;format!("data: {since}\n\n")}else{": alive\n\n".into()};
    yield Ok::<_,std::io::Error>(frame);
    if let Ok(Err(_))=tokio::time::timeout(Duration::from_secs(15),channel.changed()).await{break}
    }};
    (
        [("content-type", "text/event-stream")],
        Body::from_stream(stream),
    )
        .into_response()
}
#[derive(Deserialize)]
struct Item {
    path: String,
    size: u64,
    mtime: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Visit {
    visit: String,
}
// Keep range reads on the already authorized file handle.
fn byte_range(value: &str, size: u64) -> Option<(u64, u64)> {
    let (first, last) = value.strip_prefix("bytes=")?.split_once('-')?;
    let (start, end) = if first.is_empty() {
        (size.saturating_sub(last.parse().ok()?), size)
    } else {
        (
            first.parse().ok()?,
            if last.is_empty() {
                size
            } else {
                last.parse::<u64>().ok()?.saturating_add(1).min(size)
            },
        )
    };
    (start < end).then_some((start, end))
}
fn serve(
    id: String,
    op: String,
    method: Method,
    h: HeaderMap,
    q: Map<String>,
    data: Bytes,
    permit: Option<tokio::sync::SemaphorePermit<'static>>,
) -> Result<Response> {
    let a = Access::load(&id).map_err(|_| {
        if matches!(op.as_str(), "challenge" | "invite" | "login") {
            DENIED
        } else {
            StatusCode::UNAUTHORIZED
        }
    })?;
    match (method.as_str(), op.as_str()) {
        ("GET", "challenge") => return Ok(Json(issue(&a, "")?).into_response()),
        ("POST", "login" | "invite") => {
            return Ok(Json(proof(&a, &data, op == "invite")?).into_response())
        }
        ("POST", "activity" | "batch" | "policy" | "verify")
        | ("GET", "activity" | "summary" | "index" | "events" | "file" | "document" | "policy") => {
            ()
        }
        _ => return Err(MISSING),
    }
    let token = h
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let key = lookup(&a, token, false)?;
    let p = project(&a)?;
    if op == "policy" {
        return Ok(Json(index::policy(
            &a,
            &key,
            (method == Method::POST).then_some(data.as_ref()),
        )?)
        .into_response());
    }
    if op == "events" {
        return Ok(events(p, token.into(), q));
    }
    if op == "activity" {
        let visit = if method == Method::POST {
            let v: Visit = serde_json::from_slice(&data).map_err(|_| BAD)?;
            if data.len() > 512 || v.visit.is_empty() {
                return Err(BAD);
            }
            v.visit
        } else {
            String::new()
        };
        return Ok(Json(p.activity(&a, &key, &visit)?).into_response());
    }
    let x = p.index.read().map_err(|_| BUSY)?;
    let v = q
        .get("version")
        .map(|s| s.parse::<usize>())
        .transpose()
        .map_err(|_| STALE)?
        .unwrap_or(0);
    let path = param(&q, "path");
    let owner = key == a.admin;
    let mirror = param(&q, "mirror") == "1" && v == 0;
    let transfer = |path: &str, mtime: i64| {
        if mirror && owner {
            x.mirror_file(&a, path, mtime)
        } else {
            x.file(&a, path, v, mtime)
        }
    };
    match op.as_str() {
        "verify" => Ok(Json(x.verify(&a, owner, &data)?).into_response()),
        "index" if mirror => Ok(Json(x.mirror(&a, &q, owner)?).into_response()),
        "summary" => Ok(Json(x.summary(&a, &key)?).into_response()),
        // Old servers ignore "text" and return an ordinary index. A new server
        // can check the indexed version and return a small diff source in one trip.
        "index" if q.contains_key("text") || q.contains_key("conclusion") => {
            let exp = param(&q, "experiment");
            let conclusion = q.contains_key("conclusion");
            let path;
            let name = if conclusion {
                if !x.matches(exp, v) {
                    return Err(MISSING);
                }
                path = [
                    format!("{exp}/conclusion.md"),
                    format!("{exp}/report/conclusion.md"),
                ]
                .into_iter()
                .find(|n| x.units[exp].files.contains_key(n));
                let Some(name) = path.as_deref() else {
                    return Ok(
                        Json(json!({"id":a.id,"workspace":a.workspace,"text":""})).into_response()
                    );
                };
                name
            } else {
                param(&q, "text")
            };
            let meta = x
                .units
                .get(exp)
                .and_then(|u| u.files.get(name))
                .ok_or(MISSING)?;
            if (!conclusion && v != 0) || meta[0] > (if conclusion { 24 << 20 } else { 1 << 20 }) {
                return Err(BAD);
            }
            let (file, m) = x.file(&a, name, v, meta[1])?;
            let mut text = String::new();
            if (&file)
                .take(m[0] as u64)
                .read_to_string(&mut text)
                .map_err(|_| STALE)? as i64
                != m[0]
            {
                return Err(STALE);
            }
            index::check(&file, m)?;
            Ok(Json(json!({"id":a.id,"workspace":a.workspace,"text":text})).into_response())
        }
        "index" => {
            let mut packet = x.list(&a, &q, v)?;
            packet["canPublish"] = json!(key == a.admin);
            Ok(Json(packet).into_response())
        }
        "batch" => {
            let items: Vec<Item> = serde_json::from_slice(&data).map_err(|_| BAD)?;
            if items.is_empty() || items.len() > 48 || items.iter().any(|i| i.size > 256 << 10) {
                return Err(BAD);
            }
            if items.iter().map(|i| i.size).sum::<u64>() > 2 << 20 {
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
            let mut bytes = vec![];
            for i in items {
                let (f, m) = transfer(&i.path, i.mtime).map_err(|_| STALE)?;
                if i.size != m[0] as u64
                    || (&f)
                        .take(i.size)
                        .read_to_end(&mut bytes)
                        .map_err(|_| STALE)? as u64
                        != i.size
                {
                    return Err(STALE);
                }
                index::check(&f, m)?;
            }
            Ok(bytes.into_response())
        }
        "file" | "document" => {
            let mut f = if op == "file" {
                transfer(path, param(&q, "mtime").parse().map_err(|_| STALE)?)?.0
            } else {
                if v == 0
                    || v > x.history.len()
                    || !matches!(path, "baseline.md" | "mainline.md" | "evolution.md")
                {
                    return Err(MISSING);
                }
                index::open(&a.root, &format!(".explore/{v}/{path}"))?
            };
            let size = f.metadata().map_err(|_| STALE)?.len();
            if op == "document" && size > 128 << 20 {
                return Err(STALE);
            }
            let mut response = Response::builder().header("accept-ranges", "bytes");
            let mut can_range = !h.contains_key("if-range");
            if op == "document" {
                let modified = f
                    .metadata()
                    .and_then(|m| m.modified())
                    .map_err(|_| STALE)?
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(|_| STALE)?
                    .as_nanos();
                let tag = format!("\"{size}-{modified}\"");
                response = response.header("etag", &tag);
                can_range |= h.get("if-range").is_some_and(|v| v == tag.as_str());
            }
            if op == "file" {
                let tag = format!("\"{}-{}\"", size, param(&q, "mtime"));
                response = response.header("etag", &tag);
                if h.get("if-none-match").is_some_and(|v| v == tag.as_str()) {
                    return Ok(response
                        .status(StatusCode::NOT_MODIFIED)
                        .body(Body::empty())
                        .unwrap());
                }
                can_range |= h.get("if-range").is_some_and(|v| v == tag.as_str());
            }
            let mut length = size;
            if let Some(range) = h
                .get("range")
                .and_then(|v| v.to_str().ok())
                .filter(|s| can_range && !s.contains(','))
            {
                let Some((start, end)) = byte_range(range, size) else {
                    return Ok(response
                        .status(StatusCode::RANGE_NOT_SATISFIABLE)
                        .header("content-range", format!("bytes */{size}"))
                        .body(Body::empty())
                        .unwrap());
                };
                f.seek(SeekFrom::Start(start)).map_err(|_| STALE)?;
                length = end - start;
                response = response
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header("content-range", format!("bytes {start}-{}/{size}", end - 1));
            }
            let mut reader = f.take(length);
            let stream = async_stream::try_stream! {
            let _permit=permit;
            let mut buf=vec![0;128*1024];
            loop{
            let (file,buffer,n)=tokio::task::spawn_blocking(move||{let n=reader.read(&mut buf);(reader,buf,n)}).await.map_err(std::io::Error::other)?;
            reader=file;buf=buffer;let n=n?;if n==0{break}
            yield Bytes::copy_from_slice(&buf[..n]);
            }
            };
            fn body(
                s: impl futures_core::Stream<Item = std::io::Result<Bytes>> + Send + 'static,
            ) -> Body {
                Body::from_stream(s)
            }
            Ok(response
                .header("content-length", length)
                .header("content-type", "application/octet-stream")
                .header("x-content-type-options", "nosniff")
                .body(body(stream))
                .unwrap())
        }
        _ => Err(MISSING),
    }
}
async fn route(
    Route((id, op)): Route<(String, String)>,
    method: Method,
    h: HeaderMap,
    Query(q): Query<Map<String>>,
    data: Bytes,
) -> Result<Response> {
    let permit = if matches!(op.as_str(), "file" | "batch" | "document")
        || q.contains_key("text")
        || q.contains_key("conclusion")
    {
        Some(TRANSFERS.acquire().await.map_err(|_| BUSY)?)
    } else {
        None
    };
    let mut r = tokio::task::spawn_blocking(move || serve(id, op, method, h, q, data, permit))
        .await
        .map_err(|_| BUSY)??;
    r.headers_mut()
        .insert("cache-control", "no-store".parse().unwrap());
    Ok(r)
}
fn cert(ip: std::net::IpAddr) -> std::result::Result<(), Box<dyn std::error::Error>> {
    use rcgen::*;
    if Path::new("cert.pem").exists() {
        return Ok(());
    }
    let mut ca = CertificateParams::default();
    ca.distinguished_name
        .push(DnType::CommonName, "KuroMimi Sync Local CA");
    ca.not_before = time::OffsetDateTime::now_utc() - time::Duration::hours(1);
    ca.not_after = ca.not_before + time::Duration::days(730);
    ca.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
    ca.key_usages = vec![KeyUsagePurpose::KeyCertSign];
    let mut leaf = CertificateParams::new(vec![ip.to_string()])?;
    leaf.not_before = ca.not_before;
    leaf.use_authority_key_identifier_extension = true;
    leaf.not_after = ca.not_after;
    leaf.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    let signer = KeyPair::generate()?;
    let issuer = ca.self_signed(&signer)?;
    let key = KeyPair::generate()?;
    let leaf = leaf.signed_by(&key, &issuer, &signer)?;
    for (path, data) in [
        ("key.pem", key.serialize_pem()),
        ("ca.pem", issuer.pem()),
        ("cert.pem", leaf.pem()),
    ] {
        let mut file = fs::OpenOptions::new();
        file.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            file.mode(0o600);
        }
        file.open(path)?.write_all(data.as_bytes())?;
    }
    Ok(())
}
#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let mut listen = None;
    while let Some(key) = args.next() {
        let value = args.next().ok_or("missing argument")?;
        match key.as_str() {
            "-listen" => listen = Some(value),
            "-data" => std::env::set_current_dir(value)?,
            _ => return Err("unknown argument".into()),
        }
    }
    let addr: std::net::SocketAddr = listen.ok_or("use -listen private-ip:port")?.parse()?;
    if !addr.ip().is_loopback() && !matches!(addr.ip(),std::net::IpAddr::V4(ip) if ip.is_private())
    {
        return Err("private address required".into());
    }
    cert(addr.ip())?;

    let config =
        axum_server::tls_rustls::RustlsConfig::from_pem_file("cert.pem", "key.pem").await?;
    tokio::task::spawn_blocking(|| {
        if let Ok(entries) = fs::read_dir("access") {
            for e in entries.flatten() {
                if let Some(id) = e.file_name().to_str().and_then(|s| s.strip_suffix(".json")) {
                    if let Ok(a) = Access::load(id) {
                        if let Ok(p) = project(&a) {
                            let _ = p.activity(&a, &a.admin, "");
                        }
                    }
                }
            }
        }
    });
    let app = Router::new()
        .route(
            "/v1/issuer",
            get(|| async { fs::read("ca.pem").map_err(|_| MISSING) }),
        )
        .route("/v1/{id}/{op}", get(route).post(route))
        .layer(DefaultBodyLimit::max(128 << 10));
    axum_server::bind_rustls(addr, config)
        .serve(app.into_make_service())
        .await?;
    Ok(())
}
