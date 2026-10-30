//! Connection credentials belong to profiles; transport and VK settings do not.
//! The private shell configuration is the single atomic persistence unit and is
//! already included in CSQTT backups. Only metadata is returned to the browser.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Profile {
    pub id: String,
    pub name: String,
    pub peer: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProfileInput {
    id: String,
    name: String,
    peer: String,
    password: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Store {
    pub active: String,
    pub profiles: Vec<Profile>,
}

pub(super) fn value(content: &str, key: &str) -> Option<String> {
    let raw = content.lines().find_map(|line| line.strip_prefix(&format!("{key}=")))?.trim();
    if raw.starts_with('\'') && raw.ends_with('\'') && raw.len() >= 2 {
        Some(raw[1..raw.len()-1].replace("'\\''", "'"))
    } else {
        Some(raw.trim_matches('"').to_owned())
    }
}

pub(super) fn load(content: &str) -> Result<Store, String> {
    if let Some(encoded) = value(content, "CONNECTION_PROFILES") {
        if encoded.len() > 128 * 1024 { return Err("Список профилей CSQTT слишком большой".into()); }
        let decoded = STANDARD.decode(encoded).map_err(|_| "Повреждены профили CSQTT")?;
        let store: Store = serde_json::from_slice(&decoded).map_err(|_| "Повреждены профили CSQTT")?;
        if store.profiles.is_empty() || store.profiles.len() > 32
            || !store.profiles.iter().any(|p| p.id == store.active) {
            return Err("Повреждён выбранный профиль CSQTT".into());
        }
        Ok(store)
    } else {
        Ok(Store { active: "default".into(), profiles: vec![Profile {
            id: "default".into(), name: "Основное подключение".into(),
            peer: value(content, "PEER").unwrap_or_default(),
            password: value(content, "PASSWORD").unwrap_or_default(),
        }] })
    }
}

pub(super) fn metadata(store: &Store) -> Value {
    json!({"activeProfileId": store.active, "profiles": store.profiles.iter().map(|p|
        json!({"id": p.id, "name": p.name, "peer": p.peer, "hasPassword": !p.password.is_empty()})
    ).collect::<Vec<_>>()})
}

fn valid_peer(peer: &str) -> bool {
    let Some((host, port)) = peer.rsplit_once(':') else { return false };
    !host.is_empty() && host.len() <= 253
        && host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '[' | ']' | ':'))
        && port.parse::<u16>().is_ok_and(|p| p != 0)
}

pub(super) fn update(content: &str, input: Option<&[ProfileInput]>, active: Option<&str>,
    peer: &str, password: &str) -> Result<Store, String> {
    let mut store = load(content)?;
    if let Some(input) = input {
        if input.is_empty() || input.len() > 32 { return Err("Допустимо от 1 до 32 профилей CSQTT".into()); }
        let mut ids = HashSet::new();
        let mut profiles = Vec::new();
        for p in input {
            if p.id.is_empty() || p.id.len() > 64 || !p.id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                || !ids.insert(p.id.as_str()) {
                return Err("Недопустимый или повторяющийся профиль CSQTT".into());
            }
            let name = p.name.trim();
            if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
                return Err("Укажите название профиля: до 80 символов".into());
            }
            let previous = store.profiles.iter().find(|old| old.id == p.id);
            let password = p.password.as_deref().filter(|v| !v.is_empty())
                .or_else(|| previous.map(|v| v.password.as_str())).unwrap_or_default();
            profiles.push(Profile { id: p.id.clone(), name: name.into(), peer: p.peer.trim().into(), password: password.into() });
        }
        store.profiles = profiles;
    }
    if let Some(active) = active { store.active = active.to_owned(); }
    let selected = store.profiles.iter_mut().find(|p| p.id == store.active).ok_or("Выберите существующий профиль CSQTT")?;
    if !peer.is_empty() { selected.peer = peer.to_owned(); }
    if !password.is_empty() { selected.password = password.to_owned(); }
    for p in &store.profiles {
        if !valid_peer(&p.peer) { return Err(format!("Профиль «{}»: укажите сервер:порт", p.name)); }
        if p.password.is_empty() || p.password.len() > 512 || p.password.chars().any(char::is_control) {
            return Err(format!("Профиль «{}»: укажите допустимый пароль", p.name));
        }
    }
    Ok(store)
}

pub(super) fn persist(content: &str, store: &Store) -> Result<String, String> {
    let selected = store.profiles.iter().find(|p| p.id == store.active).ok_or("Не найден профиль CSQTT")?;
    let encoded = STANDARD.encode(serde_json::to_vec(store).map_err(|_| "Не удалось сохранить профили CSQTT")?);
    let mut result = content.lines().filter(|line| !["PEER=", "PASSWORD=", "CONNECTION_PROFILES="].iter()
        .any(|key| line.starts_with(key))).collect::<Vec<_>>().join("\n") + "\n";
    result.push_str(&format!("PEER={}\nPASSWORD={}\nCONNECTION_PROFILES='{encoded}'\n",
        super::shell_quote(&selected.peer), super::shell_quote(&selected.password)));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    const OLD: &str = "PEER='old.example:443'\nPASSWORD='old'\nWORKERS=36\nVK_HASH_MODE=auto_js\nTURN_TRANSPORT=udp\nSRTP_MODE=auto\n";

    #[test]
    fn switching_credentials_preserves_global_tunnel_settings_and_original_profile() {
        let input: Vec<ProfileInput> = serde_json::from_value(json!([
            {"id":"default","name":"Первый","peer":"old.example:443"},
            {"id":"second","name":"Второй","peer":"new.example:8443","password":"new's password"}
        ])).unwrap();
        let store = update(OLD, Some(&input), Some("second"), "", "").unwrap();
        let written = persist(OLD, &store).unwrap();
        assert_eq!(value(&written, "PASSWORD").as_deref(), Some("new's password"));
        for key in ["WORKERS", "VK_HASH_MODE", "TURN_TRANSPORT", "SRTP_MODE"] {
            assert_eq!(value(&written, key), value(OLD, key));
        }
        let switched = update(&written, None, Some("default"), "", "").unwrap();
        assert_eq!(value(&persist(&written, &switched).unwrap(), "PASSWORD").as_deref(), Some("old"));
        assert!(!metadata(&store).to_string().contains("new's password"));
    }

    #[test]
    fn corrupt_profiles_are_not_silently_replaced_with_defaults() {
        assert!(load("CONNECTION_PROFILES='broken'").is_err());
        assert!(update(OLD, Some(&[]), None, "", "").is_err());
        assert!(update(OLD, None, Some("missing"), "", "").is_err());
    }

    #[test]
    fn empty_password_preserves_only_the_matching_profile_and_duplicate_ids_fail() {
        let input: Vec<ProfileInput> = serde_json::from_value(json!([
            {"id":"default","name":"Первый","peer":"old.example:443","password":""},
            {"id":"second","name":"Второй","peer":"new.example:443","password":"second-secret"}
        ])).unwrap();
        let store = update(OLD, Some(&input), Some("second"), "", "").unwrap();
        let persisted = persist(OLD, &store).unwrap();
        let input: Vec<ProfileInput> = serde_json::from_value(json!([
            {"id":"default","name":"Первый","peer":"old.example:443","password":""},
            {"id":"second","name":"Второй","peer":"new.example:443","password":""}
        ])).unwrap();
        let store = update(&persisted, Some(&input), Some("second"), "", "").unwrap();
        assert_eq!(store.profiles[0].password, "old");
        assert_eq!(store.profiles[1].password, "second-secret");
        let duplicate: Vec<ProfileInput> = serde_json::from_value(json!([
            {"id":"default","name":"A","peer":"old.example:443"},
            {"id":"default","name":"B","peer":"new.example:443"}
        ])).unwrap();
        assert!(update(OLD, Some(&duplicate), None, "", "").is_err());
    }
}
