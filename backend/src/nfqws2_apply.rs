use super::*;

const PENDING: &str = "/opt/etc/xkeen/nfqws2-stage/pending-apply.json";

#[derive(serde::Serialize, Deserialize)]
struct Previous {
    mode: String,
    args: String,
    automatic: bool,
}

async fn journal(previous: &Previous) -> Result<(), String> {
    let path = format!("{PENDING}.new");
    let bytes = serde_json::to_vec(previous).map_err(|error| error.to_string())?;
    tokio::fs::write(&path, bytes).await.map_err(|error| error.to_string())?;
    tokio::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).await.map_err(|error| error.to_string())?;
    let file = tokio::fs::OpenOptions::new().write(true).open(&path).await.map_err(|error| error.to_string())?;
    file.sync_all().await.map_err(|error| error.to_string())?;
    tokio::fs::rename(path, PENDING).await.map_err(|error| error.to_string())
}

async fn restore(previous: &Previous) -> Result<(), String> {
    // Restore the files even if stopping the failed candidate reports an error.
    let stopped = run_canary("stop").await;
    write_strategy(&previous.mode, &previous.args, previous.automatic).await?;
    if stopped.is_err() { run_canary("stop").await?; }
    run_canary("start").await?;
    if status_json().await["running"] != true { return Err("Прежняя стратегия записана, но nfqws2 не запустился".into()); }
    let _ = tokio::fs::remove_file(LAST_CHECK).await;
    if let Ok(report) = run_active_probe(active_source(&previous.args), &previous.mode, &previous.args).await {
        let _ = persist_check(&report).await;
    }
    tokio::fs::remove_file(PENDING).await.map_err(|error| error.to_string())
}

// Called under SETTINGS_LOCK. The journal also protects a restart during live verification.
pub(super) async fn recover() -> Result<(), String> {
    let bytes = match tokio::fs::read(PENDING).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    let previous: Previous = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    restore(&previous).await
}

pub(super) async fn apply(mode: &str, args: &str, checked: &Value) -> Result<Value, String> {
    if !healthy_report(checked, mode) { return Err("Найденная стратегия не прошла проверку всех ресурсов".into()); }
    if search::cancelled() { return Err("Подбор остановлен; прежняя стратегия сохранена".into()); }
    if status_json().await["running"] != true {
        return Err("Для применения с проверкой рабочей очереди запустите nfqws2; прежние параметры сохранены".into());
    }
    if Path::new(PENDING).exists() { recover().await?; }
    let previous = Previous {
        mode: profile(),
        args: tokio::fs::read_to_string(CUSTOM).await.unwrap_or_default(),
        automatic: Path::new(AUTO_SELECTION).exists(),
    };
    journal(&previous).await?;
    let verified: Result<Value, String> = async {
        apply_checked(mode, args, true, checked).await?;
        let mut last = Value::Null;
        for attempt in 0..2 {
            // Deliberately not cancellable: never abandon an installed candidate unchecked.
            let report = run_active_probe("preset", mode, args).await?;
            if !healthy_report(&report, mode) { return Err(format!("Рабочая проверка {}/2 не пройдена", attempt + 1)); }
            if search::cancelled() { return Err("Подбор остановлен во время применения".into()); }
            last = report;
            if attempt == 0 { tokio::time::sleep(Duration::from_secs(2)).await; }
        }
        persist_check(&last).await?;
        tokio::fs::remove_file(PENDING).await.map_err(|error| error.to_string())?;
        Ok(last)
    }.await;
    match verified {
        Ok(mut report) => {
            report["applied"] = json!(true);
            report["liveVerified"] = json!(true);
            // A library write failure must not undo an already verified installation.
            if let Err(error) = search::remember(mode, args, &report).await { crate::logger::log("WARN", error); }
            Ok(report)
        }
        Err(error) => match restore(&previous).await {
            Ok(()) => Err(format!("{error}; предыдущая стратегия восстановлена")),
            Err(rollback) => Err(format!("{error}; ошибка отката: {rollback}. Резервные параметры сохранены")),
        },
    }
}
