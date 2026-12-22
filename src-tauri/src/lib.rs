mod account;
mod ai;
mod crypto;
mod database;
mod db_tunnel;
mod ops;
mod redis_mgr;
mod settings;
mod software;
mod testing;
mod toolbox;
mod tray;
mod updater;
mod win_process;

#[cfg(windows)]
fn apply_win_titlebar_color(window: &tauri::WebviewWindow, dark: bool) {
    use core::ffi::c_void;
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
    }
    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;
    if let Ok(hwnd) = window.hwnd() {
        let raw_hwnd = hwnd.0 as isize;
        let dark_val: i32 = if dark { 1 } else { 0 };
        // COLORREF 格式为 0x00BBGGRR：浅色纯白 #FFFFFF 与顶部导航栏完全统一，深色 #0A0A0A 与深色背景统一
        let caption_color: u32 = if dark { 0x000A0A0A } else { 0x00FFFFFF };
        let text_color: u32 = if dark { 0x00F5F5F5 } else { 0x0018181B };
        unsafe {
            let _ = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &dark_val as *const i32 as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_CAPTION_COLOR,
                &caption_color as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_TEXT_COLOR,
                &text_color as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

#[cfg(not(windows))]
fn apply_win_titlebar_color(_window: &tauri::WebviewWindow, _dark: bool) {}

#[tauri::command]
fn set_window_titlebar_theme(window: tauri::WebviewWindow, dark: bool) {
    // 原生标题栏透出窗口底色，保持 macOS 的标题、交通灯和拖动区域。
    let shade = if dark { 20 } else { 255 };
    let _ = window.set_background_color(Some(tauri::window::Color(shade, shade, shade, 255)));
    apply_win_titlebar_color(&window, dark);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            use tauri::Manager;
            if let Some(main_win) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                main_win.set_title_bar_style(tauri::TitleBarStyle::Transparent)?;
                apply_win_titlebar_color(&main_win, false);
            }
            testing::mitm::init_crypto();
            tray::apply_tray(app.handle());
            ops::cf_tunnel::init_on_startup(app.handle());
            ops::uptime::init_on_startup(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let settings = tray::load_tray_settings();
                if tray::handle_close_event(window, &settings) {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_window_titlebar_theme,
            // Database
            database::commands::test_mysql_connection,
            database::commands::test_db_connection,
            database::commands::mysql_connect,
            database::commands::list_databases,
            database::commands::list_tables,
            database::commands::list_schema_objects,
            database::commands::list_columns,
            database::commands::execute_sql,
            database::commands::cancel_sql,
            database::commands::rebuild_sqlite_table,
            database::commands::save_table_edits,
            database::commands::execute_sql_script,
            database::commands::run_sql_file,
            database::commands::cancel_sql_file,
            database::commands::get_table_ddl,
            database::commands::get_object_ddl,
            database::commands::dump_database_sql,
            database::commands::dump_database_sql_to_file,
            database::commands::cancel_dump_database_sql,
            // Redis
            redis_mgr::test_redis_connection,
            redis_mgr::redis_info,
            redis_mgr::redis_list_databases,
            redis_mgr::redis_keys,
            redis_mgr::redis_get,
            redis_mgr::redis_read_key,
            redis_mgr::redis_execute,
            redis_mgr::redis_inspect_key,
            redis_mgr::redis_create_key,
            redis_mgr::redis_save_string,
            redis_mgr::redis_delete_key,
            redis_mgr::redis_rename_key,
            redis_mgr::redis_set_ttl,
            redis_mgr::redis_flush_db,
            redis_mgr::redis_add_member,
            redis_mgr::redis_update_member,
            redis_mgr::redis_remove_member,
            // 运维: FTP / SSH / 内网穿透 / 服务 / 监控 / CI / Webhook
            ops::ftp::worker::ftp_test_connection,
            ops::ftp::worker::ftp_connect,
            ops::ftp::worker::ftp_disconnect,
            ops::ftp::worker::ftp_list_dir,
            ops::ftp::worker::ftp_write,
            ops::ftp::worker::ftp_resize,
            ops::ftp::worker::ftp_pick_local,
            ops::ftp::worker::ftp_inspect_local,
            ops::ftp::worker::ftp_upload,
            ops::ftp::worker::ftp_download,
            ops::ftp::worker::ftp_mkdir,
            ops::ftp::worker::ftp_rename,
            ops::ftp::worker::ftp_remove,
            ops::ftp::worker::ftp_chmod,
            ops::ftp::worker::ftp_download_dir,
            ops::ftp::worker::ftp_exec,
            ops::ftp::terminal::list_serial_ports,
            ops::ftp::terminal::term_connect,
            ops::ftp::terminal::tunnel_connect,
            ops::cf_tunnel::cf_tunnel_list_domains,
            ops::cf_tunnel::cf_tunnel_ensure_binary,
            ops::cf_tunnel::cf_tunnel_list,
            ops::cf_tunnel::cf_tunnel_create,
            ops::cf_tunnel::cf_tunnel_start,
            ops::cf_tunnel::cf_tunnel_stop,
            ops::cf_tunnel::cf_tunnel_stats,
            ops::cf_tunnel::cf_tunnel_update,
            ops::cf_tunnel::cf_tunnel_delete,
            ops::ftp::terminal::rdp_open,
            // 测试: HTTP 接口调试 / MITM 抓包
            testing::http_api::http_request,
            testing::mitm::commands::mitm_status,
            testing::mitm::commands::mitm_start,
            testing::mitm::commands::mitm_stop,
            testing::mitm::commands::mitm_set_paused,
            testing::mitm::commands::mitm_set_system_proxy,
            testing::mitm::commands::mitm_install_ca,
            testing::mitm::commands::mitm_export_ca,
            // 服务管理
            ops::service::get_service_status,
            ops::service::start_service,
            ops::service::stop_service,
            // 设置
            settings::get_settings,
            settings::save_settings,
            settings::get_app_info,
            crypto::vault_get,
            crypto::vault_set,
            crypto::vault_remove,
            // AI
            ai::commands::ai_chat,
            ai::commands::ai_test_connection,
            ai::commands::ai_list_models,
            // 个人中心: 连接配置 / 账号 / 设备 / 套餐 / 云同步
            account::profiles::load_profiles,
            account::profiles::profiles_set_owner,
            account::profiles::save_profile,
            account::profiles::delete_profile,
            account::auth::cloud_send_code,
            account::auth::cloud_register,
            account::auth::cloud_reset_password,
            account::auth::cloud_change_password,
            account::auth::cloud_delete_account,
            account::auth::cloud_login,
            account::auth::cloud_logout,
            account::auth::cloud_me,
            account::devices::cloud_list_devices,
            account::devices::cloud_revoke_device,
            account::devices::cloud_list_login_logs,
            account::profile_sync::sync_profiles,
            account::cloud_misc::cloud_notes_pull,
            account::cloud_misc::cloud_notes_push,
            account::cloud_misc::cloud_list_ads,
            account::cloud_misc::cloud_latest_release,
            updater::download_app_update,
            updater::cancel_app_update,
            account::cloud_misc::cloud_track_ad_click,
            account::cloud_misc::cloud_track_visit,
            account::cloud_misc::cloud_upload_image,
            // 软件服务与环境管理
            software::catalog::list_software_catalog,
            software::catalog::install_software,
            software::mgr::installer::soft_list_all,
            software::mgr::installer::soft_get_install_root,
            software::mgr::installer::soft_set_install_root,
            software::mgr::installer::soft_install,
            software::mgr::installer::soft_install_brew,
            software::mgr::installer::soft_cancel_install,
            software::mgr::installer::soft_uninstall,
            software::mgr::lifecycle::soft_start,
            software::mgr::lifecycle::soft_stop,
            software::mgr::lifecycle::soft_restart,
            software::mgr::lifecycle::soft_use_version,
            software::mgr::config::soft_read_config,
            software::mgr::config::soft_save_config,
            software::mgr::config::soft_reset_config,
            software::mgr::config::soft_read_log,
            software::mgr::config::soft_clear_log,
            software::mgr::config::soft_save_credentials,
            software::mgr::config::soft_open_dir,
            software::env::list_env_runtimes,
            software::env::get_env_runtime,
            software::env::install_env_version,
            software::env::uninstall_env_version,
            software::env::switch_env_version,
            // 工具箱
            toolbox::export_file::export_text_file,
            toolbox::export_file::write_text_file,
            toolbox::export_file::export_bytes_file,
            toolbox::export_file::pick_file,
            toolbox::export_file::pick_folder,
            toolbox::export_file::read_text_file,
            toolbox::export_file::read_local_image,
            toolbox::export_file::read_local_bytes,
            toolbox::export_file::export_batch_to_folder,
            toolbox::export_file::office_convert_to_pdf,
            toolbox::export_file::open_text_file,
            toolbox::office_tools::office_detect_wechat,
            toolbox::office_tools::office_close_wechat,
            toolbox::office_tools::office_launch_wechat,
            toolbox::office_tools::office_list_ports,
            toolbox::office_tools::office_kill_pid,
            toolbox::office_tools::office_flush_dns,
            toolbox::office_tools::office_local_ips,
            toolbox::netcheck::net_probe,
            toolbox::netcheck::net_identity,
            toolbox::netcheck::net_scan,
            toolbox::netcheck::net_speed,
            toolbox::caoliao::caoliao_oauth_register_client,
            toolbox::caoliao::caoliao_oauth_device_begin,
            toolbox::caoliao::caoliao_oauth_device_poll,
            toolbox::caoliao::caoliao_auth_context,
            toolbox::caoliao::caoliao_upload_for_qr,
            toolbox::caoliao::caoliao_create_form_qr,
            ops::uptime::uptime_list,
            ops::uptime::uptime_save,
            ops::uptime::uptime_delete,
            ops::uptime::uptime_beats,
            ops::uptime::uptime_check,
            ops::uptime::uptime_channels,
            ops::uptime::uptime_save_channel,
            ops::uptime::uptime_delete_channel,
            ops::uptime::uptime_test_channel,
            ops::ci::ci_start,
            ops::ci::ci_cancel,
            ops::ci::ci_active,
            toolbox::pan::pan_list,
            toolbox::pan::pan_download,
            toolbox::pan::pan_cancel,
            ops::webhook::ci_webhook_apply,
            ops::webhook::ci_webhook_status,
            ops::webhook::ci_feishu_notify,
        ])
        .build(tauri::generate_context!())
        .expect("启动 Xboard 失败")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }) {
                testing::mitm::shutdown_on_exit();
                ops::cf_tunnel::shutdown_on_exit();
                ops::ci::shutdown_on_exit();
                ops::ftp::shutdown_on_exit();
                ops::webhook::shutdown_on_exit();
                db_tunnel::shutdown_on_exit();
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                tray::show_main_window(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
