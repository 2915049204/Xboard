use reqwest::Method;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::sync::LazyLock;
use std::time::Duration;

const DEFAULT_API_BASE: &str = match option_env!("XB_API_BASE") {
    Some(v) if !v.is_empty() => v,
    _ => "",
};

static HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("Xboard-Desktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("初始化云端 HTTP 客户端失败")
});

pub fn api_bases() -> Vec<String> {
    if let Ok(env_val) = std::env::var("XB_API_BASE") {
        let trimmed = env_val.trim().trim_end_matches('/').to_string();
        if !trimmed.is_empty() {
            return vec![trimmed];
        }
    }
    if let Some(saved) = crate::settings::get_setting("cloud_api_base") {
        let trimmed = saved.trim().trim_end_matches('/').to_string();
        if !trimmed.is_empty() {
            return vec![trimmed];
        }
    }
    if cfg!(debug_assertions) {
        vec!["http://localhost:5174".to_string()]
    } else if DEFAULT_API_BASE.trim().is_empty() {
        Vec::new()
    } else {
        vec![DEFAULT_API_BASE.trim().trim_end_matches('/').to_string()]
    }
}

pub(super) fn current_device_name() -> String {
    for key in ["COMPUTERNAME", "HOSTNAME", "HOST"] {
        if let Ok(value) = std::env::var(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return trimmed.chars().take(120).collect();
            }
        }
    }
    let user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default();
    let label = match current_platform() {
        "mac" => "Mac",
        "windows" => "Windows PC",
        "linux" => "Linux",
        _ => "Desktop",
    };
    if user.trim().is_empty() {
        label.to_string()
    } else {
        format!("{label} ({})", user.trim())
    }
}

pub(super) fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "mac"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "other"
    }
}

pub(super) fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let keep = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if keep {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn extract_error_message(status: reqwest::StatusCode, raw: &str) -> String {
    if let Ok(val) = serde_json::from_str::<Value>(raw) {
        if let Some(msg) = val.get("message").and_then(|v| v.as_str()) {
            let trimmed = msg.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    format!("云端服务返回 HTTP {}", status.as_u16())
}

pub async fn request_json<T: DeserializeOwned>(
    method: Method,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> Result<T, String> {
    let bases = api_bases();
    if bases.is_empty() {
        return Err("未配置云服务。请设置 XB_API_BASE 指向自建后台，重启后再试。本地功能无需登录。".into());
    }
    let device_name_header = url_encode(&current_device_name());
    let platform = current_platform();
    let mut last_err = String::from("无法连接云端服务");

    for base in bases {
        let url = format!("{base}{path}");
        let mut req = HTTP_CLIENT
            .request(method.clone(), &url)
            .header("X-Device-Name", &device_name_header)
            .header("X-Device-Platform", platform);
        if let Some(tok) = token {
            let trimmed = tok.trim();
            if !trimmed.is_empty() {
                req = req.header("Authorization", format!("Bearer {trimmed}"));
            }
        }
        if let Some(payload) = body.as_ref() {
            req = req.json(payload);
        }
        match req.send().await {
            Ok(resp) => {
                let status = resp.status();
                let text = resp.text().await.unwrap_or_default();
                if !status.is_success() {
                    if status.as_u16() == 404 && base.starts_with("http://") {
                        last_err = extract_error_message(status, &text);
                        continue;
                    }
                    if path == "/api/cloud/auth/me" && matches!(status.as_u16(), 401 | 403) {
                        return Err("AUTH_EXPIRED: 登录凭据已失效".into());
                    }
                    return Err(extract_error_message(status, &text));
                }
                return serde_json::from_str::<T>(&text).map_err(|e| {
                    if let Ok(val) = serde_json::from_str::<Value>(&text) {
                        if let Some(msg) = val.get("message").and_then(|v| v.as_str()) {
                            let trimmed = msg.trim();
                            if !trimmed.is_empty() {
                                return trimmed.to_string();
                            }
                        }
                    }
                    if text.trim_start().starts_with('<') {
                        return "云端服务返回了非 JSON 页面，请检查当前环境的服务端是否正常".to_string();
                    }
                    format!("解析云端响应失败: {e}")
                });
            }
            Err(e) => {
                last_err = if e.is_timeout() {
                    "连接云端超时，请检查网络后重试".to_string()
                } else {
                    "无法连接云端服务，请检查网络后重试".to_string()
                };
            }
        }
    }
    Err(last_err)
}
