use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudUser {
    pub id: i64,
    pub username: String,
    pub nickname: Option<String>,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudDevice {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub last_seen: Option<String>,
    pub current: bool,
    #[serde(default)]
    pub ip: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudLoginLog {
    pub id: i64,
    pub action: String,
    pub device_name: String,
    pub platform: String,
    #[serde(default)]
    pub ip: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudAd {
    pub id: i64,
    pub title: String,
    pub slot: String,
    pub content: String,
    pub link: String,
    pub image: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct CloudRelease {
    pub id: i64,
    pub version: String,
    pub platform: String,
    pub channel: String,
    pub filename: String,
    pub notes: String,
    pub force_update: bool,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub signature: String,
    pub download_url: String,
    pub local_download_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudNote {
    pub id: String,
    pub title: String,
    pub content: String,
    pub pinned: bool,
    pub deleted: bool,
    pub updated_ms: i64,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub parent_id: String,
}
