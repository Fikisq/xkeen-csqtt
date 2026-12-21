use crate::{log_sources, logger::log};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
const PATH: &str = "/opt/etc/xkeen/log-retention.json";
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    days: u64,
    max_size_mb: u64,
}
impl Limits {
    fn valid(self) -> bool {
        matches!(self.days, 3 | 7 | 14 | 30) && matches!(self.max_size_mb, 0 | 2 | 5 | 10 | 25)
    }
    fn reached(self, bytes: u64, age: u64) -> bool {
        (self.max_size_mb != 0 && bytes >= self.max_size_mb * 1024 * 1024) || age >= self.days * 86400
    }
}
fn read() -> Limits {
    fs::read(PATH)
        .ok()
        .and_then(|s| serde_json::from_slice::<Limits>(&s).ok())
        .filter(|v| v.valid())
        .unwrap_or(Limits {
            days: 7,
            max_size_mb: 5,
        })
}
pub async fn get() -> Json<Value> {
    Json(json!({"success":true,"settings":read()}))
}
pub async fn put(Json(v): Json<Limits>) -> Json<Value> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    let _g = LOCK.get_or_init(|| tokio::sync::Mutex::new(())).lock().await;
    if !v.valid() {
        return Json(json!({"success":false,"error":"Недопустимый лимит журнала"}));
    }
    match crate::autoswitch::atomic(PATH, &serde_json::to_vec(&v).unwrap()) {
        Ok(()) => Json(json!({"success":true,"settings":v})),
        Err(error) => Json(json!({"success":false,"error":error})),
    }
}
const CLOCKS: &str = "/opt/etc/xkeen/log-periods.json";
type Periods = std::collections::BTreeMap<String, (u64, u64, u64)>;
fn maintain(periods: &mut Periods) {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let limits = read();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    if now < 1700000000 {
        return;
    }
    let before = periods.clone();
    for (label, path) in log_sources::sources() {
        if label == log_sources::WATCH_LOG {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() || meta.nlink() != 1 || !path.ends_with(".log") {
            continue;
        }
        if meta.len() == 0 {
            periods.remove(label);
            continue;
        }
        let epoch = periods.entry(label.into()).or_insert((meta.dev(), meta.ino(), now));
        if epoch.0 != meta.dev() || epoch.1 != meta.ino() || epoch.2 > now {
            *epoch = (meta.dev(), meta.ino(), now)
        }
        if !limits.reached(meta.len(), now - epoch.2) {
            continue;
        }
        let result = (|| -> std::io::Result<()> {
            let file = fs::OpenOptions::new()
                .write(true)
                .custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_NONBLOCK)
                .open(&path)?;
            let current = file.metadata()?;
            if current.dev() == meta.dev() && current.ino() == meta.ino() && current.nlink() == 1 {
                file.set_len(0)?;
                periods.remove(label);
                log("INFO", format!("{label}: очистка по лимиту размера или срока хранения"));
            }
            Ok(())
        })();
        if let Err(e) = result {
            log("WARN", format!("{label}: {e}"))
        }
    }
    if before != *periods
        && let Err(e) = crate::autoswitch::atomic(CLOCKS, &serde_json::to_vec(periods).unwrap())
    {
        log("WARN", e);
    }
}
pub fn start() {
    tokio::spawn(async {
        let mut periods: Periods = fs::read(CLOCKS)
            .ok()
            .and_then(|v| serde_json::from_slice(&v).ok())
            .unwrap_or_default();
        loop {
            periods = tokio::task::spawn_blocking(move || {
                maintain(&mut periods);
                periods
            })
            .await
            .unwrap_or_default();
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
}
#[test]
fn log_policy_bounds() {
    let mut p = Limits {
        days: 3,
        max_size_mb: 0,
    };
    assert!(p.valid() && !p.reached(u64::MAX, 1) && p.reached(1, 259200));
    p.max_size_mb = 2;
    assert!(p.reached(2097152, 1));
    p.days = 0;
    assert!(!p.valid());
}
