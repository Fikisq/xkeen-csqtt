use serde_json::{json, Value};

pub(crate) fn notice(uri: &str) -> bool {
    let name = uri.split_once('#').map(|(_, n)| urlencoding::decode(n).unwrap_or_default().to_lowercase()).unwrap_or_default();
    name.contains("приложение не поддерживается") || name.contains("установите incy")
        || name.contains("unsupported application")
}

/// Import connection settings only: Android listeners, DNS and routing must
/// never replace the router owner's configuration.
pub(crate) fn parse(content: &str) -> Result<Vec<Value>, String> {
    let data: Value = serde_json::from_str(content).map_err(|_| "Некорректный JSON подписки")?;
    let profiles = match data { Value::Array(a) => a, Value::Object(_) => vec![data], _ => return Err("Ожидается JSON-профиль Xray".into()) };
    if profiles.is_empty() || profiles.len() > 64 { return Err("Нужно 1–64 профиля Xray".into()); }
    profiles.into_iter().enumerate().map(|(index, profile)| {
        let all = profile["outbounds"].as_array().ok_or("В JSON-профиле нет outbounds Xray")?;
        let proxies: Vec<_> = all.iter().filter(|n| n["protocol"].as_str().is_some_and(|p| !["freedom", "blackhole", "dns", "loopback"].contains(&p))).collect();
        if proxies.len() != 1 { return Err("JSON-профиль должен содержать одно подключение; профили с несколькими выходами требуют отдельной настройки".into()); }
        let mut node = proxies[0].clone();
        if node.pointer("/proxySettings/tag").is_some() || node.pointer("/streamSettings/sockopt/dialerProxy").is_some() {
            return Err("Цепочка исходящих JSON-профиля пока не поддерживается; настройки не изменены".into());
        }
        let endpoint = node["settings"].pointer("/vnext/0").or_else(|| node["settings"].pointer("/servers/0")).unwrap_or(&node["settings"]);
        let address = endpoint["address"].as_str().ok_or("В JSON-профиле нет адреса подключения")?.to_owned();
        if address.is_empty() || ["0.0.0.0", "::"].contains(&address.as_str()) || endpoint["port"].as_u64().is_none_or(|p| p == 0 || p > 65535) {
            return Err("JSON-профиль содержит служебную заглушку вместо сервера".into());
        }
        node["tag"] = json!(format!("imported-{}", index + 1));
        node["xkeenDisplayName"] = json!(profile["remarks"].as_str().or(profile["remark"].as_str()).unwrap_or(&address).chars().filter(|c| !c.is_control()).take(100).collect::<String>());
        Ok(node)
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn imports_transport_without_foreign_routing() {
        let input = json!([{"remarks":"Test","routing":{"rules":[{"outboundTag":"block"}]},"outbounds":[{"tag":"proxy","protocol":"vless","settings":{"vnext":[{"address":"example.org","port":443,"users":[{"id":"u"}]}]},"streamSettings":{"network":"grpc","grpcSettings":{"serviceName":"test"}}},{"protocol":"freedom","tag":"direct"}]}]);
        let nodes = parse(&input.to_string()).unwrap();
        assert_eq!(nodes.len(), 1); assert_eq!(nodes[0]["streamSettings"]["grpcSettings"]["serviceName"], "test");
        assert_eq!(nodes[0]["xkeenDisplayName"], "Test"); assert!(nodes[0]["routing"].is_null());
    }
    #[test]
    fn rejects_ambiguous_or_dangling_profiles() {
        assert!(parse("[]").is_err());
        assert!(parse(r#"{"outbounds":[{"protocol":"vless","proxySettings":{"tag":"missing"}}]}"#).is_err());
        assert!(notice("vless://x@example.org#%D0%A3%D1%81%D1%82%D0%B0%D0%BD%D0%BE%D0%B2%D0%B8%D1%82%D0%B5%20Incy%20%D0%B8%D0%BB%D0%B8%20Happ"));
    }
}
