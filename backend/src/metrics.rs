use axum::Json;
use serde_json::{Value, json};
use std::{collections::HashMap, fs, time::Duration};

fn stat(line: &str) -> Option<(u64, u64, u64)> {
    let f: Vec<_> = line.rsplit_once(") ")?.1.split_whitespace().collect();
    let value = |i: usize| f.get(i)?.parse::<u64>().ok();
    Some((value(11)? + value(12)?, value(19)?, value(21)?))
}
fn sample() -> HashMap<(String, u64), (String, u64, u64)> {
    let mut result = HashMap::new();
    for dir in fs::read_dir("/proc").into_iter().flatten().flatten() {
        let pid = dir.file_name().to_string_lossy().to_string();
        if pid.parse::<u32>().is_err() {
            continue;
        }
        let Ok(line) = fs::read_to_string(dir.path().join("stat")) else {
            continue;
        };
        let Some(name) = line.split_once('(').and_then(|(_, s)| s.split_once(')')).map(|x| x.0) else {
            continue;
        };
        if matches!(name, "xray" | "mihomo")
            && let Some((ticks, start, rss)) = stat(&line)
        {
            result.insert((pid, start), (name.to_owned(), ticks, rss));
        }
    }
    result
}
fn collect() -> Value {
    let hz = unsafe { nix::libc::sysconf(nix::libc::_SC_CLK_TCK) };
    let page = unsafe { nix::libc::sysconf(nix::libc::_SC_PAGESIZE) };
    if hz <= 0 || page <= 0 {
        return json!({});
    }
    let old = sample();
    let t = std::time::Instant::now();
    std::thread::sleep(Duration::from_millis(250));
    let new = sample();
    let elapsed = t.elapsed().as_secs_f64();
    let up = fs::read_to_string("/proc/uptime")
        .ok()
        .and_then(|s| s.split_whitespace().next()?.parse::<f64>().ok())
        .unwrap_or_default();
    let mut out = json!({});
    for core in ["xray", "mihomo"] {
        let mut memory = 0;
        let mut ticks = 0;
        let mut age = 0;
        let mut found = false;
        for (key, (name, cpu, rss)) in &new {
            if name != core {
                continue;
            }
            found = true;
            memory += rss * page as u64;
            age = age.max((up - key.1 as f64 / hz as f64) as u64);
            if let Some((_, prev, _)) = old.get(key) {
                ticks += cpu.saturating_sub(*prev)
            }
        }
        if found {
            out[core] = json!({"memoryBytes":memory,"uptimeSeconds":age,"cpuPercent":(1000.*ticks as f64/hz as f64/elapsed).round()/10.});
        }
    }
    out
}

pub async fn get() -> Json<Value> {
    type Reading = (std::time::Instant, Value);
    static CACHE: tokio::sync::Mutex<Option<Reading>> = tokio::sync::Mutex::const_new(None);
    let mut slot = CACHE.lock().await;
    if let Some((t, result)) = slot.as_ref()
        && t.elapsed() < Duration::from_secs(2)
    {
        return Json(result.clone());
    }
    let Ok(data) = tokio::task::spawn_blocking(collect).await else {
        return Json(json!({"success":false,"coreMetrics":{}}));
    };
    let result = json!({"success":true,"coreMetrics":data});
    *slot = Some((std::time::Instant::now(), result.clone()));
    Json(result)
}
#[test]
fn parses_linux_stat() {
    assert_eq!(
        stat("32 (a b) S 1 2 3 4 5 6 7 8 9 10 14 15 0 0 0 0 0 0 22 23 24"),
        Some((29, 22, 24))
    );
    assert_eq!(stat("gone"), None);
}
