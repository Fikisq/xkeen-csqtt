use axum::Json;
use serde_json::{Value, json};
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Copy)]
struct CpuSample {
    total: u64,
    idle: u64,
}

static LAST_CPU_SAMPLE: OnceLock<Mutex<Option<CpuSample>>> = OnceLock::new();

fn read_cpu_stat() -> Option<(CpuSample, usize)> {
    let raw = std::fs::read_to_string("/proc/stat").ok()?;
    let mut sample: Option<CpuSample> = None;
    let mut cores = 0usize;

    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("cpu ") {
            let nums: Vec<u64> = rest
                .split_whitespace()
                .filter_map(|part| part.parse::<u64>().ok())
                .collect();
            if nums.len() >= 4 {
                let total: u64 = nums.iter().copied().sum();
                let idle = nums[3].saturating_add(nums.get(4).copied().unwrap_or(0));
                sample = Some(CpuSample { total, idle });
            }
        } else if line.starts_with("cpu") {
            let suffix = &line[3..];
            if suffix.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                cores += 1;
            }
        }
    }

    sample.map(|s| (s, cores.max(1)))
}

fn read_load_avg() -> Vec<f64> {
    std::fs::read_to_string("/proc/loadavg")
        .ok()
        .map(|raw| {
            raw.split_whitespace()
                .take(3)
                .filter_map(|part| part.parse::<f64>().ok())
                .map(|v| (v * 100.0).round() / 100.0)
                .collect()
        })
        .unwrap_or_default()
}

fn read_uptime_seconds() -> Option<u64> {
    let raw = std::fs::read_to_string("/proc/uptime").ok()?;
    let first = raw.split_whitespace().next()?;
    let secs = first.parse::<f64>().ok()?;
    if secs.is_finite() && secs >= 0.0 {
        Some(secs.floor() as u64)
    } else {
        None
    }
}

fn read_memory() -> Option<(u64, u64, u64, u8)> {
    let raw = std::fs::read_to_string("/proc/meminfo").ok()?;
    let mut total_kb: Option<u64> = None;
    let mut available_kb: Option<u64> = None;
    let mut free_kb: u64 = 0;
    let mut buffers_kb: u64 = 0;
    let mut cached_kb: u64 = 0;

    for line in raw.lines() {
        let mut parts = line.split_whitespace();
        let Some(key) = parts.next() else { continue };
        let Some(val) = parts.next().and_then(|v| v.parse::<u64>().ok()) else { continue };
        match key {
            "MemTotal:" => total_kb = Some(val),
            "MemAvailable:" => available_kb = Some(val),
            "MemFree:" => free_kb = val,
            "Buffers:" => buffers_kb = val,
            "Cached:" => cached_kb = val,
            _ => {}
        }
    }

    let total_kb = total_kb?;
    if total_kb == 0 {
        return None;
    }
    let avail_kb = available_kb
        .unwrap_or_else(|| free_kb.saturating_add(buffers_kb).saturating_add(cached_kb))
        .min(total_kb);
    let used_kb = total_kb.saturating_sub(avail_kb);
    let usage_percent = ((used_kb as f64 / total_kb as f64) * 100.0).round().clamp(0.0, 100.0) as u8;

    Some((
        total_kb.saturating_mul(1024),
        used_kb.saturating_mul(1024),
        avail_kb.saturating_mul(1024),
        usage_percent,
    ))
}

fn read_disk() -> Option<(String, u64, u64, u64, u8)> {
    for mount in ["/opt", "/overlay", "/"] {
        if let Ok(stat) = nix::sys::statvfs::statvfs(mount) {
            let block_size = stat.fragment_size() as u64;
            let total = (stat.blocks() as u64).saturating_mul(block_size);
            if total == 0 {
                continue;
            }
            let free = (stat.blocks_available() as u64).saturating_mul(block_size);
            let used = total.saturating_sub(free);
            let usage_percent = ((used as f64 / total as f64) * 100.0).round().clamp(0.0, 100.0) as u8;
            return Some((mount.to_string(), total, used, free, usage_percent));
        }
    }
    None
}

async fn sample_cpu_usage() -> (u8, usize) {
    let lock = LAST_CPU_SAMPLE.get_or_init(|| Mutex::new(None));
    let prev = lock.lock().ok().and_then(|guard| *guard);

    let first = match read_cpu_stat() {
        Some(v) => v,
        None => return (0, 1),
    };

    let (before, after, cores) = if let Some(prev_sample) = prev {
        (prev_sample, first.0, first.1)
    } else {
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        match read_cpu_stat() {
            Some(second) => (first.0, second.0, second.1),
            None => (first.0, first.0, first.1),
        }
    };

    if let Ok(mut guard) = lock.lock() {
        *guard = Some(after);
    }

    let delta_total = after.total.saturating_sub(before.total);
    let delta_idle = after.idle.saturating_sub(before.idle);
    let pct = if delta_total == 0 {
        0
    } else {
        let busy = delta_total.saturating_sub(delta_idle);
        ((busy as f64 / delta_total as f64) * 100.0).round().clamp(0.0, 100.0) as u8
    };

    (pct, cores)
}

pub async fn get_resources() -> Json<Value> {
    let (cpu_pct, cores) = sample_cpu_usage().await;
    let load_avg = read_load_avg();
    let uptime_seconds = read_uptime_seconds();
    let memory = read_memory();
    let disk = read_disk();

    let mut payload = json!({
        "success": true,
        "cpu": {
            "usagePercent": cpu_pct,
            "cores": cores,
            "loadAvg": load_avg,
        }
    });

    if let Some((total, used, free, pct)) = memory {
        payload["memory"] = json!({
            "totalBytes": total,
            "usedBytes": used,
            "freeBytes": free,
            "usagePercent": pct,
        });
    }

    if let Some((mount, total, used, free, pct)) = disk {
        payload["disk"] = json!({
            "mount": mount,
            "totalBytes": total,
            "usedBytes": used,
            "freeBytes": free,
            "usagePercent": pct,
        });
    }

    if let Some(uptime) = uptime_seconds {
        payload["uptimeSeconds"] = json!(uptime);
    }

    Json(payload)
}
