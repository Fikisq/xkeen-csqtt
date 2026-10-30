use axum::{extract::State, Json};
use crate::types::AppState;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, net::Ipv4Addr, path::Path, process::Stdio};
use tokio::{fs, process::Command};

const BYPASS_FILE: &str = "/opt/etc/xkeen/client_bypass_macs.lst";
const MIHOMO_BYPASS_FILE: &str = "/opt/etc/xkeen/client_bypass_mihomo_macs.lst";
const COMMENT: &str = "xkeen_ui_bypass";
const GLOBAL_COMMENT: &str = "xkeen_ui_global_direct";
const GLOBAL_XRAY_FILE: &str = "/opt/etc/xkeen/global_direct_xray.flag";
const GLOBAL_MIHOMO_FILE: &str = "/opt/etc/xkeen/global_direct_mihomo.flag";
const CAPTURE_FILE: &str = "/opt/etc/xkeen/device_capture_xray.lst";
const CAPTURE_SET: &str = "xkeen_ui_device_capture";

async fn sync_capture(content: &str) -> Result<(), String> {
    let temporary = format!("{CAPTURE_SET}_tmp");
    for args in [vec!["create", CAPTURE_SET, "hash:ip", "-exist"], vec!["create", temporary.as_str(), "hash:ip", "-exist"], vec!["flush", temporary.as_str()]] {
        if !Command::new("/opt/sbin/ipset").args(args).output().await.map_err(|e| e.to_string())?.status.success() { return Err("Не удалось подготовить исключения устройств".into()) }
    }
    for ip in content.lines().filter(|line| !line.is_empty()) {
        ip.parse::<Ipv4Addr>().map_err(|_| "Некорректный IP исключения")?;
        if !Command::new("/opt/sbin/ipset").args(["add", &temporary, ip, "-exist"]).output().await.map_err(|e| e.to_string())?.status.success() { return Err("Не удалось добавить исключение устройства".into()) }
    }
    if !Command::new("/opt/sbin/ipset").args(["swap", &temporary, CAPTURE_SET]).output().await.map_err(|e| e.to_string())?.status.success() { return Err("Не удалось применить исключения устройств".into()) }
    let _ = Command::new("/opt/sbin/ipset").args(["destroy", &temporary]).output().await;
    fs::write(CAPTURE_FILE, content).await.map_err(|e| e.to_string())
}

fn global_direct(config: &Value) -> bool {
    config.pointer("/routing/rules").and_then(Value::as_array)
        .is_some_and(|rules| rules.iter().any(|rule| matches!(rule.get("ruleTag").and_then(Value::as_str), Some("VPN" | "VPN|bypass"))
            && rule.get("outboundTag").and_then(Value::as_str) == Some("direct")))
}

async fn sync_global_firewall(core: &str, enabled: bool) -> Result<(), String> {
    let mut ipv4_chains = 0;
    for (binary, table) in [("/opt/sbin/iptables", "nat"), ("/opt/sbin/iptables", "mangle"),
        ("/opt/sbin/ip6tables", "nat"), ("/opt/sbin/ip6tables", "mangle")] {
        let chain = Command::new(binary).args(["-t", table, "-S", "xkeen"])
            .stdout(Stdio::null()).stderr(Stdio::null()).status().await;
        if !chain.is_ok_and(|status| status.success()) { continue }
        if binary == "/opt/sbin/iptables" { ipv4_chains += 1; }
        // Remove both legacy and device-aware global bypasses.
        let scoped = ["-m", "set", "!", "--match-set", CAPTURE_SET, "src"];
        if binary == "/opt/sbin/iptables" {
            loop {
                let removed = Command::new(binary).args(["-t", table, "-D", "xkeen"]).args(scoped).args(["-m", "comment", "--comment", GLOBAL_COMMENT, "-j", "RETURN"]).output().await.map_err(|e| e.to_string())?;
                if !removed.status.success() { break }
            }
        }
        loop {
            let check = Command::new(binary).args(["-t", table, "-C", "xkeen", "-m", "comment", "--comment", GLOBAL_COMMENT, "-j", "RETURN"])
                .stdout(Stdio::null()).stderr(Stdio::null()).status().await.map_err(|e| e.to_string())?;
            if !check.success() { break }
            let removed = Command::new(binary).args(["-t", table, "-D", "xkeen", "-m", "comment", "--comment", GLOBAL_COMMENT, "-j", "RETURN"])
                .stdout(Stdio::null()).stderr(Stdio::piped()).output().await.map_err(|e| e.to_string())?;
            if !removed.status.success() { return Err(format!("Не удалось удалить правило {binary}/{table}")) }
        }
        if enabled {
            let mut command = Command::new(binary);
            command.args(["-t", table, "-I", "xkeen", "1"]);
            if core == "xray" && binary == "/opt/sbin/iptables" { command.args(scoped); }
            let added = command.args(["-m", "comment", "--comment", GLOBAL_COMMENT, "-j", "RETURN"])
                .stdout(Stdio::null()).stderr(Stdio::piped()).output().await.map_err(|e| e.to_string())?;
            if !added.status.success() { return Err(format!("Не удалось включить полный обход {binary}/{table}: {}", String::from_utf8_lossy(&added.stderr))) }
        }
    }
    if ipv4_chains != 2 { return Err("Не найдены цепочки перехвата IPv4 nat/mangle".into()) }
    Ok(())
}

pub(crate) async fn set_global_direct(core: &str, enabled: bool) -> Result<bool, String> {
    let init = fs::read_to_string("/opt/etc/init.d/S05xkeen").await.map_err(|e| e.to_string())?;
    if !init.contains("global_direct_${name_client}.flag") {
        return Err("Скрипт XKeen не поддерживает постоянный полный обход; настройка не применена".into())
    }
    let file = if core == "xray" { GLOBAL_XRAY_FILE } else { GLOBAL_MIHOMO_FILE };
    let previous = Path::new(file).exists();
    if let Err(error) = sync_global_firewall(core, enabled).await {
        _ = sync_global_firewall(core, previous).await;
        return Err(error)
    }
    let saved = if enabled { fs::write(file, b"1\n").await } else if previous { fs::remove_file(file).await } else { Ok(()) };
    if let Err(error) = saved {
        _ = sync_global_firewall(core, previous).await;
        return Err(format!("Не удалось сохранить режим «Без VPN»: {error}"))
    }
    Ok(previous)
}

#[derive(Deserialize)]
pub struct GlobalDirectRequest { enabled: bool }

pub async fn mihomo_global_direct(State(state): State<AppState>, Json(request): Json<GlobalDirectRequest>) -> Json<Value> {
    if state.core.read().unwrap().name != "mihomo" {
        return Json(json!({"success": false, "error": "Активное ядро — не Mihomo"}))
    }
    match set_global_direct("mihomo", request.enabled).await {
        Ok(_) => Json(json!({"success": true, "enabled": request.enabled})),
        Err(error) => Json(json!({"success": false, "error": error})),
    }
}

#[derive(Deserialize)]
pub struct MihomoDevicesRequest {
    pub(crate) ips: Vec<Ipv4Addr>,
    #[serde(default)]
    pub(crate) validate_only: bool,
}

pub async fn mihomo_devices(State(state): State<AppState>, Json(request): Json<MihomoDevicesRequest>) -> Json<Value> {
    if !request.validate_only && state.core.read().unwrap().name != "mihomo" {
        return Json(json!({"success": false, "error": "Активное ядро — не Mihomo"}))
    }
    if request.ips.len() > 64 { return Json(json!({"success": false, "error": "Слишком много устройств"})) }
    let init = match fs::read_to_string("/opt/etc/init.d/S05xkeen").await {
        Ok(value) => value,
        Err(error) => return Json(json!({"success": false, "error": error.to_string()})),
    };
    if !init.contains("client_bypass_mihomo_macs.lst") {
        return Json(json!({"success": false, "error": "Скрипт XKeen не поддерживает обход Mihomo для устройств"}))
    }
    let previous = fs::read_to_string(MIHOMO_BYPASS_FILE).await.unwrap_or_default();
    let old = read_macs(&previous);
    let saved = read_ip_macs(&previous);
    let mut entries = BTreeMap::new();
    let mut known_hosts = None;
    for ip in request.ips {
        let mac = match resolve_mac(ip, &saved).await {
            Ok(mac) => mac,
            Err(error) => {
                if known_hosts.is_none() {
                    known_hosts = Some(registered_device_macs(&state).await);
                }
                match known_hosts.as_ref().and_then(|hosts| hosts.get(&ip)) {
                    Some(mac) => mac.clone(),
                    None => return Json(json!({"success": false, "error": error})),
                }
            },
        };
        entries.insert(ip, mac);
    }
    if request.validate_only {
        return Json(json!({"success": true}));
    }
    let new = entries.values().cloned().collect();
    let changed: BTreeSet<Ipv4Addr> = saved.keys().chain(entries.keys()).copied()
        .filter(|ip| saved.get(ip) != entries.get(ip)).collect();
    if let Err(error) = sync_firewall(&old, &new).await {
        _ = sync_firewall(&new, &old).await;
        return Json(json!({"success": false, "error": error}))
    }
    let content = format_bypass(&entries);
    if let Err(error) = fs::write(MIHOMO_BYPASS_FILE, content).await {
        _ = sync_firewall(&new, &old).await;
        return Json(json!({"success": false, "error": error.to_string()}))
    }
    let warning = clear_device_connections(changed).await;
    Json(json!({"success": true, "warning": warning}))
}

pub async fn sync_xray_routing(State(state): State<AppState>) -> Json<Value> {
    if state.core.read().unwrap().name != "xray" {
        return Json(json!({"success": false, "error": "Активное ядро — не Xray"}))
    }
    let content = match fs::read_to_string("/opt/etc/xray/configs/00_config.json").await {
        Ok(content) => content,
        Err(error) => return Json(json!({"success": false, "error": error.to_string()})),
    };
    let config: Value = match serde_json::from_str(&content) {
        Ok(config) => config,
        Err(error) => return Json(json!({"success": false, "error": error.to_string()})),
    };
    match apply_for_config(&config).await {
        Ok(previous) => match crate::nfqws2::sync_for_config(&config).await {
            Ok(()) => Json(json!({"success": true})),
            Err(error) => {
                restore(&previous).await;
                Json(json!({"success": false, "error": error}))
            }
        },
        Err(error) => Json(json!({"success": false, "error": error})),
    }
}

fn direct_device_ips(config: &Value) -> Result<BTreeSet<Ipv4Addr>, String> {
    let mut ips = BTreeSet::new();
    let rules = config.pointer("/routing/rules").and_then(Value::as_array)
        .ok_or("В JSON нет правил маршрутизации")?;
    for rule in rules {
        let Some(tag) = rule.get("ruleTag").and_then(Value::as_str) else { continue };
        let Some(ip) = tag.trim_end_matches("|selector").trim_end_matches("|nfqws2").trim_end_matches("|split").trim_end_matches("|bypass")
            .strip_prefix("device:").and_then(|tag| tag.strip_suffix(":VPN")) else { continue };
        if rule.get("outboundTag").and_then(Value::as_str) != Some("direct") || tag.ends_with("|split") || tag.ends_with("|selector") { continue }
        let parsed = ip.parse::<Ipv4Addr>().map_err(|_| format!("Некорректный IP устройства: {ip}"))?;
        ips.insert(parsed);
    }
    Ok(ips)
}

fn capture_device_ips(config: &Value, direct: &BTreeSet<Ipv4Addr>) -> BTreeSet<Ipv4Addr> {
    config.pointer("/routing/rules").and_then(Value::as_array).into_iter().flatten()
        .filter_map(|rule| {
            let tag = rule.get("ruleTag").and_then(Value::as_str).unwrap_or("");
            let ip = tag.strip_prefix("device:").and_then(|s| s.split(':').next())?.parse::<Ipv4Addr>().ok()?;
            (!direct.contains(&ip) && (rule.get("balancerTag").is_some()
                || rule.get("outboundTag").and_then(Value::as_str).is_some_and(|s| s != "direct"))).then_some(ip)
        }).collect()
}

pub(crate) fn needs_sync(old: &Value, new: &Value) -> Result<bool, String> {
    let old_direct = direct_device_ips(old)?;
    let new_direct = direct_device_ips(new)?;
    Ok(old_direct != new_direct
        || global_direct(old) != global_direct(new)
        || capture_device_ips(old, &old_direct) != capture_device_ips(new, &new_direct))
}

fn read_macs(content: &str) -> BTreeSet<String> {
    content.lines().filter_map(|line| {
        let mac = line.split('#').next()?.trim().to_ascii_lowercase();
        let valid = mac.split(':').count() == 6 && mac.split(':').all(|part| part.len() == 2 && part.bytes().all(|c| c.is_ascii_hexdigit()));
        valid.then_some(mac)
    }).collect()
}

fn read_ip_macs(content: &str) -> BTreeMap<Ipv4Addr, String> {
    content.lines().filter_map(|line| {
        let (mac, ip) = line.split_once('#')?;
        let parsed = ip.trim().parse::<Ipv4Addr>().ok()?;
        let mac = read_macs(mac).into_iter().next()?;
        Some((parsed, mac))
    }).collect()
}

fn format_bypass(entries: &BTreeMap<Ipv4Addr, String>) -> String {
    if entries.is_empty() { return "# No devices currently bypass XKeen interception.\n".into() }
    entries.iter().map(|(ip, mac)| format!("{mac} # {ip}\n")).collect()
}

pub async fn clear_changed_device_connections(old: &Value, new: &Value) -> Option<String> {
    let (Ok(old_ips), Ok(new_ips)) = (direct_device_ips(old), direct_device_ips(new)) else { return None };
    let mut changed: BTreeSet<Ipv4Addr> = old_ips.symmetric_difference(&new_ips).copied().collect();
    let selectors = |config: &Value| -> BTreeMap<Ipv4Addr, (Option<String>, Option<String>)> {
        config.pointer("/routing/rules").and_then(Value::as_array).into_iter().flatten()
            .filter_map(|rule| {
                let tag = rule["ruleTag"].as_str()?.split('|').next()?;
                let ip = tag.strip_prefix("device:")?.strip_suffix(":VPN")?.parse().ok()?;
                Some((ip, (rule["outboundTag"].as_str().map(str::to_owned),
                    rule["balancerTag"].as_str().map(str::to_owned))))
            }).collect()
    };
    let old_selectors = selectors(old);
    let new_selectors = selectors(new);
    for (ip, target) in &new_selectors {
        if old_selectors.get(ip).is_some_and(|previous| previous != target) { changed.insert(*ip); }
    }
    clear_device_connections(changed).await
}

async fn clear_device_connections(ips: BTreeSet<Ipv4Addr>) -> Option<String> {
    if ips.is_empty() { return None }
    let Some(binary) = ["/opt/sbin/conntrack", "/opt/bin/conntrack"].into_iter().find(|path| Path::new(path).is_file()) else {
        return Some("Маршруты применены к новым соединениям. Для автоматического сброса старых соединений на роутере нужен conntrack; перезагрузка устройства не требуется".into())
    };
    for ip in ips {
        let output = tokio::time::timeout(std::time::Duration::from_secs(4), Command::new(binary)
            .args(["-D", "-f", "ipv4", "-s", &ip.to_string()]).kill_on_drop(true).output()).await;
        match output {
            Ok(Ok(output)) if output.status.success()
                || String::from_utf8_lossy(&output.stderr).contains("0 flow entries") => {},
            _ => return Some(format!("Маршруты применены, но старые соединения {ip} не удалось сбросить. Новые соединения используют обновлённые правила")),
        }
    }
    None
}

fn device_macs(data: &Value) -> BTreeMap<Ipv4Addr, String> {
    data.get("host").and_then(Value::as_array).into_iter().flatten()
        .filter_map(|host| {
            let ip = host.get("ip")?.as_str()?.parse().ok()?;
            let mac = read_macs(host.get("mac")?.as_str()?).into_iter().next()?;
            Some((ip, mac))
        }).collect()
}

async fn registered_device_macs(state: &AppState) -> BTreeMap<Ipv4Addr, String> {
    let mut request = state.http_client.get("http://127.0.0.1:79/rci/show/device-list")
        .timeout(std::time::Duration::from_secs(5));
    if let Some(token) = &state.rci_token { request = request.header("X-Ndma-Tkn", token); }
    if let Ok(response) = request.send().await {
        if response.status().is_success() {
            if let Ok(data) = response.json::<Value>().await { return device_macs(&data); }
        }
    }
    BTreeMap::new()
}

async fn resolve_mac(ip: Ipv4Addr, saved: &BTreeMap<Ipv4Addr, String>) -> Result<String, String> {
    let arp = fs::read_to_string("/proc/net/arp").await.unwrap_or_default();
    for line in arp.lines().skip(1) {
        let columns: Vec<_> = line.split_whitespace().collect();
        if columns.len() >= 6 && columns[0] == ip.to_string() && columns[2] == "0x2" {
            if let Some(mac) = read_macs(columns[3]).into_iter().next() { return Ok(mac) }
        }
    }
    // Offline devices retain their known identity when switching cores. Prefer
    // the active core's saved mapping before consulting the other core's list.
    if let Some(mac) = saved.get(&ip) { return Ok(mac.clone()) }
    for file in [BYPASS_FILE, MIHOMO_BYPASS_FILE] {
        let content = fs::read_to_string(file).await.unwrap_or_default();
        if let Some(mac) = read_ip_macs(&content).remove(&ip) { return Ok(mac) }
    }
    Err(format!("MAC-адрес устройства {ip} ещё не известен. Подключите его к роутеру один раз для настройки полного обхода"))
}

async fn iptables(binary: &str, table: &str, operation: &str, mac: &str, comment: &str) -> Result<bool, String> {
    let result = Command::new(binary).args([
        "-t", table, operation, "xkeen", "-m", "mac", "--mac-source", mac,
        "-m", "comment", "--comment", comment, "-j", "RETURN",
    ]).stdout(Stdio::null()).stderr(Stdio::piped()).output().await
        .map_err(|e| format!("Не удалось вызвать {binary}: {e}"))?;
    Ok(result.status.success())
}

async fn sync_firewall(old: &BTreeSet<String>, new: &BTreeSet<String>) -> Result<(), String> {
    sync_firewall_mode(old, new, false).await
}

async fn sync_firewall_mode(old: &BTreeSet<String>, new: &BTreeSet<String>, incremental: bool) -> Result<(), String> {
    if incremental && old == new { return Ok(()); }
    // Netfilter hooks can recreate chains without changing the saved device list.
    // Reconcile the actual rules even when the requested list is unchanged.
    let mut ipv4_chains = 0;
    for (binary, table) in [("/opt/sbin/iptables", "nat"), ("/opt/sbin/iptables", "mangle"),
        ("/opt/sbin/ip6tables", "nat"), ("/opt/sbin/ip6tables", "mangle")] {
        let chain = Command::new(binary).args(["-t", table, "-S", "xkeen"])
            .stdout(Stdio::null()).stderr(Stdio::null()).status().await;
        if !chain.is_ok_and(|status| status.success()) { continue }
        if binary == "/opt/sbin/iptables" { ipv4_chains += 1; }
        for mac in old.difference(new) {
            for comment in [COMMENT, "xkeen_rule"] {
                while iptables(binary, table, "-C", mac, comment).await? {
                    if !iptables(binary, table, "-D", mac, comment).await? {
                        return Err(format!("Не удалось удалить старое исключение {mac} из {binary}/{table}"));
                    }
                }
            }
        }
        for mac in new {
            if incremental && old.contains(mac) { continue; }
            if iptables(binary, table, "-C", mac, COMMENT).await?
                || iptables(binary, table, "-C", mac, "xkeen_rule").await? { continue }
            let result = Command::new(binary).args(["-t", table, "-I", "xkeen", "1", "-m", "mac", "--mac-source", mac,
                "-m", "comment", "--comment", COMMENT, "-j", "RETURN"])
                .stdout(Stdio::null()).stderr(Stdio::piped()).output().await
                .map_err(|e| format!("Не удалось вызвать {binary}: {e}"))?;
            if !result.status.success() {
                return Err(format!("Не удалось включить «Без VPN» в {binary}/{table}: {}", String::from_utf8_lossy(&result.stderr)));
            }
        }
    }
    if ipv4_chains != 2 {
        return Err("Правила перехвата Xray не найдены в IPv4 nat/mangle; режим «Без VPN» не применён".into());
    }
    Ok(())
}

pub struct PreviousBypass { macs: BTreeSet<String>, content: String, global: bool, capture: String }

pub async fn apply_for_config(config: &Value) -> Result<PreviousBypass, String> {
    apply_config(config, false).await
}

pub(crate) async fn apply_route_changes(config: &Value) -> Result<PreviousBypass, String> {
    apply_config(config, true).await
}

async fn apply_config(config: &Value, incremental: bool) -> Result<PreviousBypass, String> {
    if !Path::new(BYPASS_FILE).exists() {
        return Err("На роутере не установлен обработчик режима «Без VPN»".into());
    }
    let init = fs::read_to_string("/opt/etc/init.d/S05xkeen").await.map_err(|e| e.to_string())?;
    if !init.contains("file_client_bypass_macs") || !init.contains("--mac-source") {
        return Err("XKeen обновил скрипт перехвата и удалил поддержку полного «Без VPN». Обновите интеграцию перед изменением маршрута".into());
    }
    let previous = fs::read_to_string(BYPASS_FILE).await.map_err(|e| e.to_string())?;
    let old = read_macs(&previous);
    let saved = read_ip_macs(&previous);
    let mut entries = BTreeMap::new();
    for ip in direct_device_ips(config)? {
        entries.insert(ip, resolve_mac(ip, &saved).await?);
    }
    let new: BTreeSet<String> = entries.values().cloned().collect();
    if let Err(error) = sync_firewall_mode(&old, &new, incremental).await {
        _ = sync_firewall(&new, &old).await;
        return Err(error);
    }
    let content = format_bypass(&entries);
    if let Err(error) = fs::write(BYPASS_FILE, content).await {
        _ = sync_firewall(&new, &old).await;
        return Err(format!("Не удалось сохранить исключения: {error}"));
    }
    let capture = fs::read_to_string(CAPTURE_FILE).await.unwrap_or_default();
    let direct = direct_device_ips(config)?;
    let capture_ips = capture_device_ips(config, &direct);
    let next_capture = capture_ips.iter().map(|ip| format!("{ip}\n")).collect::<String>();
    if (!incremental || next_capture != capture) && let Err(error) = sync_capture(&next_capture).await {
        _ = sync_capture(&capture).await;
        _ = sync_firewall(&new, &old).await;
        _ = fs::write(BYPASS_FILE, &previous).await;
        return Err(error)
    }
    let old_global = Path::new(GLOBAL_XRAY_FILE).exists();
    let global = match if incremental && old_global == global_direct(config) { Ok(old_global) }
        else { set_global_direct("xray", global_direct(config)).await } {
        Ok(previous) => previous,
        Err(error) => {
            _ = sync_capture(&capture).await;
            _ = sync_firewall(&new, &old).await;
            _ = fs::write(BYPASS_FILE, previous).await;
            return Err(error)
        }
    };
    Ok(PreviousBypass { macs: old, content: previous, global, capture })
}

pub async fn restore(previous: &PreviousBypass) {
    _ = sync_capture(&previous.capture).await;
    let current = fs::read_to_string(BYPASS_FILE).await.unwrap_or_default();
    let now = read_macs(&current);
    _ = sync_firewall(&now, &previous.macs).await;
    _ = fs::write(BYPASS_FILE, &previous.content).await;
    _ = set_global_direct("xray", previous.global).await;
}
