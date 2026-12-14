use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

const META_PATH: &str = "/opt/etc/xkeen/subscription-meta.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionMeta {
    #[serde(default = "default_auto_refresh_hours")]
    pub auto_refresh_hours: f64,
    #[serde(default)]
    pub comments: HashMap<String, String>,
}

fn default_auto_refresh_hours() -> f64 {
    1.0
}

impl Default for SubscriptionMeta {
    fn default() -> Self {
        Self {
            auto_refresh_hours: default_auto_refresh_hours(),
            comments: HashMap::new(),
        }
    }
}

fn sanitize_hours(raw: f64) -> f64 {
    if !raw.is_finite() || raw <= 0.0 {
        0.0
    } else {
        raw.clamp(0.1, 744.0)
    }
}

fn sanitize_comments(raw: HashMap<String, String>) -> HashMap<String, String> {
    raw.into_iter()
        .filter_map(|(k, v)| {
            let key = k.trim();
            let val = v.trim();
            if key.is_empty() || key.len() > 160 || val.is_empty() {
                None
            } else {
                let truncated: String = val.chars().take(120).collect();
                Some((key.to_string(), truncated))
            }
        })
        .take(64)
        .collect()
}

pub async fn load_meta() -> SubscriptionMeta {
    let Ok(raw) = tokio::fs::read_to_string(META_PATH).await else {
        return SubscriptionMeta::default();
    };
    match serde_json::from_str::<SubscriptionMeta>(&raw) {
        Ok(mut meta) => {
            meta.auto_refresh_hours = sanitize_hours(meta.auto_refresh_hours);
            meta.comments = sanitize_comments(meta.comments);
            meta
        }
        Err(_) => SubscriptionMeta::default(),
    }
}

pub async fn auto_refresh_interval() -> Option<Duration> {
    let meta = load_meta().await;
    if meta.auto_refresh_hours <= 0.0 {
        None
    } else {
        let secs = (meta.auto_refresh_hours * 3600.0).round().max(360.0) as u64;
        Some(Duration::from_secs(secs))
    }
}

pub async fn get_meta() -> Json<Value> {
    let meta = load_meta().await;
    Json(json!({
        "success": true,
        "autoRefreshHours": meta.auto_refresh_hours,
        "comments": meta.comments,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetaRequest {
    pub auto_refresh_hours: Option<f64>,
    pub comments: Option<HashMap<String, String>>,
}

pub async fn put_meta(Json(payload): Json<UpdateMetaRequest>) -> Json<Value> {
    let mut meta = load_meta().await;
    if let Some(hours) = payload.auto_refresh_hours {
        meta.auto_refresh_hours = sanitize_hours(hours);
    }
    if let Some(comments) = payload.comments {
        meta.comments = sanitize_comments(comments);
    }

    if let Some(parent) = Path::new(META_PATH).parent() {
        if let Err(err) = tokio::fs::create_dir_all(parent).await {
            return Json(json!({ "success": false, "error": err.to_string() }));
        }
    }

    let serialized = match serde_json::to_string_pretty(&meta) {
        Ok(text) => text,
        Err(err) => return Json(json!({ "success": false, "error": err.to_string() })),
    };

    let tmp = format!("{META_PATH}.tmp");
    if let Err(err) = tokio::fs::write(&tmp, serialized).await {
        return Json(json!({ "success": false, "error": err.to_string() }));
    }
    if let Err(err) = tokio::fs::rename(&tmp, META_PATH).await {
        return Json(json!({ "success": false, "error": err.to_string() }));
    }

    Json(json!({
        "success": true,
        "autoRefreshHours": meta.auto_refresh_hours,
        "comments": meta.comments,
    }))
}
