use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::LazyLock;

/// 应用数据目录：%LOCALAPPDATA%/x-board-free/
pub fn app_data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("x-board-free")
}

pub fn app_db_path() -> PathBuf {
    app_data_dir().join("app.db")
}

static DB_INIT: LazyLock<()> = LazyLock::new(|| {
    if let Err(e) = init_app_db() {
        eprintln!("初始化数据库失败: {e}");
    }
});

static WAL_INIT: std::sync::OnceLock<()> = std::sync::OnceLock::new();

/// 打开 SQLite 连接并确保表结构存在
pub fn open_app_db() -> Result<Connection, String> {
    let _ = &*DB_INIT;
    let dir = app_data_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
    let conn = Connection::open(app_db_path()).map_err(|e| format!("打开数据库失败: {e}"))?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(5000));
    WAL_INIT.get_or_init(|| {
        let _ = conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    });
    Ok(conn)
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, String> {
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?1",
            params![table],
            |r| r.get(0),
        )
        .map_err(|e| format!("检查表结构失败: {e}"))?;
    Ok(count > 0)
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| format!("检查表结构失败: {e}"))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("检查表结构失败: {e}"))?;
    for name in rows.flatten() {
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn json_value_to_string(val: &serde_json::Value) -> String {
    match val {
        serde_json::Value::Bool(b) => b.to_string(),
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Number(n) => n.to_string(),
        other => other.to_string(),
    }
}

/// 旧版 app_settings(id + JSON data) -> key/value
fn migrate_app_settings(conn: &Connection) -> Result<(), String> {
    if !table_exists(conn, "app_settings")? {
        return Ok(());
    }
    if column_exists(conn, "app_settings", "key")? {
        return Ok(());
    }

    if column_exists(conn, "app_settings", "data")? {
        let json: Option<String> = conn
            .query_row(
                "SELECT data FROM app_settings ORDER BY id DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .ok();

        conn.execute_batch(
            "CREATE TABLE app_settings_new (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );",
        )
        .map_err(|e| format!("迁移设置表失败: {e}"))?;

        if let Some(data) = json {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&data) {
                if let Some(obj) = value.as_object() {
                    for (k, val) in obj {
                        let text = json_value_to_string(val);
                        conn.execute(
                            "INSERT INTO app_settings_new (key, value) VALUES (?1, ?2)",
                            params![k, text],
                        )
                        .map_err(|e| format!("迁移设置数据失败: {e}"))?;
                    }
                }
            }
        }

        conn.execute_batch(
            "DROP TABLE app_settings;
             ALTER TABLE app_settings_new RENAME TO app_settings;",
        )
        .map_err(|e| format!("迁移设置表失败: {e}"))?;
    }

    Ok(())
}

/// database_name -> database，补齐缺失列
fn migrate_connection_profiles(conn: &Connection) -> Result<(), String> {
    if !table_exists(conn, "connection_profiles")? {
        return Ok(());
    }

    if !column_exists(conn, "connection_profiles", "database")? {
        conn.execute(
            "ALTER TABLE connection_profiles ADD COLUMN database TEXT",
            [],
        )
        .map_err(|e| format!("迁移连接表失败: {e}"))?;
        if column_exists(conn, "connection_profiles", "database_name")? {
            conn.execute(
                "UPDATE connection_profiles SET database = database_name WHERE database IS NULL",
                [],
            )
            .map_err(|e| format!("迁移连接数据失败: {e}"))?;
        }
    }

    for (col, typedef) in [
        ("username", "TEXT NOT NULL DEFAULT ''"),
        ("password", "TEXT NOT NULL DEFAULT ''"),
        ("redis_db", "INTEGER"),
        ("created_at", "TEXT NOT NULL DEFAULT (datetime('now'))"),
        ("owner_id", "TEXT NOT NULL DEFAULT ''"),
    ] {
        if !column_exists(conn, "connection_profiles", col)? {
            conn.execute(
                &format!("ALTER TABLE connection_profiles ADD COLUMN {col} {typedef}"),
                [],
            )
            .map_err(|e| format!("迁移连接表失败: {e}"))?;
        }
    }

    Ok(())
}

fn migrate_schema(conn: &Connection) -> Result<(), String> {
    migrate_app_settings(conn)?;
    migrate_connection_profiles(conn)?;
    Ok(())
}

fn init_app_db() -> Result<(), String> {
    let conn = {
        let dir = app_data_dir();
        fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
        Connection::open(app_db_path()).map_err(|e| format!("打开数据库失败: {e}"))?
    };
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cf_tunnels (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            tunnel_id TEXT NOT NULL,
            local_port INTEGER NOT NULL,
            subdomain TEXT NOT NULL,
            hostname TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'stopped',
            dns_record_id TEXT,
            config_path TEXT NOT NULL DEFAULT '',
            credentials_path TEXT NOT NULL DEFAULT '',
            credentials_json TEXT,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS connection_profiles (
            id TEXT PRIMARY KEY,
            profile_type TEXT NOT NULL,
            name TEXT NOT NULL,
            host TEXT NOT NULL,
            port INTEGER NOT NULL,
            username TEXT NOT NULL DEFAULT '',
            password TEXT NOT NULL DEFAULT '',
            database TEXT,
            redis_db INTEGER,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );",
    )
    .map_err(|e| format!("初始化表结构失败: {e}"))?;
    migrate_schema(&conn)?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct AppSettings {
    pub theme: String,
    #[serde(default = "default_accent")]
    pub accent: String,
    pub tray_enabled: bool,
    pub minimize_to_tray: bool,
    pub close_to_tray: bool,
    pub launch_at_startup: bool,
    pub home_view_mode: String,
    #[serde(default = "default_menu_layout")]
    pub menu_layout: String,
    #[serde(default = "default_ai_provider")]
    pub ai_provider: String,
    #[serde(default)]
    pub ai_api_key: String,
    #[serde(default)]
    pub ai_base_url: String,
    #[serde(default)]
    pub ai_model: String,
    #[serde(default)]
    pub ai_confirm_query: bool,
    #[serde(default = "default_true")]
    pub ai_confirm_insert: bool,
    #[serde(default = "default_true")]
    pub ai_confirm_update: bool,
    #[serde(default = "default_true")]
    pub ai_confirm_delete: bool,
    #[serde(default)]
    pub ai_auto_redis: bool,
    #[serde(default = "default_true")]
    pub show_table_comments: bool,
}

fn default_true() -> bool {
    true
}

fn default_menu_layout() -> String {
    "top".into()
}

fn default_accent() -> String {
    "ink".into()
}

fn default_ai_provider() -> String {
    "deepseek".into()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "light".into(),
            accent: default_accent(),
            tray_enabled: true,
            minimize_to_tray: true,
            close_to_tray: true,
            launch_at_startup: false,
            home_view_mode: "zen".into(),
            menu_layout: default_menu_layout(),
            ai_provider: default_ai_provider(),
            ai_api_key: String::new(),
            ai_base_url: "https://api.deepseek.com".into(),
            ai_model: "deepseek-chat".into(),
            ai_confirm_query: false,
            ai_confirm_insert: true,
            ai_confirm_update: true,
            ai_confirm_delete: true,
            ai_auto_redis: false,
            show_table_comments: true,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub tauri_version: String,
    pub os: String,
    pub arch: String,
}

#[tauri::command]
pub fn get_settings() -> Result<AppSettings, String> {
    let conn = open_app_db()?;
    let mut settings = AppSettings::default();
    let mut stmt = conn
        .prepare("SELECT key, value FROM app_settings")
        .map_err(|e| format!("读取设置失败: {e}"))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| format!("读取设置失败: {e}"))?;
    for row in rows {
        let (k, v) = row.map_err(|e| format!("读取设置失败: {e}"))?;
        match k.as_str() {
            "theme" => settings.theme = v,
            "accent" => settings.accent = v,
            "tray_enabled" => settings.tray_enabled = v == "true",
            "minimize_to_tray" => settings.minimize_to_tray = v == "true",
            "close_to_tray" => settings.close_to_tray = v == "true",
            "launch_at_startup" => settings.launch_at_startup = v == "true",
            "home_view_mode" => settings.home_view_mode = v,
            "menu_layout" => settings.menu_layout = v,
            "ai_provider" => settings.ai_provider = v,
            "ai_api_key" => settings.ai_api_key = crate::crypto::local_decrypt(&v).unwrap_or(v),
            "ai_base_url" => settings.ai_base_url = v,
            "ai_model" => settings.ai_model = v,
            "ai_confirm_query" => settings.ai_confirm_query = v == "true",
            "ai_confirm_insert" => settings.ai_confirm_insert = v != "false",
            "ai_confirm_update" => settings.ai_confirm_update = v != "false",
            "ai_confirm_delete" => settings.ai_confirm_delete = v != "false",
            "ai_auto_redis" => settings.ai_auto_redis = v == "true",
            "show_table_comments" => settings.show_table_comments = v == "true",
            _ => {}
        }
    }
    Ok(settings)
}

#[tauri::command]
pub fn save_settings(app: tauri::AppHandle, settings: AppSettings) -> Result<AppSettings, String> {
    let previous = get_settings().unwrap_or_default();
    if previous.launch_at_startup != settings.launch_at_startup {
        set_launch_at_startup(settings.launch_at_startup)?;
    }
    let conn = open_app_db()?;
    let pairs = [
        ("theme", settings.theme.clone()),
        ("accent", settings.accent.clone()),
        ("tray_enabled", settings.tray_enabled.to_string()),
        ("minimize_to_tray", settings.minimize_to_tray.to_string()),
        ("close_to_tray", settings.close_to_tray.to_string()),
        ("launch_at_startup", settings.launch_at_startup.to_string()),
        ("home_view_mode", settings.home_view_mode.clone()),
        ("menu_layout", settings.menu_layout.clone()),
        ("ai_provider", settings.ai_provider.clone()),
        ("ai_api_key", crate::crypto::local_encrypt(&settings.ai_api_key)?),
        ("ai_base_url", settings.ai_base_url.clone()),
        ("ai_model", settings.ai_model.clone()),
        ("ai_confirm_query", settings.ai_confirm_query.to_string()),
        ("ai_confirm_insert", settings.ai_confirm_insert.to_string()),
        ("ai_confirm_update", settings.ai_confirm_update.to_string()),
        ("ai_confirm_delete", settings.ai_confirm_delete.to_string()),
        ("ai_auto_redis", settings.ai_auto_redis.to_string()),
        ("show_table_comments", settings.show_table_comments.to_string()),
    ];
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("开启事务失败: {e}"))?;
    for (k, v) in pairs {
        tx.execute(
            "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![k, v],
        )
        .map_err(|e| format!("保存设置失败: {e}"))?;
    }
    tx.commit().map_err(|e| format!("提交设置失败: {e}"))?;
    if previous.tray_enabled != settings.tray_enabled {
        crate::tray::apply_tray(&app);
    }
    Ok(settings)
}

#[tauri::command]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        name: "Xboard Free".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        tauri_version: tauri::VERSION.into(),
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
    }
}

/// 读取任意键值（供 env 等模块使用）
pub fn get_setting(key: &str) -> Option<String> {
    let conn = open_app_db().ok()?;
    conn.query_row(
        "SELECT value FROM app_settings WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .ok()
}

/// 写入任意键值
pub fn set_setting(key: &str, value: &str) -> Result<(), String> {
    let conn = open_app_db()?;
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| format!("保存设置失败: {e}"))?;
    Ok(())
}

#[cfg(windows)]
fn set_launch_at_startup(enabled: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败: {e}"))?;
    let exe_str = exe.to_string_lossy().replace('"', "");
    let exe_quoted = format!("\"{exe_str}\"");
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    let mut cmd = crate::win_process::sys_cmd("reg");
    let out = if enabled {
        cmd.args(["add", key, "/v", "Xboard Free", "/t", "REG_SZ", "/d", &exe_quoted, "/f"])
            .output()
            .map_err(|e| format!("设置开机自启失败: {e}"))?
    } else {
        cmd.args(["delete", key, "/v", "Xboard Free", "/f"])
            .output()
            .map_err(|e| format!("取消开机自启失败: {e}"))?
    };
    if enabled && !out.status.success() {
        return Err(format!(
            "设置开机自启失败: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn set_launch_at_startup(enabled: bool) -> Result<(), String> {
    use std::process::Command;
    let home = dirs::home_dir().ok_or_else(|| "无法获取用户目录".to_string())?;
    let plist_path = home.join("Library/LaunchAgents/com.xboard.free.plist");
    let label = "com.xboard.free";
    let uid = Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "501".into());
    let domain = format!("gui/{uid}");
    let _ = Command::new("launchctl")
        .args(["bootout", &domain, label])
        .output();
    if !enabled {
        let _ = std::fs::remove_file(&plist_path);
        return Ok(());
    }
    let target = launch_target()?;
    let body = launch_agent_plist(label, &target);
    if let Some(parent) = plist_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建登录项目录失败: {e}"))?;
    }
    std::fs::write(&plist_path, body).map_err(|e| format!("写入登录项失败: {e}"))?;
    let status = Command::new("launchctl")
        .args(["bootstrap", &domain, &plist_path.to_string_lossy()])
        .status()
        .map_err(|e| format!("注册开机自启失败: {e}"))?;
    if !status.success() {
        let _ = Command::new("launchctl")
            .args(["load", "-w", &plist_path.to_string_lossy()])
            .status();
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn launch_target() -> Result<std::path::PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败: {e}"))?;
    let macos_dir = exe.parent();
    if let Some(macos) = macos_dir {
        if macos.file_name().and_then(|n| n.to_str()) == Some("MacOS") {
            if let Some(bundle) = macos.parent().and_then(|p| p.parent()) {
                if bundle.extension().and_then(|e| e.to_str()) == Some("app") {
                    return Ok(bundle.to_path_buf());
                }
            }
        }
    }
    Ok(exe)
}

#[cfg(target_os = "macos")]
fn launch_agent_plist(label: &str, target: &std::path::Path) -> String {
    let escape = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let path = escape(&target.to_string_lossy());
    if target.extension().and_then(|e| e.to_str()) == Some("app") {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/open</string>
    <string>-a</string>
    <string>{path}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#
        )
    } else {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{path}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#
        )
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn set_launch_at_startup(enabled: bool) -> Result<(), String> {
    let home = dirs::home_dir().ok_or_else(|| "无法获取用户目录".to_string())?;
    let dir = home.join(".config/autostart");
    let desktop = dir.join("xboard-free.desktop");
    if !enabled {
        let _ = std::fs::remove_file(desktop);
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建自启目录失败: {e}"))?;
    let body = format!(
        "[Desktop Entry]\nType=Application\nName=Xboard Free\nExec={}\nX-GNOME-Autostart-enabled=true\n",
        exe.display()
    );
    std::fs::write(desktop, body).map_err(|e| format!("写入开机自启失败: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::AppSettings;

    #[test]
    fn legacy_settings_confirm_writes_and_show_comments() {
        let mut loaded: AppSettings = serde_json::from_value(serde_json::json!({
            "theme":"system", "tray_enabled":true, "minimize_to_tray":false,
            "close_to_tray":false, "launch_at_startup":false, "home_view_mode":"zen"
        })).unwrap();
        assert!(loaded.show_table_comments);
        assert!(!loaded.ai_confirm_query && loaded.ai_confirm_insert && loaded.ai_confirm_update
            && loaded.ai_confirm_delete && !loaded.ai_auto_redis);
        loaded.ai_confirm_query = true;
        loaded.ai_confirm_update = false;
        loaded.show_table_comments = false;
        let saved: AppSettings = serde_json::from_value(serde_json::to_value(loaded).unwrap()).unwrap();
        assert!(saved.ai_confirm_query && !saved.ai_confirm_update && saved.ai_confirm_insert && saved.ai_confirm_delete && !saved.show_table_comments);
    }
}
