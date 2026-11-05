use serde_json::{json, Value};
use std::collections::HashSet;

pub(crate) const REMOVED: &str = "xkeenSubscriptionRemoved";

fn belongs(tag: &str, id: &str) -> bool {
    if id == "legacy" { tag.strip_prefix("sub-").is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit())) }
    else { tag.starts_with(&format!("sub-{id}-")) }
}

fn identity(node: &Value) -> Value {
    let settings = &node["settings"];
    let endpoint = settings.pointer("/vnext/0").or_else(|| settings.pointer("/servers/0")).unwrap_or(settings);
    json!([node["protocol"], endpoint["address"], endpoint["port"],
        endpoint.pointer("/users/0/id").unwrap_or(&endpoint["id"])])
}

fn contains(value: &Value, tag: &str) -> bool {
    match value {
        Value::String(s) => s == tag,
        Value::Array(a) => a.iter().any(|v| contains(v, tag)),
        Value::Object(o) => o.values().any(|v| contains(v, tag)),
        _ => false,
    }
}

pub(crate) fn prune_unused(config: &mut Value) -> bool {
    let Some(all) = config["outbounds"].as_array() else { return false; };
    let retained: Vec<Value> = all.iter().filter(|node| {
        let Some(tag) = node["tag"].as_str() else { return true; };
        node[REMOVED] != true || contains(&config["routing"], tag)
            || all.iter().any(|other| other["tag"] != tag && contains(other, tag))
    }).cloned().collect();
    if retained.len() == all.len() { return false; }
    config["outbounds"] = json!(retained);
    true
}

/// Keep routing identities independent of subscription ordering. Removed but
/// referenced handlers remain usable until the owner explicitly replaces them.
pub(crate) fn merge(config: &Value, id: &str, generated: Vec<Value>) -> Result<Vec<Value>, String> {
    let all = config["outbounds"].as_array().ok_or("Нет outbounds Xray")?;
    let old: Vec<&Value> = all.iter().filter(|n| n["tag"].as_str().is_some_and(|t| belongs(t, id))).collect();
    let mut used = HashSet::new();
    let mut reserved: HashSet<String> = all.iter().filter_map(|n| n["tag"].as_str().map(str::to_owned)).collect();
    let mut output = Vec::new();
    for mut node in generated {
        let matches = |by_name: bool| old.iter().enumerate().filter(|(i, before)| !used.contains(i) &&
            if by_name { node["xkeenDisplayName"].as_str().is_some_and(|s| !s.is_empty()) && before["xkeenDisplayName"] == node["xkeenDisplayName"] && before["protocol"] == node["protocol"] }
            else { identity(before) == identity(&node) }).map(|(i, _)| i).collect::<Vec<_>>();
        let exact = matches(false);
        let named = matches(true);
        let found = if exact.len() == 1 { Some(exact[0]) } else if named.len() == 1 { Some(named[0]) } else { None };
        let tag = if let Some(i) = found {
            used.insert(i);
            old[i]["tag"].as_str().unwrap().to_owned()
        } else {
            let prefix = if id == "legacy" { "sub-".to_owned() } else { format!("sub-{id}-") };
            (1..).map(|i| format!("{prefix}{i:02}")).find(|t| reserved.insert(t.clone())).unwrap()
        };
        node["tag"] = json!(tag);
        node.as_object_mut().ok_or("Некорректный узел")?.remove(REMOVED);
        output.push(node);
    }
    for (i, before) in old.iter().enumerate() {
        if used.contains(&i) { continue; }
        let tag = before["tag"].as_str().unwrap();
        // Also preserve explicit balancer fallback/selector and chained handlers.
        let referenced = contains(&config["routing"], tag) || all.iter().any(|n| n["tag"] != tag && contains(n, tag));
        if referenced {
            let mut archived = (**before).clone();
            archived[REMOVED] = json!(true);
            output.push(archived);
        }
    }
    output.extend(all.iter().filter(|n| !n["tag"].as_str().is_some_and(|t| belongs(t, id))).cloned());
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn node(tag: &str, address: &str) -> Value { json!({"tag":tag,"protocol":"vless","settings":{"address":address,"port":443,"id":"client"},"xkeenDisplayName":address}) }
    #[test]
    fn reorder_and_removal_never_redirect_rules() {
        let config = json!({"outbounds":[node("sub-01","a"),node("sub-02","b"),node("sub-03","deleted")],"routing":{"rules":[{"outboundTag":"sub-03"}]}});
        let merged = merge(&config,"legacy",vec![node("ignored","b"),node("ignored","a"),node("ignored","new")]).unwrap();
        assert_eq!(merged[0]["tag"],"sub-02"); assert_eq!(merged[1]["tag"],"sub-01"); assert_eq!(merged[2]["tag"],"sub-04");
        assert_eq!(merged[3][REMOVED],true); assert_eq!(config["routing"]["rules"][0]["outboundTag"],"sub-03");
    }
    #[test]
    fn archive_is_revived_or_collected_when_unused() {
        let mut archived = node("sub-01","a"); archived[REMOVED]=json!(true);
        let config=json!({"outbounds":[archived],"routing":{"rules":[]}});
        assert!(merge(&config,"legacy",vec![]).unwrap().is_empty());
        let revived=merge(&config,"legacy",vec![node("ignored","a")]).unwrap();
        assert_eq!(revived[0]["tag"],"sub-01"); assert!(revived[0].get(REMOVED).is_none());
    }
    #[test]
    fn credentials_can_rotate_without_losing_the_named_node() {
        let config=json!({"outbounds":[node("sub-01","a")]});
        let mut changed=node("ignored","b");changed["xkeenDisplayName"]=json!("a");
        assert_eq!(merge(&config,"legacy",vec![changed]).unwrap()[0]["tag"],"sub-01");
    }
    #[test]
    fn replacing_last_reference_collects_only_the_archived_handler() {
        let mut archived=node("sub-02","gone");archived[REMOVED]=json!(true);
        let mut config=json!({"outbounds":[node("sub-01","a"),archived],"routing":{"rules":[{"outboundTag":"sub-02"}]}});
        assert!(!prune_unused(&mut config));
        config["routing"]["rules"][0]["outboundTag"]=json!("sub-01");
        assert!(prune_unused(&mut config));assert_eq!(config["outbounds"].as_array().unwrap().len(),1);
    }
}
