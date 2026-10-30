//! CSQTTR 2.5.3 share links. Parsing is side-effect free: never save or log a link.
use axum::{Json, http::header, response::IntoResponse};
use base64::{Engine, engine::general_purpose};
use ring::aead;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub struct Request { link: String }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    peer: String,
    password: String,
    hashes: Vec<String>,
    vk_token: String,
    workers: Option<u32>,
}

pub async fn parse_link(Json(request): Json<Request>) -> impl IntoResponse {
    let result = match parse(&request.link) {
        Ok(connection) => json!({"success": true, "connection": connection}),
        Err(()) => json!({"success": false, "error": "Некорректная ссылка CSQTT: проверьте, что она скопирована целиком"}),
    };
    ([(header::CACHE_CONTROL, "no-store")], Json(result))
}

fn decode(value: &str) -> Result<String, ()> {
    // Android preserves literal '+' (hash separator), unlike form decoding.
    let bytes = value.as_bytes();
    for (i, byte) in bytes.iter().enumerate() {
        if *byte == b'%' && (i + 2 >= bytes.len() || !bytes[i+1].is_ascii_hexdigit() || !bytes[i+2].is_ascii_hexdigit()) { return Err(()); }
    }
    urlencoding::decode(value).map(|v| v.into_owned()).map_err(|_| ())
}

fn parse(raw: &str) -> Result<Connection, ()> {
    if raw.len() > 16384 { return Err(()); }
    let raw = raw.trim();
    if !raw.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("csqtt://")) { return Err(()); }
    let payload = raw[8..].trim();
    if payload.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("connect?")) || payload.contains('@') {
        return parse_open(payload);
    }
    let clean: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
    let mut bytes = general_purpose::URL_SAFE_NO_PAD.decode(clean.trim_end_matches('='))
        .or_else(|_| general_purpose::STANDARD_NO_PAD.decode(clean.trim_end_matches('='))).map_err(|_| ())?;
    if bytes.len() < 28 { return Err(()); }
    let nonce = aead::Nonce::try_assume_unique_for_key(&bytes[..12]).map_err(|_| ())?;
    // Public interoperability key from Android UiUtils.kt, not an account secret.
    let digest = Sha256::digest(b"csqtt-chiper-key");
    let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &digest).map_err(|_| ())?);
    let plain = key.open_in_place(nonce, aead::Aad::empty(), &mut bytes[12..]).map_err(|_| ())?;
    let text = std::str::from_utf8(plain).map_err(|_| ())?.trim();
    let body = if text.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("csqtt://")) { &text[8..] } else { text };
    if body.starts_with("host=") || body.starts_with("v=") { parse_open(&format!("connect?{body}")) }
    else { parse_open(body) }
}

fn parse_open(body: &str) -> Result<Connection, ()> {
    let mut hashes = Vec::new();
    let mut vk_token = String::new();
    let mut workers = None;
    let (host, port, password) = if body.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("connect?")) {
        let query = body[8..].replace("&amp;", "&");
        let mut parameters = BTreeMap::new();
        for part in query.split(['&', ';']).filter(|s| !s.is_empty()) {
            let (key, value) = part.split_once('=').ok_or(())?;
            if parameters.insert(decode(key)?.to_ascii_lowercase(), value).is_some() { return Err(()); }
        }
        if decode(parameters.get("v").ok_or(())?)? != "2" { return Err(()); }
        if parameters.contains_key("hashes") && parameters.contains_key("token") { return Err(()); }
        if let Some(raw_hashes) = parameters.get("hashes") {
            for raw_hash in raw_hashes.split('+') {
                let mut hash = decode(raw_hash)?;
                for prefix in ["https://vk.com/call/join/", "http://vk.com/call/join/", "https://m.vk.com/call/join/", "http://m.vk.com/call/join/", "m.vk.com/call/join/", "vk.com/call/join/", "https://vk.ru/call/join/", "http://vk.ru/call/join/", "https://m.vk.ru/call/join/", "http://m.vk.ru/call/join/", "m.vk.ru/call/join/", "vk.ru/call/join/"] {
                    if hash.to_ascii_lowercase().starts_with(prefix) { hash = hash[prefix.len()..].to_string(); break; }
                }
                hash = hash.split(['?', '#']).next().unwrap_or("").trim_end_matches('/').to_string();
                if hash.len() < 16 || hash.len() > 512 || hash.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, ',' | '\'')) || hashes.contains(&hash) { return Err(()); }
                hashes.push(hash);
            }
            if hashes.is_empty() || hashes.len() > 6 { return Err(()); }
        }
        if let Some(raw_token) = parameters.get("token") {
            vk_token = decode(raw_token)?.trim().to_string();
            if vk_token.is_empty() || vk_token.len() > 4096 || vk_token.chars().any(|c| c.is_whitespace() || c.is_control()) { return Err(()); }
        }
        if let Some(value) = parameters.get("power").or_else(|| parameters.get("workers")) {
            workers = decode(value)?.parse::<u32>().ok().filter(|n| *n > 0).map(|n| n.clamp(10, 100));
        }
        (decode(parameters.get("host").ok_or(())?)?, decode(parameters.get("peer").ok_or(())?)?, decode(parameters.get("password").ok_or(())?)?)
    } else {
        let (password, address) = body.rsplit_once('@').ok_or(())?;
        let (host, port) = address.rsplit_once(':').ok_or(())?;
        (host.to_string(), port.to_string(), decode(password)?)
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if host.is_empty() || host.len() > 253 || !host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
        || matches!(host.to_ascii_lowercase().as_str(), "localhost" | "127.0.0.1" | "0.0.0.0" | "::1" | "::") { return Err(()); }
    let port = port.parse::<u16>().ok().filter(|p| *p > 0).ok_or(())?;
    if password.is_empty() || password.len() > 128 || password.chars().any(|c| c.is_whitespace() || c.is_control() || c == '|') { return Err(()); }
    let peer = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
    Ok(Connection { peer, password, hashes, vk_token, workers })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn open_link_imports_hidden_fields() {
        let link = parse("csqtt://connect?v=2&host=server.example&peer=443&password=a%2Bb&hashes=https%3A%2F%2Fvk.ru%2Fcall%2Fjoin%2Fabcdefghijklmnop+qrstuvwxyzabcdef&power=81").unwrap();
        assert_eq!(link.password, "a+b"); assert_eq!(link.workers, Some(81));
        assert_eq!(link.hashes, ["abcdefghijklmnop", "qrstuvwxyzabcdef"]);
        assert_eq!(link.peer, "server.example:443");
    }
    #[test]
    fn legacy_ipv6_and_token() {
        assert_eq!(parse("csqtt://secret@[2001:db8::1]:443").unwrap().peer, "[2001:db8::1]:443");
        let link = parse("csqtt://connect?v=2&amp;host=server.example&amp;peer=443&amp;password=secret&amp;token=vk1.test&amp;workers=999").unwrap();
        assert_eq!(link.vk_token, "vk1.test"); assert_eq!(link.workers, Some(100));
    }
    #[test]
    fn invalid_links_are_atomic_errors() {
        for query in ["v=2&host=a&peer=0&password=p", "v=2&host=a&peer=443&password=p&token=t&hashes=abcdefghijklmnop", "v=2&host=a&host=b&peer=443&password=p", "v=2&host=a&peer=443&password=%ZZ", "v=2&host=a&peer=443&password=a%7Cb"] {
            assert!(parse(&format!("csqtt://connect?{query}")).is_err());
        }
    }
    #[test]
    fn encrypted_android_format_and_tampering() {
        let digest = Sha256::digest(b"csqtt-chiper-key");
        let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &digest).unwrap());
        let iv = [7u8; 12];
        let mut payload = b"connect?v=2&host=server.example&peer=443&password=secret&token=vk.test&power=40".to_vec();
        key.seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(iv), aead::Aad::empty(), &mut payload).unwrap();
        let mut bytes = iv.to_vec(); bytes.extend(payload);
        let link = parse(&format!("csqtt://{}", general_purpose::URL_SAFE_NO_PAD.encode(&bytes))).unwrap();
        assert_eq!(link.vk_token, "vk.test"); assert_eq!(link.workers, Some(40));
        bytes[20] ^= 1;
        assert!(parse(&format!("csqtt://{}", general_purpose::URL_SAFE_NO_PAD.encode(bytes))).is_err());
    }
}
