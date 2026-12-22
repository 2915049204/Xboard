use super::*;
use super::config::*;
use super::installer::current_auth;
use super::paths::*;
use super::registry::*;

pub(super) fn spawn_detached_with_env(
    exe: &Path,
    args: &[String],
    cwd: Option<&Path>,
    envs: &[(&str, &str)],
    stdout_path: &Path,
    stderr_path: &Path,
) -> Result<u32, String> {
    if let Some(p) = stdout_path.parent() {
        let _ = fs::create_dir_all(p);
    }
    let out_file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(stdout_path)
        .map_err(|e| format!("打开日志文件失败: {e}"))?;
    let err_file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(stderr_path)
        .map_err(|e| format!("打开错误日志文件失败: {e}"))?;

    let mut cmd = sys_cmd(exe.as_os_str());
    #[cfg(not(windows))]
    cmd.env("PATH", service_path()?);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::from(out_file))
        .stderr(Stdio::from(err_file));
    for (k, v) in envs {
        cmd.env(k, v);
    }
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let child = cmd.spawn().map_err(|e| format!("启动进程失败: {e}"))?;
    Ok(child.id())
}

pub(super) fn spawn_detached(
    exe: &Path,
    args: &[String],
    cwd: Option<&Path>,
    stdout_path: &Path,
    stderr_path: &Path,
) -> Result<u32, String> {
    spawn_detached_with_env(exe, args, cwd, &[], stdout_path, stderr_path)
}

#[tauri::command]
pub async fn soft_start(soft_id: String, version: Option<String>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || soft_start_sync(soft_id, version))
        .await
        .map_err(|e| format!("启动任务异常: {e}"))?
}

pub(super) fn soft_start_sync(soft_id: String, version: Option<String>) -> Result<String, String> {
    let def = find_module(&soft_id)?;
    if !def.is_service {
        return Err(format!("{} 是运行时工具，不支持后台启动", def.name));
    }

    let target_ver = version
        .filter(|s| !s.trim().is_empty())
        .or_else(|| get_setting(&format!("soft_active_{soft_id}")))
        .or_else(|| {
            def.versions
                .iter()
                .find(|v| find_binary_in_dir(&app_install_dir(&soft_id, v.version), def.bin_name, 3).is_some())
                .map(|v| v.version.to_string())
        })
        .ok_or_else(|| format!("请先安装 {}", def.name))?;

    let (already_running, _) = read_version_running_state(&soft_id, &target_ver);
    if already_running {
        return Ok(format!("{} {} 已在运行中", def.name, target_ver));
    }

    if soft_id == "mysql" && target_ver.starts_with("local:") {
        let loc = super::local_detect::find_local_mysql_by_key(&target_ver)
            .ok_or_else(|| "未找到该本机 MySQL 实例，请刷新列表后重试".to_string())?;
        return super::local_detect::start_local_mysql(&loc);
    }

    let (install_dir, bin) = if target_ver.starts_with("system:") {
        let (dir, bin, _) = detect_system_binary(def).ok_or("未找到系统程序，请刷新软件列表")?;
        (dir, bin)
    } else {
        let dir = app_install_dir(&soft_id, &target_ver);
        let bin = find_binary_in_dir(&dir, def.bin_name, 3)
            .ok_or_else(|| format!("未找到 {} {} 的可执行文件，请重新安装", def.name, target_ver))?;
        (dir, bin)
    };

    let ver_opt = Some(target_ver.as_str());
    ensure_runtime_files_for(&soft_id, ver_opt, Some(&bin))?;

    // 检查是否与同软件其他正在运行的版本发生端口冲突
    if let Some(target_port) = read_configured_port_for(&soft_id, ver_opt, def.default_port) {
        for (other_ver, _) in list_running_versions(&soft_id) {
            if !other_ver.is_empty() && other_ver != target_ver {
                let other_port = read_configured_port_for(&soft_id, Some(&other_ver), def.default_port);
                if other_port == Some(target_port) {
                    return Err(format!(
                        "端口 {target_port} 已被 {} {} 占用，请先在配置文件中为 {} {} 修改端口后再启动",
                        def.name, other_ver, def.name, target_ver
                    ));
                }
            }
        }
    }

    let rt = runtime_dir_for(&soft_id, ver_opt);
    let stdout_log = rt.join("stdout.log");
    let stderr_log = rt.join("stderr.log");

    let pid = match soft_id.as_str() {
        "nginx" => {
            let conf = config_file_path_for("nginx", ver_opt).unwrap();
            let args = vec![
                #[cfg(unix)]
                "-g".into(),
                #[cfg(unix)]
                "daemon off;".into(),
                "-p".into(),
                rt.to_string_lossy().into_owned(),
                "-c".into(),
                conf.to_string_lossy().into_owned(),
            ];
            spawn_detached(&bin, &args, Some(&rt), &stdout_log, &stderr_log)?
        }
        "caddy" => {
            let conf = config_file_path_for("caddy", ver_opt).unwrap();
            let args = vec![
                "run".into(),
                "--config".into(),
                conf.to_string_lossy().into_owned(),
            ];
            spawn_detached(&bin, &args, Some(&rt), &stdout_log, &stderr_log)?
        }
        "apache" => {
            let conf = config_file_path_for("apache", ver_opt).unwrap();
            let args = vec![
                #[cfg(unix)]
                "-DFOREGROUND".into(),
                "-f".into(), conf.to_string_lossy().into_owned(),
            ];
            spawn_detached(&bin, &args, bin.parent(), &stdout_log, &stderr_log)?
        }
        "frankenphp" => {
            let conf = config_file_path_for("frankenphp", ver_opt).unwrap();
            let args = vec![
                "run".into(),
                "--config".into(),
                conf.to_string_lossy().into_owned(),
            ];
            spawn_detached(&bin, &args, Some(&rt), &stdout_log, &stderr_log)?
        }
        "http-serve" => {
            let data_dir = rt.join("data");
            let args = vec![
                "--port".into(),
                "8089".into(),
                data_dir.to_string_lossy().into_owned(),
            ];
            spawn_detached(&bin, &args, Some(&rt), &stdout_log, &stderr_log)?
        }
        "redis" => {
            let conf = config_file_path_for("redis", ver_opt).unwrap();
            // MSYS2/Cygwin 版 redis-server 不识别带盘符的 Windows 路径（如 C:/...），自动修正为相对路径
            if let Ok(text) = fs::read_to_string(&conf) {
                let mut changed = false;
                let fixed: Vec<String> = text
                    .lines()
                    .map(|line| {
                        let t = line.trim();
                        if t.starts_with("dir ") && t.contains(":/") {
                            changed = true;
                            "dir ./data".to_string()
                        } else if t.starts_with("logfile ") && t.contains(":/") {
                            changed = true;
                            "logfile ./redis.log".to_string()
                        } else {
                            line.to_string()
                        }
                    })
                    .collect();
                if changed {
                    let _ = fs::write(&conf, format!("{}\n", fixed.join("\n")));
                }
            }
            let args = vec!["redis.conf".to_string()];
            spawn_detached(&bin, &args, Some(&rt), &stdout_log, &stderr_log)?
        }
        "mysql" => {
            let data_dir = rt.join("data");
            let _ = fs::create_dir_all(&data_dir);
            let conf = config_file_path_for("mysql", ver_opt).unwrap();
            let is_empty = fs::read_dir(&data_dir)
                .map(|mut d| d.next().is_none())
                .unwrap_or(true);
            if is_empty {
                let basedir = bin.parent().and_then(|p| p.parent()).unwrap_or(&install_dir);
                let init_out = sys_cmd(bin.as_os_str())
                    .args([
                        "--initialize-insecure",
                        &format!("--basedir={}", to_slash(basedir)),
                        &format!("--datadir={}", to_slash(&data_dir)),
                    ])
                    .output()
                    .map_err(|e| format!("初始化 MySQL 数据目录失败: {e}"))?;
                if !init_out.status.success() {
                    return Err(format!(
                        "初始化 MySQL 失败: {}",
                        String::from_utf8_lossy(&init_out.stderr).trim()
                    ));
                }
            }
            let init_sql = rt.join("init_reset_pwd.sql");
            let mut args = vec![format!("--defaults-file={}", conf.to_string_lossy())];
            if init_sql.is_file() {
                args.push(format!("--init-file={}", to_slash(&init_sql)));
            }
            let pid = spawn_detached(&bin, &args, bin.parent(), &stdout_log, &stderr_log)?;
            if init_sql.is_file() {
                let port = read_ini_port_for("mysql", ver_opt, 3306);
                wait_tcp_ready(port, 4000);
                let _ = fs::remove_file(&init_sql);
            }
            pid
        }
        "mariadb" => {
            let data_dir = rt.join("data");
            let conf = config_file_path_for("mariadb", ver_opt).unwrap();
            let is_empty = fs::read_dir(&data_dir)
                .map(|mut d| d.next().is_none())
                .unwrap_or(true);
            if is_empty {
                if let Some(install_db) = find_binary_in_dir(&install_dir, "mariadb-install-db.exe", 3) {
                    let init_out = sys_cmd(install_db.as_os_str())
                        .args([&format!("--datadir={}", data_dir.to_string_lossy())])
                        .output()
                        .map_err(|e| format!("初始化 MariaDB 数据目录失败: {e}"))?;
                    if !init_out.status.success() {
                        return Err(format!(
                            "初始化 MariaDB 失败: {}",
                            String::from_utf8_lossy(&init_out.stderr).trim()
                        ));
                    }
                }
            }
            let init_sql = rt.join("init_reset_pwd.sql");
            let mut args = vec![format!("--defaults-file={}", conf.to_string_lossy())];
            if init_sql.is_file() {
                args.push(format!("--init-file={}", to_slash(&init_sql)));
            }
            let pid = spawn_detached(&bin, &args, bin.parent(), &stdout_log, &stderr_log)?;
            if init_sql.is_file() {
                let port = read_ini_port_for("mariadb", ver_opt, 3307);
                wait_tcp_ready(port, 4000);
                let _ = fs::remove_file(&init_sql);
            }
            pid
        }
        "postgresql" => {
            let data_dir = rt.join("data");
            let conf_path = data_dir.join("postgresql.conf");
            // 注意：ensure_runtime_files_for 可能已预先写入了 postgresql.conf，因此必须以 PG_VERSION 判断是否已初始化
            let needs_init = !data_dir.join("PG_VERSION").is_file();
            if needs_init {
                let saved_port = read_configured_port_for("postgresql", ver_opt, Some(5432));
                if data_dir.exists() {
                    let _ = fs::remove_dir_all(&data_dir);
                }
                fs::create_dir_all(&data_dir).map_err(|e| format!("创建 PostgreSQL 数据目录失败: {e}"))?;
                let initdb = find_binary_in_dir(&install_dir, "initdb.exe", 3)
                    .ok_or_else(|| "未找到 initdb".to_string())?;
                let init_out = sys_cmd(initdb.as_os_str())
                    .args([
                        "-D",
                        &data_dir.to_string_lossy(),
                        "-U",
                        "postgres",
                        "--encoding=UTF8",
                        "--no-locale",
                        "-A",
                        "trust",
                    ])
                    .output()
                    .map_err(|e| format!("初始化 PostgreSQL 失败: {e}"))?;
                if !init_out.status.success() {
                    return Err(format!(
                        "初始化 PostgreSQL 失败: {}",
                        String::from_utf8_lossy(&init_out.stderr).trim()
                    ));
                }
                if let Some(p) = saved_port {
                    if let Ok(mut conf_text) = fs::read_to_string(&conf_path) {
                        conf_text.push_str(&format!("\n# Xboard\nlisten_addresses = '127.0.0.1'\nport = {p}\n"));
                        let _ = fs::write(&conf_path, conf_text);
                    }
                }
            }
            // Windows 管理员账号直接启动 postgres.exe 会被拒绝，必须通过 pg_ctl 启动（pg_ctl 会自动降权运行）
            // 注意：绝不能对 pg_ctl start 使用 .output()！因为后台常驻的 postgres.exe 会继承 stdout/stderr 管道句柄，
            // 导致 .output() 永远阻塞等待 EOF。改为重定向到文件并仅等待 pg_ctl 进程本身退出（.status()）。
            if let Some(pg_ctl) = find_binary_in_dir(&install_dir, "pg_ctl.exe", 3) {
                let ctl_out_path = rt.join("pg_ctl_start.log");
                let ctl_out_file = fs::OpenOptions::new()
                    .create(true)
                    .write(true)
                    .truncate(true)
                    .open(&ctl_out_path)
                    .map_err(|e| format!("创建 pg_ctl 日志文件失败: {e}"))?;
                let ctl_err_file = ctl_out_file
                    .try_clone()
                    .map_err(|e| format!("克隆 pg_ctl 日志句柄失败: {e}"))?;
                let status = sys_cmd(pg_ctl.as_os_str())
                    .args([
                        "-D",
                        &data_dir.to_string_lossy(),
                        "-l",
                        &stdout_log.to_string_lossy(),
                        "-w",
                        "-t",
                        "15",
                        "start",
                    ])
                    .current_dir(pg_ctl.parent().unwrap_or(&install_dir))
                    .stdin(Stdio::null())
                    .stdout(Stdio::from(ctl_out_file))
                    .stderr(Stdio::from(ctl_err_file))
                    .status()
                    .map_err(|e| format!("调用 pg_ctl 启动 PostgreSQL 失败: {e}"))?;
                if !status.success() {
                    let ctl_msg = fs::read_to_string(&ctl_out_path).unwrap_or_default();
                    let log_tail = fs::read_to_string(&stdout_log)
                        .ok()
                        .map(|s| {
                            s.lines()
                                .rev()
                                .take(5)
                                .collect::<Vec<_>>()
                                .into_iter()
                                .rev()
                                .collect::<Vec<_>>()
                                .join("\n")
                        })
                        .unwrap_or_default();
                    let detail = [ctl_msg.trim().to_string(), log_tail]
                        .into_iter()
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n");
                    return Err(format!("启动 PostgreSQL 失败:\n{detail}"));
                }
                let postmaster_pid = fs::read_to_string(data_dir.join("postmaster.pid"))
                    .ok()
                    .and_then(|s| s.lines().next().and_then(|l| l.trim().parse::<u32>().ok()))
                    .ok_or_else(|| "PostgreSQL 已启动但未能读取 postmaster.pid".to_string())?;
                postmaster_pid
            } else {
                let args = vec!["-D".into(), data_dir.to_string_lossy().into_owned()];
                spawn_detached(&bin, &args, bin.parent(), &stdout_log, &stderr_log)?
            }
        }
        "minio" => {
            let data_dir = rt.join("data");
            let (_, mut user, mut pass) = current_auth("minio");
            let mut api_addr = ":9000".to_string();
            let mut console_addr = ":9001".to_string();
            if let Some(cfg) = config_file_path_for("minio", ver_opt) {
                if let Ok(text) = fs::read_to_string(&cfg) {
                    for line in text.lines() {
                        let t = line.trim();
                        if t.is_empty() || t.starts_with('#') {
                            continue;
                        }
                        if let Some((k, v)) = t.split_once('=') {
                            let val = v.trim().trim_matches('"').to_string();
                            match k.trim() {
                                "MINIO_ROOT_USER" if !val.is_empty() => user = val,
                                "MINIO_ROOT_PASSWORD" if !val.is_empty() => pass = val,
                                "MINIO_ADDRESS" if !val.is_empty() => api_addr = val,
                                "MINIO_CONSOLE_ADDRESS" if !val.is_empty() => console_addr = val,
                                _ => {}
                            }
                        }
                    }
                }
            }
            let args = vec![
                "server".into(),
                data_dir.to_string_lossy().into_owned(),
                "--address".into(),
                api_addr,
                "--console-address".into(),
                console_addr,
            ];
            let envs = [
                ("MINIO_ROOT_USER", user.as_str()),
                ("MINIO_ROOT_PASSWORD", pass.as_str()),
            ];
            spawn_detached_with_env(&bin, &args, Some(&rt), &envs, &stdout_log, &stderr_log)?
        }
        "rustfs" => {
            let data_dir = rt.join("data");
            let (_, mut user, mut pass) = current_auth("rustfs");
            let mut addr = ":9000".to_string();
            if let Some(cfg) = config_file_path_for("rustfs", ver_opt) {
                if let Ok(text) = fs::read_to_string(&cfg) {
                    for line in text.lines() {
                        let t = line.trim();
                        if t.is_empty() || t.starts_with('#') {
                            continue;
                        }
                        if let Some((k, v)) = t.split_once('=') {
                            let val = v.trim().trim_matches('"').to_string();
                            match k.trim() {
                                "RUSTFS_ACCESS_KEY" if !val.is_empty() => user = val,
                                "RUSTFS_SECRET_KEY" if !val.is_empty() => pass = val,
                                "RUSTFS_ADDRESS" if !val.is_empty() => addr = val,
                                _ => {}
                            }
                        }
                    }
                }
            }
            let args = vec![
                data_dir.to_string_lossy().into_owned(),
                "--address".into(),
                addr,
                "--console-enable".into(),
            ];
            let envs = [
                ("RUSTFS_ACCESS_KEY", user.as_str()),
                ("RUSTFS_SECRET_KEY", pass.as_str()),
            ];
            spawn_detached_with_env(&bin, &args, Some(&rt), &envs, &stdout_log, &stderr_log)?
        }
        "tomcat" => {
            let args = vec!["run".into()];
            spawn_detached(&bin, &args, bin.parent(), &stdout_log, &stderr_log)?
        }
        "mongodb" => {
            let conf = config_file_path_for("mongodb", ver_opt).unwrap();
            let args = vec!["--config".into(), conf.to_string_lossy().into_owned()];
            spawn_detached(&bin, &args, Some(&rt), &stdout_log, &stderr_log)?
        }
        "neo4j" => {
            let args = vec!["console".into()];
            let config = rt.to_string_lossy();
            spawn_detached_with_env(&bin, &args, bin.parent(), &[("NEO4J_CONF", &config)], &stdout_log, &stderr_log)?
        }
        "qdrant" => {
            let conf = config_file_path_for("qdrant", ver_opt).unwrap();
            let args = vec!["--config-path".into(), conf.to_string_lossy().into_owned()];
            spawn_detached(&bin, &args, Some(&rt), &stdout_log, &stderr_log)?
        }
        "memcached" => {
            let mut listen = "127.0.0.1".to_string();
            let mut port = "11211".to_string();
            let mut memory = "64".to_string();
            if let Some(cfg) = config_file_path_for("memcached", ver_opt) {
                if let Ok(text) = fs::read_to_string(&cfg) {
                    for line in text.lines() {
                        let t = line.trim();
                        if t.is_empty() || t.starts_with('#') {
                            continue;
                        }
                        if let Some((k, v)) = t.split_once('=') {
                            let val = v.trim().to_string();
                            match k.trim().to_ascii_lowercase().as_str() {
                                "listen" if !val.is_empty() => listen = val,
                                "port" if !val.is_empty() => port = val,
                                "memory" if !val.is_empty() => memory = val,
                                _ => {}
                            }
                        }
                    }
                }
            }
            let args = vec!["-p".into(), port, "-l".into(), listen, "-m".into(), memory];
            spawn_detached(&bin, &args, bin.parent(), &stdout_log, &stderr_log)?
        }
        "rabbitmq" => {
            let args: Vec<String> = Vec::new();
            let config = rt.join("rabbitmq.conf").to_string_lossy().into_owned();
            spawn_detached_with_env(&bin, &args, bin.parent(), &[("RABBITMQ_CONFIG_FILE", &config)], &stdout_log, &stderr_log)?
        }
        _ => return Err("暂不支持启动该服务".into()),
    };

    let pf = pid_file_for(&soft_id, &target_ver);
    if let Some(parent) = pf.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(&pf, pid.to_string());
    let _ = set_setting(&format!("soft_active_{soft_id}"), &target_ver);

    std::thread::sleep(Duration::from_millis(600));
    if !is_pid_alive(pid) {
        let _ = fs::remove_file(&pf);
        let err_preview = fs::read_to_string(&stderr_log)
            .ok()
            .and_then(|s| s.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n").into())
            .filter(|s: &String| !s.trim().is_empty());
        return Err(match err_preview {
            Some(detail) => format!("{} {} 启动后立即退出:\n{detail}", def.name, target_ver),
            None => format!("{} {} 启动失败，请检查端口占用或日志", def.name, target_ver),
        });
    }

    Ok(format!("{} {} 已启动 (PID {pid})", def.name, target_ver))
}

pub(super) fn kill_single_instance(soft_id: &str, ver: Option<&str>, pid: u32) {
    if soft_id == "postgresql" {
        if let Some(v) = ver {
            let install_dir = app_install_dir("postgresql", v);
            if let Some(pg_ctl) = find_binary_in_dir(&install_dir, "pg_ctl.exe", 3) {
                let data_dir = runtime_dir_for("postgresql", Some(v)).join("data");
                let _ = sys_cmd(pg_ctl.as_os_str())
                    .args(["-D", &data_dir.to_string_lossy(), "-m", "fast", "stop"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                std::thread::sleep(Duration::from_millis(300));
            }
        }
    } else if soft_id == "nginx" {
        if let Some(v) = ver {
            let install_dir = app_install_dir("nginx", v);
            if let Some(bin) = find_binary_in_dir(&install_dir, "nginx.exe", 3) {
                let rt = runtime_dir_for("nginx", Some(v));
                if let Some(conf) = config_file_path_for("nginx", Some(v)) {
                    let _ = sys_cmd(bin.as_os_str())
                        .args([
                            "-p",
                            &rt.to_string_lossy(),
                            "-c",
                            &conf.to_string_lossy(),
                            "-s",
                            "quit",
                        ])
                        .output();
                    std::thread::sleep(Duration::from_millis(300));
                }
            }
        }
    }
    if is_pid_alive(pid) {
        #[cfg(windows)]
        {
            let _ = sys_cmd("taskkill")
                .args(["/F", "/T", "/PID", &pid.to_string()])
                .output();
        }
        #[cfg(not(windows))]
        {
            unsafe {
                libc::kill(pid as libc::pid_t, libc::SIGTERM);
            }
        }
    }
}

#[tauri::command]
pub async fn soft_stop(soft_id: String, version: Option<String>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || soft_stop_sync(soft_id, version))
        .await
        .map_err(|e| format!("停止任务异常: {e}"))?
}

pub(super) fn soft_stop_sync(soft_id: String, version: Option<String>) -> Result<String, String> {
    let def = find_module(&soft_id)?;
    let target_ver = version.filter(|s| !s.trim().is_empty());

    if let Some(ver) = target_ver {
        if soft_id == "mysql" && ver.starts_with("local:") {
            let loc = super::local_detect::find_local_mysql_by_key(&ver)
                .ok_or_else(|| "未找到该本机 MySQL 实例，请刷新列表后重试".to_string())?;
            return super::local_detect::stop_local_mysql(&loc);
        }
        let (running, pid_opt) = read_version_running_state(&soft_id, &ver);
        if !running {
            return Ok(format!("{} {} 未运行", def.name, ver));
        }
        if let Some(pid) = pid_opt {
            kill_single_instance(&soft_id, Some(&ver), pid);
        }
        let _ = fs::remove_file(pid_file_for(&soft_id, &ver));
        // 如果匹配旧版单实例 PID 文件也一并清理
        let legacy_ver = fs::read_to_string(running_ver_file(&soft_id))
            .ok()
            .map(|s| s.trim().to_string());
        if legacy_ver.as_deref() == Some(ver.as_str()) {
            let _ = fs::remove_file(pid_file(&soft_id));
            let _ = fs::remove_file(running_ver_file(&soft_id));
        }
        return Ok(format!("{} {} 已停止", def.name, ver));
    }

    // 未指定版本时，停止该软件所有正在运行的实例
    let running_list = list_running_versions(&soft_id);
    if running_list.is_empty() {
        return Ok(format!("{} 未运行", def.name));
    }
    for (ver, pid) in running_list {
        let v_opt = if ver.is_empty() { None } else { Some(ver.as_str()) };
        kill_single_instance(&soft_id, v_opt, pid);
        if !ver.is_empty() {
            let _ = fs::remove_file(pid_file_for(&soft_id, &ver));
        }
    }
    let _ = fs::remove_file(pid_file(&soft_id));
    let _ = fs::remove_file(running_ver_file(&soft_id));
    Ok(format!("{} 已停止", def.name))
}

#[tauri::command]
pub async fn soft_restart(soft_id: String, version: Option<String>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let _ = soft_stop_sync(soft_id.clone(), version.clone());
        std::thread::sleep(Duration::from_millis(300));
        soft_start_sync(soft_id, version)
    })
    .await
    .map_err(|e| format!("重启任务异常: {e}"))?
}

#[cfg(windows)]
pub(super) fn update_reg_path(hive_key: &str, soft_id: &str, prepend_dir: Option<&str>) -> Result<bool, String> {
    let existing = reg_read_env(hive_key, "Path").unwrap_or_default();
    let app_marker = format!(r"\x-board-free\soft-services\apps\{soft_id}\").to_lowercase();
    let custom_root_marker = default_install_root()
        .join(soft_id)
        .to_string_lossy()
        .trim_end_matches('\\')
        .to_lowercase();
    let custom_ver_dirs: Vec<String> = find_module(soft_id)
        .map(|m| {
            m.versions
                .iter()
                .filter_map(|v| get_setting(&custom_install_dir_key(soft_id, v.version)))
                .map(|d| d.trim().trim_end_matches('\\').to_lowercase())
                .filter(|d| !d.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let target_norm = prepend_dir.map(|d| d.trim_end_matches('\\').to_string());

    let mut parts: Vec<String> = Vec::new();
    if let Some(ref t) = target_norm {
        parts.push(t.clone());
    }
    for seg in existing.split(';') {
        let s = seg.trim();
        if s.is_empty() {
            continue;
        }
        let lower = s.trim_end_matches('\\').to_lowercase();
        if lower.contains(&app_marker)
            || (!custom_root_marker.is_empty() && lower.starts_with(&custom_root_marker))
            || custom_ver_dirs.iter().any(|d| lower.starts_with(d))
        {
            continue;
        }
        if let Some(ref t) = target_norm {
            if s.trim_end_matches('\\').eq_ignore_ascii_case(t) {
                continue;
            }
        }
        parts.push(s.to_string());
    }
    let next = parts.join(";");
    let add = sys_cmd("reg")
        .args([
            "add",
            hive_key,
            "/v",
            "Path",
            "/t",
            "REG_EXPAND_SZ",
            "/d",
            &next,
            "/f",
        ])
        .output()
        .map_err(|e| format!("更新 PATH 失败: {e}"))?;
    Ok(add.status.success())
}

#[cfg(windows)]
pub(super) fn notify_env_changed_async() {
    // 非阻塞通知 Windows 环境变量已更新，让新开终端/Explorer 立刻读到最新值，不阻塞主 UI
    std::thread::spawn(|| {
        let _ = sys_cmd("powershell")
            .args([
                "-NoProfile",
                "-Command",
                r#"Add-Type -Namespace Win32 -Name Native -MemberDefinition '[DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Auto)] public static extern bool SendNotifyMessage(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam);'; [Win32.Native]::SendNotifyMessage([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment') | Out-Null"#,
            ])
            .output();
    });
}

#[cfg(windows)]
pub(super) fn apply_windows_runtime_env(soft_id: &str, bin_dir: &Path, is_system: bool) -> Result<bool, String> {
    const SYS_ENV: &str = r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
    const USR_ENV: &str = r"HKCU\Environment";

    let target = bin_dir.to_string_lossy().trim_end_matches('\\').to_string();
    let root_home = bin_dir
        .parent()
        .unwrap_or(bin_dir)
        .to_string_lossy()
        .trim_end_matches('\\')
        .to_string();

    // Java 同步更新 JAVA_HOME（系统 + 用户）
    if soft_id == "java" {
        let _ = sys_cmd("reg")
            .args(["add", SYS_ENV, "/v", "JAVA_HOME", "/t", "REG_SZ", "/d", &root_home, "/f"])
            .output();
        let _ = sys_cmd("reg")
            .args(["add", USR_ENV, "/v", "JAVA_HOME", "/t", "REG_SZ", "/d", &root_home, "/f"])
            .output();
    }

    // 切回本机原有版本时：清理 Xboard 写入的同模块路径即可；切换到 Xboard 版本时优先写入系统 PATH
    let updated_sys = if is_system {
        let _ = update_reg_path(SYS_ENV, soft_id, None);
        let _ = update_reg_path(USR_ENV, soft_id, None);
        true
    } else {
        let sys_ok = update_reg_path(SYS_ENV, soft_id, Some(&target)).unwrap_or(false);
        if sys_ok {
            let _ = update_reg_path(USR_ENV, soft_id, None);
        } else {
            let usr_ok = update_reg_path(USR_ENV, soft_id, Some(&target))?;
            if !usr_ok {
                return Err("写入用户 PATH 失败".into());
            }
        }
        sys_ok
    };

    notify_env_changed_async();
    Ok(updated_sys)
}

#[cfg(not(windows))]
pub(super) fn upsert_fenced_block(content: &str, start_marker: &str, end_marker: &str, block: Option<&str>) -> String {
    let mut out_lines: Vec<&str> = Vec::new();
    let mut inside = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed == start_marker {
            inside = true;
            continue;
        }
        if trimmed == end_marker {
            inside = false;
            continue;
        }
        if !inside {
            out_lines.push(line);
        }
    }
    while out_lines.last().map(|l| l.trim().is_empty()).unwrap_or(false) {
        out_lines.pop();
    }
    let mut result = out_lines.join("\n");
    if let Some(new_block) = block {
        if !result.is_empty() {
            result.push_str("\n\n");
        }
        result.push_str(start_marker);
        result.push('\n');
        result.push_str(new_block.trim());
        result.push('\n');
        result.push_str(end_marker);
    }
    if !result.is_empty() {
        result.push('\n');
    }
    result
}

#[cfg(not(windows))]
pub(super) fn ensure_shell_sources_xboard_env(home: &Path) {
    const START: &str = "# >>> xboard-env >>>";
    const END: &str = "# <<< xboard-env <<<";
    const BODY: &str = r#"[ -f "$HOME/.xboard/env.sh" ] && source "$HOME/.xboard/env.sh""#;

    let mut targets: Vec<PathBuf> = vec![home.join(".zshrc"), home.join(".zprofile")];
    for extra in [".bash_profile", ".bashrc"] {
        let p = home.join(extra);
        if p.exists() {
            targets.push(p);
        }
    }
    for rc in targets {
        let existing = fs::read_to_string(&rc).unwrap_or_default();
        let next = upsert_fenced_block(&existing, START, END, Some(BODY));
        if next != existing {
            let _ = fs::write(&rc, next);
        }
    }
}

#[cfg(not(windows))]
pub(super) fn apply_windows_runtime_env(soft_id: &str, bin_dir: &Path, is_system: bool) -> Result<bool, String> {
    let Some(home) = dirs::home_dir() else {
        return Err("无法定位用户主目录".into());
    };
    let xboard_dir = home.join(".xboard");
    fs::create_dir_all(&xboard_dir).map_err(|e| format!("创建 ~/.xboard 目录失败: {e}"))?;
    let env_file = xboard_dir.join("env.sh");
    let existing = fs::read_to_string(&env_file).unwrap_or_default();

    let start_marker = format!("# >>> xboard-{soft_id} >>>");
    let end_marker = format!("# <<< xboard-{soft_id} <<<");

    let new_block = if is_system || bin_dir.as_os_str().is_empty() {
        None
    } else {
        let bin_str = bin_dir.to_string_lossy().replace('"', "\\\"");
        let root_home = bin_dir
            .parent()
            .unwrap_or(bin_dir)
            .to_string_lossy()
            .replace('"', "\\\"");
        let body = match soft_id {
            "java" => format!(
                "export JAVA_HOME=\"{root_home}\"\nexport PATH=\"$JAVA_HOME/bin:$PATH\""
            ),
            "golang" => format!(
                "export GOROOT=\"{root_home}\"\nexport PATH=\"$GOROOT/bin:$PATH\""
            ),
            "gradle" => format!(
                "export GRADLE_HOME=\"{root_home}\"\nexport PATH=\"$GRADLE_HOME/bin:$PATH\""
            ),
            "maven" => format!(
                "export MAVEN_HOME=\"{root_home}\"\nexport PATH=\"$MAVEN_HOME/bin:$PATH\""
            ),
            _ => format!("export PATH=\"{bin_str}:$PATH\""),
        };
        Some(body)
    };

    let next = upsert_fenced_block(&existing, &start_marker, &end_marker, new_block.as_deref());
    fs::write(&env_file, next).map_err(|e| format!("写入 ~/.xboard/env.sh 失败: {e}"))?;
    ensure_shell_sources_xboard_env(&home);
    Ok(true)
}

#[tauri::command]
pub async fn soft_use_version(soft_id: String, version: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || soft_use_version_sync(soft_id, version))
        .await
        .map_err(|e| format!("切换版本任务异常: {e}"))?
}

pub(super) fn soft_use_version_sync(soft_id: String, version: String) -> Result<String, String> {
    let def = find_module(&soft_id)?;
    let is_system = version.starts_with("system:");
    let bin = if is_system {
        detect_system_binary(def)
            .map(|(_, b, _)| b)
            .ok_or_else(|| format!("未检测到本机 {}", def.name))?
    } else {
        let install_dir = app_install_dir(&soft_id, &version);
        find_binary_in_dir(&install_dir, def.bin_name, 3)
            .ok_or_else(|| format!("{} {} 尚未安装", def.name, version))?
    };
    set_setting(&format!("soft_active_{soft_id}"), &version)?;
    if !def.is_service {
        if let Some(bin_dir) = bin.parent() {
            let sys_updated = apply_windows_runtime_env(&soft_id, bin_dir, is_system)?;
            let display_ver = version.trim_start_matches("system:");
            return Ok(if sys_updated {
                format!("已切换 {} 到 {}（新开终端即生效）", def.name, display_ver)
            } else {
                format!(
                    "已将 {} {} 写入用户 PATH（如系统 PATH 中存在旧版，请以管理员身份运行 Xboard；新开终端生效）",
                    def.name, display_ver
                )
            });
        }
    }
    Ok(format!("已将 {} 默认版本设为 {}", def.name, version))
}

