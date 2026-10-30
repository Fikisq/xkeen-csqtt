use axum::response::Json;
use axum::extract::State;
use crate::types::AppState;
use serde_json::{Value, json};
use std::path::Path;
use std::io::{Read, Seek, SeekFrom};
use serde::Deserialize;
use std::sync::{OnceLock, atomic::{AtomicU64, Ordering}};
use tokio::sync::Semaphore;
use tokio::io::AsyncWriteExt;
use std::time::Duration;

const CONFIG: &str = "/opt/etc/csqtt/csqtt.conf";
const VK_TOKEN: &str = "/opt/etc/csqtt/vk_token";
#[path = "csqtt_profiles.rs"]
mod profiles;
static TURN_PING_GATE: Semaphore = Semaphore::const_new(1);

async fn apk_client() -> bool {
    tokio::fs::read_to_string("/opt/etc/csqtt/client-version").await
        .map(|version| matches!(version.trim(), "2.5.0-apk-router" | "2.5.3-apk-router")).unwrap_or(false)
}

async fn client_253() -> bool {
    tokio::fs::read_to_string("/opt/etc/csqtt/client-version").await
        .is_ok_and(|v| v.trim() == "2.5.3-apk-router")
}

pub async fn turn_ping() -> Json<Value> {
    if !apk_client().await {
        return Json(json!({"success": false, "error": "Выбор серверов TURN доступен в CSQTTR 2.5.x"}));
    }
    let Ok(_permit) = TURN_PING_GATE.try_acquire() else {
        return Json(json!({"success": false, "error": "Замер TURN уже выполняется"}));
    };
    let presets: Value = serde_json::from_str(include_str!("csqtt_turn_presets.json")).unwrap_or(json!([]));
    let mut results = Vec::new();
    for preset in presets.as_array().into_iter().flatten() {
        let mut pending = tokio::task::JoinSet::new();
        let mut samples = Vec::new();
        let mut addresses = preset["ips"].as_array().into_iter().flatten().filter_map(Value::as_str);
        loop {
            while pending.len() < 12 {
                let Some(ip) = addresses.next() else { break };
                let ip = ip.to_owned();
                pending.spawn(async move {
                    let measured = tokio::time::timeout(Duration::from_millis(600), async {
                        let socket = tokio::net::UdpSocket::bind("0.0.0.0:0").await.ok()?;
                        socket.connect(format!("{ip}:19302")).await.ok()?;
                        let mut request = [0u8; 20];
                        request[..8].copy_from_slice(&[0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]);
                        request[8..].copy_from_slice(&uuid::Uuid::new_v4().as_bytes()[..12]);
                        let start = std::time::Instant::now();
                        socket.send(&request).await.ok()?;
                        let mut response = [0u8; 512];
                        loop {
                            let n = socket.recv(&mut response).await.ok()?;
                            if n >= 20 && response[..2] == [1, 1] && response[4..20] == request[4..20] {
                                return Some(start.elapsed().as_secs_f64() * 1000.0);
                            }
                        }
                    }).await.ok().flatten();
                    (ip, measured)
                });
            }
            let Some(result) = pending.join_next().await else { break };
            if let Ok((ip, Some(ms))) = result { samples.push((ip, ms)); }
        }
        samples.sort_by(|a, b| a.1.total_cmp(&b.1));
        let average = if samples.is_empty() { None } else { Some(samples.iter().map(|v| v.1).sum::<f64>() / samples.len() as f64) };
        results.push(json!({"id": preset["id"], "title": preset["title"], "total": preset["ips"].as_array().map_or(0, Vec::len), "answered": samples.len(), "minMs": samples.first().map(|v| v.1), "avgMs": average, "bestIp": samples.first().map(|v| &v.0)}));
    }
    Json(json!({"success": true, "results": results}))
}
pub(super) static CSQTT_GATE: OnceLock<Semaphore> = OnceLock::new();

fn vk_api_notice(running: bool) -> Option<&'static str> {
    if Path::new("/opt/etc/csqtt/vk_api_calls.uncertain").exists() {
        Some("Результат создания звонка VK неизвестен. Auto API заблокирован до проверки незавершённых звонков.")
    } else if Path::new("/opt/etc/csqtt/vk_api_calls.lock").exists() {
        Some("Выполняется операция VK API. Если сообщение не исчезает после остановки, требуется проверка сервиса.")
    } else if ["/opt/etc/csqtt/vk_api_calls.stale", "/opt/etc/csqtt/vk_api_calls"].iter()
        .enumerate().any(|(index, path)| (index == 0 || !running)
            && std::fs::metadata(path).is_ok_and(|m| m.len() > 0)) {
        Some("Завершение звонков VK не подтверждено. Нажмите «Остановить» для повторной очистки.")
    } else { None }
}

fn vk_account_notice() -> Option<String> {
    use sha2::{Digest, Sha256};
    let config = std::fs::read_to_string(CONFIG).ok()?;
    if value(&config, "VK_HASH_MODE").as_deref() != Some("auto_js") { return None; }
    let pause: Value = serde_json::from_slice(&std::fs::read("/opt/etc/csqtt/vk-account-pause.json").ok()?).ok()?;
    let token = std::fs::read_to_string(VK_TOKEN).ok()?;
    let account = format!("{:x}", Sha256::digest(token.trim().as_bytes()));
    if pause["account"].as_str() != Some(account.as_str()) { return None; }
    let reason = pause["reason"].as_str().unwrap_or("Ограничение VK").chars().take(128).collect::<String>();
    if pause["manual"].as_bool() == Some(true) {
        return Some(format!("Auto VK приостановлен: {reason}. Остановите клиент и повторно войдите в VK."));
    }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    let remaining = pause["until"].as_u64()?.saturating_sub(now);
    (remaining > 0).then(|| format!("Запросы Auto VK приостановлены: {reason}. Осталось {} мин.", remaining.div_ceil(60)))
}

async fn write_private(path: &str, value: &[u8]) -> std::io::Result<()> {
    static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);
    let temp = format!("{path}.tmp.{}.{}", std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed));
    let result = async {
        let mut file = tokio::fs::OpenOptions::new().write(true).create_new(true)
            .mode(0o600).open(&temp).await?;
        file.write_all(value).await?;
        file.sync_all().await?;
        drop(file);
        tokio::fs::rename(&temp, path).await
    }.await;
    if result.is_err() { let _ = tokio::fs::remove_file(&temp).await; }
    result
}

fn value(content: &str, key: &str) -> Option<String> {
    profiles::value(content, key)
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn number(content: &str, key: &str) -> Option<u32> {
    content.lines().find_map(|line| {
        let value = line.strip_prefix(&format!("{key}="))?;
        value.trim().trim_matches('"').trim_matches('\'').parse().ok()
    })
}

pub async fn settings() -> Json<Value> {
    match tokio::fs::read_to_string(CONFIG).await {
        Ok(content) => {
          let store = match profiles::load(&content) {
              Ok(store) => store,
              Err(error) => return Json(json!({"success": false, "error": error})),
          };
          let mut response = json!({
            "success": true,
            "hashes": number(&content, "HASHES"),
            "workers": number(&content, "WORKERS"),
            "peer": value(&content, "PEER"),
            "deviceId": value(&content, "DEVICE_ID"),
            "fingerprint": value(&content, "FINGERPRINT").unwrap_or_else(|| "firefox".into()).to_ascii_lowercase(),
            "hashMode": value(&content, "VK_HASH_MODE").unwrap_or_else(|| "auto_js".into()),
            "obfs": value(&content, "OBFS").unwrap_or_else(|| "audio".into()),
            "srtpMode": value(&content, "SRTP_MODE").unwrap_or_else(|| "auto".into()),
            "turnTransport": value(&content, "TURN_TRANSPORT").unwrap_or_else(|| "udp".into()),
            "turnSubnet": value(&content, "TURN_SUBNET").unwrap_or_default(),
            "turnIpLimit": number(&content, "TURN_IP_LIMIT").unwrap_or(8),
            "customTurnIps": value(&content, "CUSTOM_TURN_IPS").unwrap_or_default(),
            "turnPresets": serde_json::from_str::<Value>(include_str!("csqtt_turn_presets.json")).unwrap_or(json!([])),
            "hasPassword": value(&content, "PASSWORD").is_some_and(|v| !v.is_empty()),
            "hasVkToken": tokio::fs::metadata(VK_TOKEN).await.is_ok_and(|m| m.len() > 0),
            "hasManualHashes": value(&content, "VK_HASHES").is_some_and(|v| !v.is_empty()),
            "clientVersion": tokio::fs::read_to_string("/opt/etc/csqtt/client-version").await.ok().map(|v| v.trim().to_string()).unwrap_or_else(|| "2.0".into()),
          });
          response.as_object_mut().unwrap().extend(profiles::metadata(&store).as_object().unwrap().clone());
          if !apk_client().await {
              for key in ["turnSubnet", "turnIpLimit", "customTurnIps", "turnPresets"] {
                  response.as_object_mut().unwrap().remove(key);
              }
          }
          Json(response)
        },
        Err(_) => Json(json!({ "success": false, "error": "Конфигурация CSQTT не найдена" })),
    }
}

#[derive(Deserialize)]
pub struct SettingsRequest {
    hashes: u32,
    workers: u32,
    peer: Option<String>,
    password: Option<String>,
    fingerprint: Option<String>,
    #[serde(rename = "vkToken")]
    vk_token: Option<String>,
    #[serde(rename = "hashMode")]
    hash_mode: Option<String>,
    obfs: Option<String>,
    #[serde(rename = "srtpMode")]
    srtp_mode: Option<String>,
    profiles: Option<Vec<profiles::ProfileInput>>,
    #[serde(rename = "activeProfileId")]
    active_profile_id: Option<String>,
    #[serde(rename = "turnTransport")]
    turn_transport: Option<String>,
    #[serde(rename = "turnSubnet")]
    turn_subnet: Option<String>,
    #[serde(rename = "turnIpLimit")]
    turn_ip_limit: Option<u32>,
    #[serde(rename = "customTurnIps")]
    custom_turn_ips: Option<String>,
    #[serde(rename = "manualHashes")]
    manual_hashes: Option<String>,
}

pub async fn save_settings(State(_state): State<AppState>, Json(request): Json<SettingsRequest>) -> Json<Value> {
    let gate = CSQTT_GATE.get_or_init(|| Semaphore::new(1));
    let Ok(_permit) = gate.try_acquire() else {
        return Json(json!({ "success": false, "error": "Сохранение CSQTT уже выполняется" }));
    };
    let apk_client = apk_client().await;
    let client_253 = client_253().await;
    if !apk_client && (request.turn_subnet.is_some() || request.turn_ip_limit.is_some() || request.custom_turn_ips.is_some()) {
        return Json(json!({"success": false, "error": "Параметры выбора TURN не поддерживаются в CSQTT 2.1.9. Обновите страницу"}));
    }
    let workers_valid = if apk_client { (3..=if client_253 { 100 } else { 99 }).contains(&request.workers) }
        else { (9..=126).contains(&request.workers) && request.workers % 9 == 0 };
    if !(1..=6).contains(&request.hashes) || !workers_valid {
        let error = if apk_client { "Допустимо 1–6 хешей и 3–100 потоков (до 99 в 2.5.0)" }
            else { "Допустимо 1–6 хешей и 9–126 потоков с шагом 9" };
        return Json(json!({ "success": false, "error": error }));
    }
    let hash_mode = request.hash_mode.as_deref().unwrap_or("auto_js");
    let obfs = if client_253 { "unified" } else { request.obfs.as_deref().unwrap_or("audio") };
    let turn_transport = request.turn_transport.as_deref().unwrap_or("udp");
    if !matches!(hash_mode, "manual" | "auto_api" | "auto_js")
        || !matches!(obfs, "audio" | "video" | "unified")
        || !matches!(turn_transport, "udp" | "tcp_tls") {
        return Json(json!({ "success": false, "error": "Недопустимый режим CSQTT" }));
    }
    let Ok(content) = tokio::fs::read_to_string(CONFIG).await else {
        return Json(json!({ "success": false, "error": "Конфигурация CSQTT не найдена" }));
    };
    let srtp_mode = request.srtp_mode.clone().or_else(|| value(&content, "SRTP_MODE")).unwrap_or_else(|| "auto".into());
    if !matches!(srtp_mode.as_str(), "auto" | "dtls-srtp" | "wrap-srtp")
        || (!client_253 && request.srtp_mode.is_some()) {
        return Json(json!({"success": false, "error": "Режим SRTP доступен в клиенте CSQTTR 2.5.3"}));
    }
    let fingerprint = request.fingerprint.clone().or_else(|| value(&content, "FINGERPRINT"))
        .unwrap_or_else(|| "firefox".into()).trim().to_ascii_lowercase();
    if !matches!(fingerprint.as_str(), "chrome" | "firefox" | "safari" | "edge" | "opera") {
        return Json(json!({ "success": false, "error": "Выберите поддерживаемый отпечаток браузера" }));
    }
    if number(&content, "HASHES").is_none() || number(&content, "WORKERS").is_none() {
        return Json(json!({ "success": false, "error": "В конфигурации CSQTT нет параметров HASHES/WORKERS" }));
    }
    let turn_subnet = if apk_client { request.turn_subnet.as_deref().map(str::to_owned)
        .unwrap_or_else(|| value(&content, "TURN_SUBNET").unwrap_or_default()) } else { String::new() };
    let turn_ip_limit = if apk_client { request.turn_ip_limit.unwrap_or_else(|| number(&content, "TURN_IP_LIMIT").unwrap_or(8)) } else { 8 };
    if !(1..=256).contains(&turn_ip_limit) {
        return Json(json!({ "success": false, "error": "Количество IP TURN должно быть от 1 до 256" }));
    }
    let presets: Value = serde_json::from_str(include_str!("csqtt_turn_presets.json")).unwrap_or(json!([]));
    let custom_turn_ips = if turn_subnet.is_empty() {
        String::new()
    } else if turn_subnet == "custom" {
        request.custom_turn_ips.clone().unwrap_or_else(|| value(&content, "CUSTOM_TURN_IPS").unwrap_or_default())
    } else if let Some(preset) = presets.as_array().and_then(|items| items.iter().find(|p| p["id"].as_str() == Some(turn_subnet.as_str()))) {
        preset["ips"].as_array().map(|ips| ips.iter().take(turn_ip_limit as usize).filter_map(Value::as_str).collect::<Vec<_>>().join(",")).unwrap_or_default()
    } else {
        return Json(json!({ "success": false, "error": "Неизвестный набор VK TURN" }));
    };
    let mut parsed_turn_ips = Vec::new();
    if custom_turn_ips.len() > 8192 {
        return Json(json!({ "success": false, "error": "Слишком длинный список IP TURN" }));
    }
    for part in custom_turn_ips.split(|c: char| c == ',' || c == ';' || c.is_whitespace()).filter(|s| !s.is_empty()) {
        let Ok(ip) = part.parse::<std::net::IpAddr>() else {
            return Json(json!({ "success": false, "error": "Для TURN укажите IP-адреса без портов и CIDR" }));
        };
        if ip.is_unspecified() || ip.is_multicast() || ip.is_loopback() {
            return Json(json!({ "success": false, "error": "Недопустимый адрес TURN" }));
        }
        if !parsed_turn_ips.contains(&ip) { parsed_turn_ips.push(ip); }
    }
    if parsed_turn_ips.len() > 256 || (!turn_subnet.is_empty() && parsed_turn_ips.is_empty()) {
        return Json(json!({ "success": false, "error": "Укажите от 1 до 256 адресов TURN" }));
    }
    if !parsed_turn_ips.is_empty() && turn_transport != "udp" {
        return Json(json!({ "success": false, "error": "Выбор IP TURN доступен для транспорта UDP" }));
    }
    parsed_turn_ips.truncate(turn_ip_limit as usize);
    let custom_turn_ips = parsed_turn_ips.iter().map(ToString::to_string).collect::<Vec<_>>().join(",");
    let bootstrap_dns = String::from("system");
    let peer = request.peer.as_deref().unwrap_or("").trim();
    if !peer.is_empty() {
        let Some((host, port)) = peer.rsplit_once(':') else {
            return Json(json!({ "success": false, "error": "Адрес CSQTT должен иметь вид сервер:порт" }));
        };
        if host.is_empty() || host.len() > 253 || !host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '[' | ']' | ':'))
            || port.parse::<u16>().ok().filter(|p| *p > 0).is_none() {
            return Json(json!({ "success": false, "error": "Недопустимый адрес или порт CSQTT" }));
        }
    }
    let password = request.password.as_deref().unwrap_or("");
    if password.len() > 512 || password.chars().any(|c| c == '\n' || c == '\r' || c == '\0') {
        return Json(json!({ "success": false, "error": "Недопустимый пароль CSQTT" }));
    }
    let profile_store = match profiles::update(&content, request.profiles.as_deref(), request.active_profile_id.as_deref(), peer, password) {
        Ok(store) => store,
        Err(error) => return Json(json!({"success": false, "error": error})),
    };
    let token = request.vk_token.as_deref().unwrap_or("").trim();
    if !token.is_empty() && (starter_running() || vk_api_notice(false).is_some()) {
        return Json(json!({ "success": false, "error": "Сначала остановите CSQTT и завершите звонки со старым токеном. Замена токена сейчас заблокирована." }));
    }
    if token.len() > 4096 || (!token.is_empty() && !token.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))) {
        return Json(json!({ "success": false, "error": "Вставьте только значение access_token" }));
    }
    if hash_mode != "manual" && token.is_empty() && !tokio::fs::metadata(VK_TOKEN).await.is_ok_and(|m| m.len() > 0) {
        return Json(json!({ "success": false, "error": "Для автоматического режима нужен VK access_token" }));
    }
    let input_hashes = request.manual_hashes.as_deref().unwrap_or("").trim();
    if input_hashes.len() > 4096 { return Json(json!({ "success": false, "error": "Слишком длинный список хешей VK" })); }
    let parsed_hashes: Vec<_> = input_hashes.split([',', '\n', '\r']).map(str::trim).filter(|part| !part.is_empty()).collect();
    if parsed_hashes.len() > 6 || parsed_hashes.iter().any(|hash| hash.chars().any(|c| c.is_whitespace() || c == '\'' || c == '\0')) {
        return Json(json!({ "success": false, "error": "Укажите не более 6 ссылок или хешей VK" }));
    }
    let manual_hashes = if parsed_hashes.is_empty() { value(&content, "VK_HASHES").unwrap_or_default() }
        else { parsed_hashes.join(",") };
    if hash_mode == "manual" && manual_hashes.is_empty() {
        return Json(json!({ "success": false, "error": "Для ручного режима добавьте ссылку или хеш VK" }));
    }
    if (value(&content, "PEER").is_none() && !peer.is_empty()) || (value(&content, "PASSWORD").is_none() && !password.is_empty()) {
        return Json(json!({ "success": false, "error": "В конфигурации CSQTT отсутствуют поля PEER/PASSWORD" }));
    }
    let mut updated = content.lines().map(|line| {
        if line.starts_with("HASHES=") { format!("HASHES=\"{}\"", request.hashes) }
        else if line.starts_with("WORKERS=") { format!("WORKERS=\"{}\"", request.workers) }
        else if line.starts_with("FINGERPRINT=") { format!("FINGERPRINT={}", shell_quote(&fingerprint)) }
        else if line.starts_with("PEER=") && !peer.is_empty() { format!("PEER={}", shell_quote(peer)) }
        else if line.starts_with("PASSWORD=") && !password.is_empty() { format!("PASSWORD={}", shell_quote(password)) }
        else if line.starts_with("VK_MODE=") { format!("VK_MODE=\"{hash_mode}\"") }
        else if line.starts_with("VK_HASH_MODE=") { format!("VK_HASH_MODE=\"{hash_mode}\"") }
        else if line.starts_with("VK_AUTH_MODE=") { format!("VK_AUTH_MODE=\"{}\"", if hash_mode == "auto_js" { "auto_js" } else { "vkcalls" }) }
        else if line.starts_with("OBFS=") { format!("OBFS=\"{obfs}\"") }
        else if line.starts_with("TURN_TRANSPORT=") { format!("TURN_TRANSPORT=\"{turn_transport}\"") }
        else if line.starts_with("VK_HASHES=") { format!("VK_HASHES={}", shell_quote(&manual_hashes)) }
        else { line.to_string() }
    }).collect::<Vec<_>>().join("\n") + "\n";
    if !content.lines().any(|line| line.starts_with("VK_HASHES=")) {
        updated.push_str(&format!("VK_HASHES={}\n", shell_quote(&manual_hashes)));
    }
    if !content.lines().any(|line| line.starts_with("FINGERPRINT=")) {
        updated.push_str(&format!("FINGERPRINT={}\n", shell_quote(&fingerprint)));
    }
    for (key, val) in [("TURN_SUBNET", turn_subnet), ("TURN_IP_LIMIT", turn_ip_limit.to_string()), ("CUSTOM_TURN_IPS", custom_turn_ips), ("BOOTSTRAP_DNS", bootstrap_dns)] {
        let prefix = format!("{key}=");
        updated = updated.lines().filter(|line| !line.starts_with(&prefix)).collect::<Vec<_>>().join("\n") + "\n";
        if apk_client { updated.push_str(&format!("{key}={}\n", shell_quote(&val))); }
    }
    if client_253 {
        updated = updated.lines().filter(|line| !line.starts_with("SRTP_MODE=")).collect::<Vec<_>>().join("\n") + "\n";
        updated.push_str(&format!("SRTP_MODE={}\n", shell_quote(&srtp_mode)));
        if !updated.lines().any(|line| line.starts_with("OBFS=")) { updated.push_str("OBFS='unified'\n"); }
    }
    updated = match profiles::persist(&updated, &profile_store) {
        Ok(updated) => updated,
        Err(error) => return Json(json!({"success": false, "error": error})),
    };
    let backup = format!("{CONFIG}.codex-prev");
    if write_private(&backup, content.as_bytes()).await.is_err() {
        return Json(json!({ "success": false, "error": "Не удалось создать резервную копию CSQTT" }));
    }
    if let Err(error) = write_private(CONFIG, updated.as_bytes()).await {
        return Json(json!({ "success": false, "error": format!("Не удалось сохранить CSQTT: {error}") }));
    }
    if !token.is_empty() {
        let token_backup = format!("{VK_TOKEN}.codex-prev");
        if let Ok(previous) = tokio::fs::read(VK_TOKEN).await {
            if write_private(&token_backup, &previous).await.is_err() {
                _ = write_private(CONFIG, content.as_bytes()).await;
                return Json(json!({ "success": false, "error": "Не удалось сохранить резервную копию VK-токена" }));
            }
        }
        if write_private(VK_TOKEN, token.as_bytes()).await.is_err() {
            _ = write_private(CONFIG, content.as_bytes()).await;
            return Json(json!({ "success": false, "error": "Не удалось сохранить VK-токен" }));
        }
    }
    Json(json!({ "success": true, "restartRequired": true }))
}

pub async fn restart() -> Json<Value> {
    control(Json(ControlRequest { action: "restart".into() })).await
}

#[derive(Deserialize)]
pub struct ControlRequest {
    pub(crate) action: String,
}

pub async fn control(Json(request): Json<ControlRequest>) -> Json<Value> {
    let gate = CSQTT_GATE.get_or_init(|| Semaphore::new(1));
    let Ok(_permit) = gate.try_acquire() else {
        return Json(json!({ "success": false, "error": "Управление CSQTT уже выполняется" }));
    };
    if !matches!(request.action.as_str(), "start" | "stop" | "restart") {
        return Json(json!({ "success": false, "error": "Недопустимое действие CSQTT" }));
    }
    if !Path::new("/opt/etc/init.d/S99csqtt").is_file() {
        return Json(json!({ "success": false, "error": "Сервис CSQTT не установлен" }));
    }
    let mut hash_mode = String::from("auto_js");
    if request.action != "stop" {
        if let Ok(content) = tokio::fs::read_to_string(CONFIG).await {
            hash_mode = value(&content, "VK_HASH_MODE").unwrap_or_else(|| "auto_js".into());
            if hash_mode == "manual" && value(&content, "VK_HASHES").is_none_or(|v| v.is_empty()) {
                return Json(json!({ "success": false, "error": "Для ручного режима не сохранены хеши VK" }));
            }
            if hash_mode != "manual" && !tokio::fs::metadata(VK_TOKEN).await.is_ok_and(|m| m.len() > 0) {
                return Json(json!({ "success": false, "error": "Для автоматического режима не сохранён VK-токен" }));
            }
        }
    }
    crate::csqtt_health::user_action(&request.action);
    let result = tokio::time::timeout(Duration::from_secs(420),
        tokio::process::Command::new("/opt/etc/init.d/S99csqtt")
            .arg(&request.action).kill_on_drop(true).output()).await;
    match result {
        Ok(Ok(result)) if result.status.success() => {
            if request.action != "stop" {
                let attempts = if hash_mode == "auto_api" { 2 } else { 8 };
                for _ in 0..attempts {
                    if client_running() { break }
                    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                }
                if hash_mode == "auto_api" && !client_running() && starter_running() {
                    return Json(json!({ "success": true, "starting": true }));
                }
                if !client_running() {
                    return Json(json!({ "success": false, "error": last_diagnostic().map(|(message, _)| message).unwrap_or("CSQTT завершился сразу после запуска. Проверьте журнал клиента.") }));
                }
            }
            Json(json!({ "success": true }))
        },
        Ok(Ok(result)) => Json(json!({ "success": false, "error": String::from_utf8_lossy(&result.stderr).trim() })),
        Ok(Err(error)) => Json(json!({ "success": false, "error": format!("Ошибка управления CSQTT: {error}") })),
        Err(_) => Json(json!({ "success": false, "error": "Управление CSQTT превысило 7 минут; проверьте состояние сервиса" })),
    }
}

pub(crate) fn starter_running() -> bool {
    let pid = std::fs::read_to_string("/var/run/csqtt.pid").ok()
        .and_then(|text| text.trim().parse::<u32>().ok());
    pid.is_some_and(|pid| {
        std::fs::read(format!("/proc/{pid}/cmdline")).is_ok_and(|command| {
            command.split(|byte| *byte == 0).any(|arg| {
                arg.ends_with(b"/csqtt-client") || arg.ends_with(b"/csqtt-run.sh")
                    || arg.ends_with(b"/csqtt-run-219.sh")
                    || arg.ends_with(b"/csqtt-run-250.sh")
                    || arg.ends_with(b"/csqtt-run-253.sh")
            })
        })
    })
}

fn client_running() -> bool {
    client_identity().is_some()
}

pub(super) fn client_identity() -> Option<String> {
    std::fs::read_dir("/proc")
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().parse::<u32>().is_ok())
        .find_map(|entry| {
            if !std::fs::read_to_string(entry.path().join("comm")).is_ok_and(|name| name.trim() == "csqtt-client") { return None; }
            let stat = std::fs::read_to_string(entry.path().join("stat")).ok()?;
            let start = stat.rsplit_once(") ")?.1.split_whitespace().nth(19)?;
            Some(format!("{}:{start}", entry.file_name().to_string_lossy()))
        })
}

pub(super) fn recovery_blocker() -> Option<&'static str> {
    if last_diagnostic().is_some_and(|(_, rejected)| rejected) {
        Some("Сервер отклонил доступ CSQTT. Проверьте пароль, привязку устройства и совместимость; автоматический перезапуск отключён")
    } else if vk_account_notice().is_some() || vk_api_notice(client_running()).is_some() {
        Some("Ограничение VK или незавершённая операция VK: автоматический перезапуск приостановлен")
    } else if captcha_state().is_some() {
        Some("Требуется прохождение капчи VK; автоматический перезапуск приостановлен")
    } else { None }
}

fn last_diagnostic() -> Option<(&'static str, bool)> {
    let mut file = std::fs::File::open("/opt/etc/csqtt/csqtt.log").ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(16384))).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    diagnostic_from_log(&String::from_utf8_lossy(&bytes))
}

fn diagnostic_from_log(log: &str) -> Option<(&'static str, bool)> {
    for line in log.lines().rev() {
        // Do not carry a previous launch's rejection into a new connection.
        if line.contains("[CSQTT_START]") || line.contains("[READY] Поток готов") {
            break;
        }
        let rejection = if line.contains("FATAL_AUTH") && line.contains("другому устройству")
            || line.contains("DENIED:device_mismatch") {
            Some("Пароль привязан к другому устройству. Сбросьте привязку на сервере или получите новый пароль.")
        } else if line.contains("FATAL_AUTH") && line.contains("неверный пароль")
            || line.contains("DENIED:wrong_password") {
            Some("Неверный пароль сервера CSQTT. Проверьте пароль подключения.")
        } else if line.contains("FATAL_AUTH") && line.contains("истёк")
            || line.contains("DENIED:expired") {
            Some("Срок действия пароля CSQTT истёк. Обновите доступ на сервере.")
        } else if line.contains("FATAL_PROTOCOL") || line.contains("DENIED:protocol_mismatch") {
            Some("Версии протокола CSQTT клиента и сервера несовместимы.")
        } else { None };
        if let Some(message) = rejection { return Some((message, true)); }
        let message = if line.contains("API 5: User authorization failed") {
            Some("VK отклонил авторизацию дополнительной сессии (код 5). Токен может быть действительным; уменьшите число хешей или потоков и проверьте снова.")
        } else if line.contains("API 18: User was deleted or banned") {
            Some("VK сообщил о заблокированном или удалённом аккаунте (код 18).")
        } else if line.contains("Нужны -peer и хеши VK") {
            Some("Клиент не получил адрес сервера или хеши VK.")
        } else if line.contains("Call not found (error_code=951)") {
            Some("VK не нашёл звонок (код 951).")
        } else if line.contains("Flood control") {
            Some("VK ограничил частые запросы (код 9).")
        } else { None };
        if let Some(message) = message { return Some((message, false)); }
    }
    None
}

pub async fn status() -> Json<Value> {
    let installed = Path::new("/opt/etc/csqtt/csqtt-client").is_file();
    let running = client_running();
    let interface = Path::new("/sys/class/net/csqtt0").exists();
    let interface_ready = if running && interface {
        tokio::process::Command::new("/opt/sbin/ip")
            .args(["-f", "inet", "addr", "show", "dev", "csqtt0"])
            .output().await.ok().is_some_and(|output| output.status.success() && String::from_utf8_lossy(&output.stdout).contains("inet "))
    } else { false };
    let ready = interface_ready && crate::csqtt_health::healthy();
    let log_recent = std::fs::metadata("/opt/etc/csqtt/csqtt.log")
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.elapsed().ok())
        .is_some_and(|age| age < std::time::Duration::from_secs(900));
    let diagnostic = last_diagnostic()
        .filter(|(_, rejected)| *rejected || (!ready && log_recent))
        .map(|(message, _)| message);
    let client_version = std::fs::read_to_string("/opt/etc/csqtt/client-version").ok().map(|v| v.trim().to_string()).unwrap_or_else(|| "2.0".into());
    Json(json!({ "installed": installed, "running": running, "interface": interface, "interfaceReady": interface_ready, "ready": ready, "health": crate::csqtt_health::snapshot(), "diagnostic": diagnostic, "clientVersion": client_version, "vkApiNotice": vk_api_notice(running), "vkAccountNotice": vk_account_notice(), "captcha": if running { captcha_state() } else { None } }))
}

fn captcha_state() -> Option<Value> {
    let bytes = std::fs::read("/opt/csqtt250/captcha.json").ok()?;
    if bytes.len() > 16384 { return None; }
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let url = reqwest::Url::parse(value["redirect_uri"].as_str()?).ok()?;
    let host = url.host_str()?;
    if url.scheme() != "https" || !["vk.com", "vk.ru"].iter().any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}"))) { return None; }
    Some(value)
}

#[derive(Deserialize)]
pub struct CaptchaReply { result: String, session_token: String }

pub async fn captcha_reply(Json(request): Json<CaptchaReply>) -> Json<Value> {
    let gate = CSQTT_GATE.get_or_init(|| Semaphore::new(1));
    let Ok(_permit) = gate.try_acquire() else { return Json(json!({"success":false,"error":"Операция CSQTT уже выполняется"})); };
    let Some(current) = captcha_state() else { return Json(json!({"success":false,"error":"Нет активной капчи"})); };
    if !client_running() || current["session_token"].as_str().unwrap_or("") != request.session_token || request.result.is_empty() || request.result.len() > 3500 || request.result.bytes().any(|b| b <= 32 || b == 127 || b == b'|') {
        return Json(json!({"success":false,"error":"Капча устарела или результат некорректен"}));
    }
    use std::os::unix::fs::{OpenOptionsExt, FileTypeExt};
    let fifo = "/opt/etc/csqtt/bootstrap.fifo";
    if !std::fs::symlink_metadata(fifo).is_ok_and(|m| m.file_type().is_fifo()) { return Json(json!({"success":false,"error":"Канал CSQTT недоступен"})); }
    let outcome = std::fs::OpenOptions::new().write(true).custom_flags(0x800 | 0x20000).open(fifo).and_then(|mut file| {
        use std::io::Write;
        file.write_all(format!("CAPTCHA_RESULT|{}\n", request.result).as_bytes())
    });
    Json(match outcome { Ok(()) => json!({"success":true}), Err(_) => json!({"success":false,"error":"Клиент не принял результат капчи"}) })
}

#[cfg(test)]
mod connection_diagnostic_tests {
    use super::diagnostic_from_log;

    #[test]
    fn device_binding_rejection_is_explicit_and_secret_free() {
        let log = "[CSQTT_START]\n[ВОРКЕР #2] FATAL_AUTH: пароль привязан к другому устройству; sensitive-placeholder";
        let (message, rejection) = diagnostic_from_log(log).unwrap();
        assert!(rejection);
        assert!(message.starts_with("Пароль привязан к другому устройству"));
        assert!(!message.contains("sensitive-placeholder"));
    }

    #[test]
    fn successful_connection_and_new_launch_clear_previous_error() {
        let error = "FATAL_AUTH: пароль привязан к другому устройству";
        assert!(diagnostic_from_log(&format!("{error}\n[READY] Поток готов ✓")).is_none());
        assert!(diagnostic_from_log(&format!("{error}\n[CSQTT_START]")).is_none());
    }

    #[test]
    fn timeout_is_not_password_rejection() {
        assert!(diagnostic_from_log("HANDSHAKE_TIMEOUT: нет ответа").is_none());
        assert!(diagnostic_from_log("FATAL_HANDSHAKE: нет ответа").is_none());
    }

    #[test]
    fn newest_explicit_rejection_wins() {
        let (message, rejected) = diagnostic_from_log("FATAL_AUTH: неверный пароль\nFATAL_AUTH: срок действия пароля истёк").unwrap();
        assert!(rejected);
        assert!(message.contains("истёк"));
    }
}
