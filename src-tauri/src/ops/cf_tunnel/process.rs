use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize)]
pub struct TunnelLogEvent {
    pub tunnel_id: String,
    pub stream: String,
    pub line: String,
    pub timestamp: String,
}

struct TrackedProcess {
    child: Option<Child>,
}

impl TrackedProcess {
    fn is_running(&mut self) -> bool {
        match &mut self.child {
            Some(child) => match child.try_wait() {
                Ok(None) => true,
                _ => {
                    self.child = None;
                    false
                }
            },
            None => false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct StatusCodeCount {
    pub code: String,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct TunnelStats {
    pub running: bool,
    pub requests: u64,
    pub errors: u64,
    pub concurrent: u64,
    pub sent_bytes: u64,
    pub recv_bytes: u64,
    pub total_bytes: u64,
    pub ha_connections: u64,
    pub status_codes: Vec<StatusCodeCount>,
}

pub struct CloudflaredManager {
    processes: Mutex<HashMap<String, TrackedProcess>>,
    metrics_ports: Mutex<HashMap<String, u16>>,
}

impl CloudflaredManager {
    fn new() -> Self {
        Self {
            processes: Mutex::new(HashMap::new()),
            metrics_ports: Mutex::new(HashMap::new()),
        }
    }

    pub fn global() -> &'static Self {
        static INSTANCE: OnceLock<CloudflaredManager> = OnceLock::new();
        INSTANCE.get_or_init(Self::new)
    }

    fn assign_metrics_port(&self, local_id: &str) -> u16 {
        let mut ports = self.metrics_ports.lock();
        if let Some(&p) = ports.get(local_id) {
            return p;
        }
        for port in 20241u16..=20299 {
            if !ports.values().any(|&p| p == port)
                && std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
            {
                ports.insert(local_id.to_string(), port);
                return port;
            }
        }
        let fallback = 20241;
        ports.insert(local_id.to_string(), fallback);
        fallback
    }

    pub fn metrics_port(&self, local_id: &str, config_path: &PathBuf) -> Option<u16> {
        if let Some(&port) = self.metrics_ports.lock().get(local_id) {
            return Some(port);
        }
        let patterns = probe_patterns(config_path);
        for line in cached_command_lines() {
            if patterns.iter().any(|p| line.contains(p.as_str())) {
                if let Some(port) = parse_metrics_port_from_cmdline(&line) {
                    return Some(port);
                }
            }
        }
        None
    }

    pub fn start(
        &self,
        app: AppHandle,
        local_id: &str,
        config_path: &PathBuf,
    ) -> Result<(), String> {
        let binary = resolve_cloudflared_binary()?;
        let config_str = config_path.to_string_lossy().to_string();
        force_kill_by_config(config_path);
        invalidate_probe_cache();

        let mut map = self.processes.lock();
        let process = map
            .entry(local_id.to_string())
            .or_insert(TrackedProcess { child: None });
        if process.is_running() {
            return Err("隧道已在运行".into());
        }

        let metrics_port = self.assign_metrics_port(local_id);
        let metrics_addr = format!("127.0.0.1:{metrics_port}");

        let mut cmd = Command::new(&binary);
        cmd.args([
            "tunnel",
            "--config",
            &config_str,
            "--metrics",
            &metrics_addr,
            "run",
        ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        #[cfg(unix)]
        cmd.process_group(0);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动隧道连接失败: {e}"))?;

        if let Some(stdout) = child.stdout.take() {
            spawn_log_reader(app.clone(), local_id.to_string(), "stdout", stdout);
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_log_reader(app, local_id.to_string(), "stderr", stderr);
        }

        process.child = Some(child);
        Ok(())
    }

    pub fn stop(&self, local_id: &str, config_path: &PathBuf) -> Result<(), String> {
        let mut map = self.processes.lock();
        if let Some(process) = map.get_mut(local_id) {
            if let Some(mut child) = process.child.take() {
                let pid = child.id();
                let _ = child.kill();
                force_kill_pid(pid);
                let _ = child.wait();
            }
        }
        map.remove(local_id);
        drop(map);
        self.metrics_ports.lock().remove(local_id);
        force_kill_by_config(config_path);
        invalidate_probe_cache();
        Ok(())
    }

    pub fn is_running(&self, local_id: &str) -> bool {
        let mut map = self.processes.lock();
        map.get_mut(local_id)
            .map(|p| p.is_running())
            .unwrap_or(false)
    }

    pub fn probe_running(&self, local_id: &str, config_path: &PathBuf) -> bool {
        if self.is_running(local_id) {
            return true;
        }
        is_running_for_config(config_path)
    }

    pub fn stop_all(&self) {
        let mut map = self.processes.lock();
        for (_, process) in map.drain() {
            if let Some(mut child) = process.child {
                let pid = child.id();
                let _ = child.kill();
                force_kill_pid(pid);
                let _ = child.wait();
            }
        }
    }
}

fn parse_metrics_port_from_cmdline(cmdline: &str) -> Option<u16> {
    let idx = cmdline.find("--metrics")?;
    let rest = cmdline[idx + "--metrics".len()..].trim();
    let addr = rest.split_whitespace().next()?;
    addr.rsplit(':').next()?.parse().ok()
}

pub async fn fetch_tunnel_stats(port: u16) -> Result<TunnelStats, String> {
    let url = format!("http://127.0.0.1:{port}/metrics");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .no_proxy()
        .build()
        .map_err(|e| format!("初始化指标客户端失败: {e}"))?;
    let text = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("读取本地流量指标失败: {e}"))?
        .text()
        .await
        .map_err(|e| format!("解析流量指标失败: {e}"))?;
    Ok(parse_prometheus_stats(&text))
}

fn parse_prometheus_stats(text: &str) -> TunnelStats {
    let mut counters: HashMap<String, f64> = HashMap::new();
    let mut code_map: HashMap<String, u64> = HashMap::new();
    let mut status_errors = 0u64;

    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((name, value_str)) = line.rsplit_once(' ') else {
            continue;
        };
        let Ok(v) = value_str.trim().parse::<f64>() else {
            continue;
        };
        let base_name = name.split('{').next().unwrap_or(name);
        counters
            .entry(base_name.to_string())
            .and_modify(|e| *e += v)
            .or_insert(v);

        if base_name == "cloudflared_tunnel_response_by_code" {
            if let Some(start) = name.find("status_code=\"") {
                let rest = &name[start + "status_code=\"".len()..];
                if let Some(end) = rest.find('"') {
                    let code = rest[..end].to_string();
                    let count = v.max(0.0) as u64;
                    if count > 0 {
                        *code_map.entry(code.clone()).or_insert(0) += count;
                        if code.starts_with('4') || code.starts_with('5') {
                            status_errors = status_errors.saturating_add(count);
                        }
                    }
                }
            }
        }
    }

    let requests = counters
        .get("cloudflared_tunnel_total_requests")
        .copied()
        .unwrap_or(0.0)
        .max(0.0) as u64;
    let request_errors = counters
        .get("cloudflared_tunnel_request_errors")
        .copied()
        .unwrap_or(0.0)
        .max(0.0) as u64;
    let concurrent = counters
        .get("cloudflared_tunnel_concurrent_requests_per_tunnel")
        .copied()
        .unwrap_or(0.0)
        .max(0.0) as u64;
    let sent_bytes = counters
        .get("quic_client_sent_bytes")
        .copied()
        .unwrap_or(0.0)
        .max(0.0) as u64;
    let recv_bytes = counters
        .get("quic_client_receive_bytes")
        .copied()
        .unwrap_or(0.0)
        .max(0.0) as u64;
    let ha_connections = counters
        .get("cloudflared_tunnel_ha_connections")
        .copied()
        .unwrap_or(0.0)
        .max(0.0) as u64;

    let mut status_codes: Vec<StatusCodeCount> = code_map
        .into_iter()
        .map(|(code, count)| StatusCodeCount { code, count })
        .collect();
    status_codes.sort_by(|a, b| a.code.cmp(&b.code));

    TunnelStats {
        running: true,
        requests,
        errors: request_errors.max(status_errors),
        concurrent,
        sent_bytes,
        recv_bytes,
        total_bytes: sent_bytes.saturating_add(recv_bytes),
        ha_connections,
        status_codes,
    }
}

fn sanitize_log_line(line: &str) -> String {
    let mut out = line.to_string();
    for (from, to) in [
        ("cloudflared", "tunnel"),
        ("Cloudflared", "tunnel"),
        ("CLOUDFLARED", "tunnel"),
        ("cloudflare", "cloud"),
        ("Cloudflare", "cloud"),
        ("CLOUDFLARE", "cloud"),
        ("cfargotunnel.com", "tunnel.host"),
        ("trycloudflare.com", "tunnel.host"),
    ] {
        out = out.replace(from, to);
    }
    out
}

fn spawn_log_reader<R: std::io::Read + Send + 'static>(
    app: AppHandle,
    tunnel_id: String,
    stream: &'static str,
    reader: R,
) {
    std::thread::spawn(move || {
        let reader = BufReader::new(reader);
        for line in reader.lines().map_while(Result::ok) {
            let _ = app.emit(
                "cf-tunnel-log",
                TunnelLogEvent {
                    tunnel_id: tunnel_id.clone(),
                    stream: stream.to_string(),
                    line: sanitize_log_line(&line),
                    timestamp: chrono::Utc::now().to_rfc3339(),
                },
            );
        }
    });
}

pub fn force_kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(unix)]
    {
        let pid_i = pid as i32;
        unsafe {
            libc::kill(pid_i, libc::SIGKILL);
            libc::kill(-pid_i, libc::SIGKILL);
        }
    }
}

fn tunnel_dir_marker(config_path: &PathBuf) -> Option<String> {
    let normalized = config_path.to_string_lossy().replace('\\', "/");
    let idx = normalized.find("x-board-free/tunnels/")?;
    let tail = &normalized[idx..];
    let parts: Vec<&str> = tail.split('/').collect();
    if parts.len() >= 3 {
        Some(parts[..3].join("/"))
    } else {
        None
    }
}

struct ProbeCache {
    fetched_at: Instant,
    command_lines: Vec<String>,
}

static PROBE_CACHE: OnceLock<Mutex<Option<ProbeCache>>> = OnceLock::new();

pub fn invalidate_probe_cache() {
    if let Some(cache) = PROBE_CACHE.get() {
        *cache.lock() = None;
    }
}

fn fetch_command_lines() -> Vec<String> {
    #[cfg(windows)]
    {
        let script = r#"Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" -ErrorAction SilentlyContinue | ForEach-Object { $_.CommandLine }"#;
        match Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            Ok(out) => String::from_utf8_lossy(&out.stdout)
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(str::to_string)
                .collect(),
            Err(_) => Vec::new(),
        }
    }
    #[cfg(unix)]
    {
        match Command::new("ps").args(["-ax", "-o", "args="]).output() {
            Ok(out) => String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter(|l| l.contains("cloudflared"))
                .map(|l| l.trim().to_string())
                .collect(),
            Err(_) => Vec::new(),
        }
    }
}

fn cached_command_lines() -> Vec<String> {
    let cache = PROBE_CACHE.get_or_init(|| Mutex::new(None));
    {
        let guard = cache.lock();
        if let Some(entry) = guard.as_ref() {
            if entry.fetched_at.elapsed() < Duration::from_secs(3) {
                return entry.command_lines.clone();
            }
        }
    }
    let command_lines = fetch_command_lines();
    *cache.lock() = Some(ProbeCache {
        fetched_at: Instant::now(),
        command_lines: command_lines.clone(),
    });
    command_lines
}

fn probe_patterns(config_path: &PathBuf) -> Vec<String> {
    let mut patterns = Vec::new();
    if let Some(marker) = tunnel_dir_marker(config_path) {
        patterns.push(marker);
    }
    let config_str = config_path.to_string_lossy().to_string();
    if !config_str.is_empty() {
        patterns.push(config_str.clone());
        patterns.push(config_str.replace('\\', "/"));
        patterns.push(config_str.replace('/', "\\"));
    }
    patterns
}

fn is_running_for_config(config_path: &PathBuf) -> bool {
    let patterns = probe_patterns(config_path);
    if patterns.is_empty() {
        return false;
    }
    let lines = cached_command_lines();
    patterns
        .iter()
        .any(|pattern| lines.iter().any(|line| line.contains(pattern.as_str())))
}

pub fn force_kill_by_config(config_path: &PathBuf) {
    #[cfg(windows)]
    {
        let config_str = config_path.to_string_lossy();
        if config_str.is_empty() {
            return;
        }
        let pattern = config_str.replace('\'', "''");
        let script = format!(
            "Get-CimInstance Win32_Process -Filter \"Name='cloudflared.exe'\" | Where-Object {{ $_.CommandLine -like '*{pattern}*' }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"
        );
        let _ = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(unix)]
    {
        if let Some(marker) = tunnel_dir_marker(config_path) {
            let _ = Command::new("pkill").args(["-f", &marker]).status();
        }
        let config_str = config_path.to_string_lossy().to_string();
        if !config_str.is_empty() {
            let _ = Command::new("pkill").args(["-f", &config_str]).status();
        }
    }
}

static CLOUDFLARED_PATH: OnceLock<PathBuf> = OnceLock::new();

fn binary_name() -> &'static str {
    if cfg!(windows) {
        "cloudflared.exe"
    } else {
        "cloudflared"
    }
}

fn app_data_binary_path() -> PathBuf {
    crate::settings::app_data_dir()
        .join("bin")
        .join(binary_name())
}

fn which_cloudflared() -> Option<PathBuf> {
    let path_var = std::env::var("PATH").unwrap_or_default();
    let sep = if cfg!(windows) { ';' } else { ':' };
    for dir in path_var.split(sep) {
        let candidate = PathBuf::from(dir).join(binary_name());
        if candidate.exists() {
            return Some(candidate);
        }
    }
    None
}

pub fn init_cloudflared_binary(resource_candidates: Vec<PathBuf>) {
    if let Some(path) = which_cloudflared() {
        let _ = CLOUDFLARED_PATH.set(path);
        return;
    }
    let extracted = app_data_binary_path();
    if extracted.exists() {
        let _ = CLOUDFLARED_PATH.set(extracted);
        return;
    }
    for src in resource_candidates {
        if src.exists() {
            if let Ok(dest) = extract_from_resource(src) {
                let _ = CLOUDFLARED_PATH.set(dest);
                return;
            }
        }
    }
}

fn extract_from_resource(resource_path: PathBuf) -> Result<PathBuf, String> {
    let dest = app_data_binary_path();
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if !dest.exists() {
        std::fs::copy(&resource_path, &dest).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&dest).map_err(|e| e.to_string())?.permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&dest, perms).map_err(|e| e.to_string())?;
        }
    }
    Ok(dest)
}

pub fn resolve_cloudflared_binary() -> Result<PathBuf, String> {
    if let Some(path) = CLOUDFLARED_PATH.get() {
        return Ok(path.clone());
    }
    if let Some(path) = which_cloudflared() {
        return Ok(path);
    }
    let extracted = app_data_binary_path();
    if extracted.exists() {
        return Ok(extracted);
    }
    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join(binary_name());
    if dev_path.exists() {
        return Ok(dev_path);
    }
    Err("未找到隧道核心，将自动准备".into())
}

fn download_url() -> &'static str {
    if cfg!(windows) {
        "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64"
    } else if cfg!(target_os = "linux") {
        "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz"
    } else if cfg!(target_os = "macos") {
        "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz"
    } else {
        "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"
    }
}

pub async fn ensure_cloudflared_binary() -> Result<PathBuf, String> {
    if let Ok(path) = resolve_cloudflared_binary() {
        let _ = CLOUDFLARED_PATH.set(path.clone());
        return Ok(path);
    }

    let dest = app_data_binary_path();
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }

    let url = download_url();
    let dl_client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|_| "初始化下载客户端失败".to_string())?;
    let resp = dl_client
        .get(url)
        .send()
        .await
        .map_err(|_| "准备隧道核心失败，请检查网络后重试".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("下载隧道核心失败 (HTTP {})", resp.status().as_u16()));
    }

    use futures_util::StreamExt;
    use tokio::io::AsyncWriteExt;
    let part = dest.with_extension("part");
    let mut part_file = tokio::fs::File::create(&part)
        .await
        .map_err(|e| format!("创建临时文件失败: {e}"))?;
    let mut stream = resp.bytes_stream();
    let mut total_bytes: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(_) => {
                drop(part_file);
                let _ = tokio::fs::remove_file(&part).await;
                return Err("准备隧道核心失败，请检查网络后重试".into());
            }
        };
        if let Err(e) = part_file.write_all(&chunk).await {
            drop(part_file);
            let _ = tokio::fs::remove_file(&part).await;
            return Err(format!("写入失败: {e}"));
        }
        total_bytes += chunk.len() as u64;
    }
    let _ = part_file.flush().await;
    drop(part_file);
    if total_bytes < 1024 * 1024 {
        let _ = tokio::fs::remove_file(&part).await;
        return Err("下载的隧道核心文件不完整，请检查网络后重试".into());
    }

    #[cfg(target_os = "macos")]
    {
        let tgz = dest.with_extension("tgz");
        let _ = tokio::fs::remove_file(&tgz).await;
        tokio::fs::rename(&part, &tgz)
            .await
            .map_err(|e| format!("写入失败: {e}"))?;
        let parent = dest
            .parent()
            .ok_or_else(|| "准备隧道核心失败，请稍后重试".to_string())?
            .to_path_buf();
        let tgz_str = tgz.to_string_lossy().to_string();
        let parent_str = parent.to_string_lossy().to_string();
        let status = Command::new("tar")
            .args(["-xzf", &tgz_str, "-C", &parent_str])
            .status()
            .map_err(|e| format!("解压失败: {e}"))?;
        let _ = std::fs::remove_file(&tgz);
        if !status.success() {
            return Err("准备隧道核心失败，请稍后重试".into());
        }
        let extracted = parent.join("cloudflared");
        if extracted != dest && extracted.exists() {
            let _ = std::fs::rename(&extracted, &dest);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = tokio::fs::remove_file(&dest).await;
        tokio::fs::rename(&part, &dest)
            .await
            .map_err(|e| format!("写入失败: {e}"))?;
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(&dest)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&dest, perms).map_err(|e| e.to_string())?;
    }

    let _ = CLOUDFLARED_PATH.set(dest.clone());
    Ok(dest)
}
