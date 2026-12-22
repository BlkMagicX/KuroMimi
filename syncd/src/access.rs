use super::*;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use sha2::{Digest, Sha256};
use ssh_key::{Algorithm, PublicKey, SshSig};
use std::io::Write;

pub fn random() -> String {
    URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>())
}
pub fn digest(s: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(s.as_bytes()))
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn save(path: &Path, value: &impl Serialize) -> Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(path.parent().ok_or(STALE)?).map_err(|_| BUSY)?;
    serde_json::to_writer(&mut f, value).map_err(|_| BUSY)?;
    f.flush()
        .and_then(|_| f.as_file().sync_all())
        .map_err(|_| BUSY)?;
    f.persist(path).map_err(|_| BUSY)?;
    Ok(())
}
#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "PascalCase", default)]
struct Application {
    device: String,
    state: String,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "PascalCase", default)]
struct Invite {
    #[serde(rename = "ID")]
    id: String,
    digest: String,
    role: String,
    issued: u64,
    expires: u64,
    limit: usize,
    applications: Map<Application>,
    profile: Value,
}
impl Invite {
    fn valid(&self) -> bool {
        self.issued > 0
            && (3600..=365 * 86400).contains(&self.expires.saturating_sub(self.issued))
            && now() < self.expires
            && self.applications.len() <= self.limit.max(1)
            && self.limit <= 128
    }
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Access {
    pub id: String,
    pub root: PathBuf,
    pub workspace: String,
    pub admin: String,
    #[serde(default)]
    pub access_revision: String,
    #[serde(default)]
    pub member_order: Vec<String>,
    #[serde(default)]
    pub members: Map<Value>,
    #[serde(default)]
    invitations: Map<Invite>,
    #[serde(flatten)]
    extra: Map<Value>,
}
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
}
fn rank(role: &str) -> u8 {
    match role {
        "full" => 3,
        "experiment" => 2,
        "read" => 1,
        _ => 0,
    }
}
impl Access {
    pub fn load(id: &str) -> Result<Self> {
        if !valid_id(id) {
            return Err(DENIED);
        }
        let mut a: Access =
            serde_json::from_slice(&fs::read(format!("access/{id}.json")).map_err(|_| DENIED)?)
                .map_err(|_| DENIED)?;
        if a.id != id || a.admin.is_empty() || !a.root.is_absolute() {
            return Err(DENIED);
        }
        a.assign();
        Ok(a)
    }
    fn assign(&mut self) {
        let mut missing: Vec<_> = self
            .members
            .keys()
            .filter(|k| self.seat(&digest(k)).is_none())
            .map(|k| digest(k))
            .collect();
        missing.sort();
        self.member_order.extend(missing)
    }
    fn activity_owner(&self) -> &str {
        self.extra
            .get("activityOwner")
            .and_then(Value::as_str)
            .unwrap_or(&self.admin)
    }
    pub fn seat(&self, id: &str) -> Option<usize> {
        if digest(self.activity_owner()) == id {
            Some(0)
        } else {
            self.member_order
                .iter()
                .position(|i| i == id)
                .map(|i| i + 1)
        }
    }
    pub fn dir(&self) -> PathBuf {
        Path::new("activity").join(digest(&format!(
            "{}\n{}\n{}",
            self.id,
            self.workspace,
            self.activity_owner()
        )))
    }
    pub fn role(&self, k: &str) -> &str {
        if k == self.admin {
            "full"
        } else {
            self.members
                .get(k)
                .and_then(|v| v["role"].as_str())
                .filter(|r| rank(r) > 0)
                .unwrap_or("")
        }
    }
    pub fn pending(&self, k: &str) -> usize {
        if k == self.admin {
            self.list()["requests"].as_array().unwrap().len()
        } else {
            0
        }
    }
    fn list(&self) -> Value {
        let (mut list, mut requests) = (vec![], vec![]);
        for i in self.invitations.values().filter(|i| i.valid()) {
            let mut show = i.applications.len() < i.limit.max(1);
            for (id, v) in &i.applications {
                if v.state == "pending" && self.role(&v.device).is_empty() {
                    requests.push(json!({"invite":i.id,"request":id,"device":v.device,"role":i.role,"expires":i.expires}));
                    show = true;
                }
            }
            if show {
                list.push(json!({"invite":i.id,"remaining":i.limit.max(1)-i.applications.len(),"role":i.role,"expires":i.expires}))
            }
        }
        json!({"invites":list,"requests":requests})
    }
    fn manage(&mut self, key: &str, c: &Value) -> Result<Value> {
        let field = |n: &str| c[n].as_str().unwrap_or("");
        if self.extra.get("isolated") == Some(&Value::Bool(true)) {
            return Err(DENIED);
        }
        let action = field("action");
        let role = field("role");
        if matches!(action, "preview" | "apply" | "status") {
            let current = self.role(key).to_owned();
            let hash = digest(field("secret"));
            let i = self
                .invitations
                .values_mut()
                .find(|i| i.digest == hash && i.valid())
                .ok_or(STALE)?;
            let mut result =
                json!({"id":self.id,"workspace":self.workspace,"role":i.role,"expires":i.expires});
            if !current.is_empty() {
                result["state"] = json!("accepted");
                result["role"] = json!(current);
                if action != "preview" {
                    result["profile"] = i.profile.clone()
                }
            } else if let Some(v) = i.applications.values().find(|v| v.device == key) {
                if v.state == "accepted" {
                    return Err(DENIED);
                }
                result["state"] = json!(v.state)
            } else if i.applications.len() >= i.limit.max(1) {
                return Err(STALE);
            } else if action == "preview" {
                result["state"] = json!("available")
            } else if action == "apply" {
                i.applications.insert(
                    random(),
                    Application {
                        device: key.into(),
                        state: "pending".into(),
                    },
                );
                result["state"] = json!("pending")
            } else {
                return Err(STALE);
            }
            return Ok(result);
        }
        if key != self.admin || field("workspace") != self.workspace {
            return Err(DENIED);
        }
        match action {
            "list" => Ok(self.list()),
            "create" => {
                self.invitations.retain(|_, i| i.valid());
                if c["approved"].as_bool().unwrap_or(false) {
                    return Err(DENIED);
                }
                let hours = c
                    .get("hours")
                    .map_or(Some(24), Value::as_u64)
                    .ok_or(STALE)?;
                let limit = c.get("limit").map_or(Some(1), Value::as_u64).ok_or(STALE)?;
                if rank(role) == 0
                    || !(1..=8760).contains(&hours)
                    || !(1..=128).contains(&limit)
                    || self.invitations.len() >= 128
                    || c["profile"].is_null()
                    || c["profile"].to_string().len() > 2048
                {
                    return Err(STALE);
                }
                let secret = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 16]>());
                let id = random();
                let issued = now();
                let expires = issued + 3600 * hours;
                self.invitations.insert(
                    id.clone(),
                    Invite {
                        id: id.clone(),
                        issued,
                        limit: limit as usize,
                        expires,
                        digest: digest(&secret),
                        role: role.into(),
                        profile: c["profile"].clone(),
                        ..Default::default()
                    },
                );
                Ok(json!({"secret":secret,"expires":expires,"invite":id}))
            }
            "accept" | "reject" | "withdraw" => {
                let id = field("invite");
                let i = self
                    .invitations
                    .get(id)
                    .filter(|i| i.valid())
                    .ok_or(STALE)?;
                if action == "withdraw" {
                    self.invitations.remove(id);
                } else {
                    let request = field("request");
                    let v = i
                        .applications
                        .get(request)
                        .filter(|v| v.state == "pending" && self.role(&v.device).is_empty())
                        .ok_or(STALE)?;
                    let state = if action == "accept" {
                        if rank(role) == 0 || rank(role) > rank(&i.role) {
                            return Err(DENIED);
                        }
                        self.members
                            .insert(v.device.clone(), json!({"role":role,"label":""}));
                        self.assign();
                        self.access_revision = random();
                        "accepted"
                    } else {
                        "rejected"
                    };
                    self.invitations
                        .get_mut(id)
                        .unwrap()
                        .applications
                        .get_mut(request)
                        .unwrap()
                        .state = state.into();
                }
                Ok(json!({"ok":true}))
            }
            _ => Err(STALE),
        }
    }
}
struct Ticket {
    id: String,
    key: String,
    revision: String,
    until: u64,
}
static TICKETS: Mutex<Map<Ticket>> = Mutex::new(Map::new());
pub fn issue(a: &Access, key: &str) -> Result<String> {
    let mut tickets = TICKETS.lock().unwrap();
    tickets.retain(|_, t| t.until > now());
    if tickets.len() >= 4096 {
        return Err(BUSY);
    }
    let token = random();
    tickets.insert(
        token.clone(),
        Ticket {
            id: a.id.clone(),
            key: key.into(),
            revision: a.access_revision.clone(),
            until: now() + if key.is_empty() { 30 } else { 900 },
        },
    );
    Ok(token)
}
pub fn lookup(a: &Access, token: &str, nonce: bool) -> Result<String> {
    let mut tickets = TICKETS.lock().unwrap();
    let t = tickets
        .get(token)
        .filter(|t| {
            t.id == a.id
                && t.revision == a.access_revision
                && t.until > now()
                && if nonce {
                    t.key.is_empty()
                } else {
                    !t.key.is_empty() && !a.role(&t.key).is_empty()
                }
        })
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let key = t.key.clone();
    if nonce {
        tickets.remove(token);
    }
    Ok(key)
}
pub fn proof(a: &Access, raw: &[u8], invite: bool) -> Result<Value> {
    if raw.len() > if invite { 16384 } else { 4096 } {
        return Err(DENIED);
    }
    let req: Value = serde_json::from_slice(raw).map_err(|_| DENIED)?;
    let device = req["device"].as_str().ok_or(DENIED)?;
    let key = PublicKey::from_openssh(device).map_err(|_| DENIED)?;
    if key.algorithm() != Algorithm::Ed25519
        || (invite
            && (!key.comment().is_empty() || key.to_openssh().map_err(|_| DENIED)? != device))
    {
        return Err(DENIED);
    }
    let msg = req[if invite { "body" } else { "nonce" }]
        .as_str()
        .ok_or(DENIED)?;
    let cmd: Value = if invite {
        serde_json::from_slice(&STANDARD.decode(msg).map_err(|_| DENIED)?).map_err(|_| DENIED)?
    } else {
        json!({"nonce":msg})
    };
    lookup(a, cmd["nonce"].as_str().ok_or(DENIED)?, true).map_err(|_| DENIED)?;
    let sig = SshSig::from_pem(req["signature"].as_str().ok_or(DENIED)?).map_err(|_| DENIED)?;
    key.verify(
        if invite {
            "kuromimi-invite"
        } else {
            "kuromimi-sync"
        },
        json!(msg).to_string().as_bytes(),
        &sig,
    )
    .map_err(|_| DENIED)?;
    if !invite {
        if a.role(device).is_empty() {
            return Err(DENIED);
        }
        return Ok(json!(issue(a, device)?));
    }
    let write = !matches!(cmd["action"].as_str(), Some("list" | "preview" | "status"));
    let lock = PathBuf::from(format!("access/.{}.lock", a.id));
    struct Guard(PathBuf);
    impl Drop for Guard {
        fn drop(&mut self) {
            let _ = fs::remove_dir(&self.0);
        }
    }
    let _guard = if write {
        fs::create_dir(&lock).map_err(|_| STALE)?;
        Some(Guard(lock))
    } else {
        None
    };
    let mut fresh = Access::load(&a.id)?;
    if fresh.access_revision != a.access_revision
        || fresh.admin != a.admin
        || fresh.workspace != a.workspace
    {
        return Err(STALE);
    }
    let result = fresh.manage(device, &cmd)?;
    if write {
        save(Path::new(&format!("access/{}.json", a.id)), &fresh)?
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invitation_requires_review_and_preserves_ceiling() {
        let mut a:Access=serde_json::from_value(json!({"workspace":"/demo","root":"/demo","admin":"owner","id":"demo","members":{},"accessRevision":"old"})).unwrap();
        let mut create = json!({"action":"create","workspace":"/demo","role":"experiment","profile":{},"approved":true});
        assert_eq!(a.manage("owner", &create), Err(DENIED));
        create["approved"] = json!(false);
        assert_eq!(a.manage("guest", &create), Err(DENIED));
        let out = a.manage("owner", &create).unwrap();
        let apply = json!({"action":"apply","secret":out["secret"]});
        assert_eq!(a.manage("guest", &apply).unwrap()["state"], "pending");
        assert_eq!(a.role("guest"), "");
        assert!(a.manage("other", &apply).is_err());
        let req = a.list()["requests"][0].clone();
        let mut accept = json!({"workspace":"/demo","action":"accept","role":"full","invite":out["invite"],"request":req["request"]});
        assert!(a.manage("owner", &accept).is_err());
        accept["role"] = json!("read");
        a.manage("owner", &accept).unwrap();
        assert_eq!(a.role("guest"), "read");
        assert_ne!(a.access_revision, "old");
        assert!(a.manage("owner", &accept).is_err());
        a.members.clear();
        assert!(a.manage("guest", &apply).is_err());
        let inv = a.invitations.values_mut().next().unwrap();
        inv.issued = 1;
        inv.expires = 86401;
        assert!(!inv.valid());
        create["hours"] = json!(2);
        create["limit"] = json!(2);
        let second = a.manage("owner", &create).unwrap();
        let apply = json!({"action":"apply","secret":second["secret"]});
        for device in ["one", "two", "one"] {
            assert_eq!(a.manage(device, &apply).unwrap()["state"], "pending");
        }
        assert!(a.manage("three", &apply).is_err());
        assert_eq!(a.list()["requests"].as_array().unwrap().len(), 2);
        assert_eq!(a.role("one"), "");
    }
}
