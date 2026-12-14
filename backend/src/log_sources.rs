use crate::types::{access_log_path, error_log_path};
use std::path::Path;
use std::io::{Read, Seek, SeekFrom};

pub(crate) const WATCH_LOG: &str = "russia-vpn-watch.log";
pub(crate) const WATCH_PATH: &str = "/opt/var/log/russia-vpn-watch.log";

pub(crate) fn sources() -> Vec<(&'static str, String)> {
    vec![
        ("access.log", access_log_path()),
        ("error.log", error_log_path()),
        ("mihomo.log", "/opt/var/log/mihomo/error.log".into()),
        ("csqtt.log", "/opt/etc/csqtt/csqtt.log".into()),
        ("wdtt-plus.log", "/opt/etc/wdtt-plus/wdtt-plus.log".into()),
        ("nfqws2.log", "/opt/etc/xkeen/nfqws2-stage/nfqws2.log".into()),
        (WATCH_LOG, WATCH_PATH.into()),
    ]
}

pub async fn watch_result() -> axum::Json<serde_json::Value> {
    let result = tokio::task::spawn_blocking(|| -> std::io::Result<Vec<String>> {
        let mut file = std::fs::File::open(WATCH_PATH)?;
        let end = file.metadata()?.len();
        let start = end.saturating_sub(128_000);
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        file.take(end - start).read_to_end(&mut bytes)?;
        let tail = String::from_utf8_lossy(&bytes);
        let lines = tail.lines().skip(usize::from(start != 0)).collect::<Vec<_>>();
        let epoch = lines.iter().rev().find_map(|line| {
            let (epoch, _) = line.split_once(' ')?;
            epoch.parse::<u64>().ok().map(|_| epoch)
        });
        let Some(epoch) = epoch else { return Ok(Vec::new()); };
        Ok(lines.into_iter()
            .filter(|line| line.split_once(' ').is_some_and(|(first, _)| first == epoch))
            .map(str::to_owned)
            .collect())
    }).await;
    axum::Json(match result {
        Ok(Ok(lines)) => serde_json::json!({"lines": lines}),
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::NotFound =>
            serde_json::json!({"lines": []}),
        _ => serde_json::json!({"error": "Не удалось прочитать журнал проверок"}),
    })
}

pub(crate) fn resolve(name: &str) -> Option<String> {
    sources().into_iter().find(|(id, _)| *id == name).map(|(_, path)| path)
}

pub(crate) fn available() -> Vec<&'static str> {
    sources().into_iter().filter(|(id, path)| matches!(*id, "access.log" | "error.log") || Path::new(path).is_file())
        .map(|(id, _)| id).collect()
}
