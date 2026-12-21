mod api_relay;
mod access_journal;
mod addon_manager;
mod router_device_id;
mod panel_releases;
mod panel_update;
mod auth;
mod management_script;
mod terminal;
mod terminal_session;
mod backuper;
mod configs;
mod controller;
mod connection_diagnostics;
mod csqtt;
mod csqtt_link;
mod csqtt_health;
mod manual_hashes;
mod wdtt_plus;
mod frontend_embedder;
mod geo;
mod geodata_update;
mod autoswitch;
mod logger;
mod log_retention;
mod metrics;
mod dns;
mod log_sources;
mod latency;
mod mihomo_latency;
mod mihomo_subscription_refresh;
mod xray_subscription_refresh;
mod xray_routes;
mod xray_api;
mod xray_routing_codec;
mod xray_wire;
mod device_bypass;
mod node_metadata;
mod nfqws2;
mod nfqws2_session;
mod ruleset_inspector;
mod settings;
mod service_lifecycle;
mod subscription;
mod subscription_meta;
mod system_resources;
mod types;
mod updater;
mod version;
mod websocket;
use crate::logger::{log, ts};
use crate::types::*;
use axum::http::StatusCode;
use axum::routing::{any, get, post};
use axum::{Router, middleware};

use clap::builder::styling::{AnsiColor, Styles};
use clap::{FromArgMatches, Parser, Subcommand};
use colored::Colorize;
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{exit};
use std::sync::{Arc, RwLock};
use tokio::sync::broadcast;
use tower_http::cors::CorsLayer;

const STYLES: Styles = Styles::styled()
    .header(AnsiColor::Yellow.on_default().bold())
    .usage(AnsiColor::Yellow.on_default().bold())
    .literal(AnsiColor::Cyan.on_default().bold())
    .placeholder(AnsiColor::Cyan.on_default());

#[derive(Parser)]
#[command(name = "xkeen-ui", before_help = "", about = "Веб-панель управления сервисом XKeen", disable_version_flag = true, disable_help_subcommand = true, styles = STYLES)]
struct Cli {
    #[arg(
        short = 'p',
        long = "port",
        default_value = "1000",
        help = "Запуск сервиса с указанием порта"
    )]
    port: String,

    #[arg(short = 'd', long = "debug", help = "Режим отладки")]
    debug: bool,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Скачать и проверить базы GeoSite/GeoIP для установки панели
    GeodataDownload,
    /// Установить дополнительные клиенты без запуска и запроса токена
    InstallClients,
    /// Создать init скрипт
    CreateInit,
    /// Запустить сервис (трeбуется init скрипт)
    Start,
    /// Остановить сервис (трeбуется init скрипт)
    Stop,
    /// Перезапустить сервис (трeбуется init скрипт)
    Restart,
    /// Статус сервиса (трeбуется init скрипт)
    Status,
    /// Сбросить пароль и перезапустить сервис (трeбуется init скрипт)
    ResetPassword,
    /// Запустить установочный скрипт
    Setup,
}

const XKEEN_UI_INIT_CONTENT: &str = r#"#!/bin/sh

ENABLED=yes
PROCS=xkeen-ui
ARGS="-p 1000"
PREARGS=""
DESC="$PROCS"
PATH=/opt/sbin:/opt/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

. /opt/etc/init.d/rc.func
"#;

const XKEEN_UI_LOG_C: &[u8] = b"/opt/var/log/xkeen-ui.log\0";

fn create_init() -> std::io::Result<()> {
    if let Some(dir) = Path::new(S99XKEEN_UI).parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(S99XKEEN_UI, XKEEN_UI_INIT_CONTENT)?;
    std::fs::set_permissions(S99XKEEN_UI, std::fs::Permissions::from_mode(0o755))
}

fn exec_init(cmd: &str) -> ! {
    use std::os::unix::process::CommandExt;
    let err = std::process::Command::new(S99XKEEN_UI).arg(cmd).exec();
    eprintln!("{} {}", " Ошибка выполнения команды:".red().bold(), err);
    exit(1);
}

fn open_process_log() -> io::Result<std::fs::File> {
    if let Some(dir) = Path::new(XKEEN_UI_LOG).parent() {
        std::fs::create_dir_all(dir)?;
    }
    OpenOptions::new().create(true).append(true).open(XKEEN_UI_LOG)
}

fn setup_process_logging() {
    if let Err(e) = open_process_log() {
        eprintln!("{} {}: {}", " Не удалось открыть лог".red().bold(), XKEEN_UI_LOG, e);
    }

    install_panic_logger();
    install_crash_signal_handlers();

    if !stdio_is_interactive() {
        if let Err(e) = redirect_stderr_to_process_log() {
            eprintln!("{} {}: {}", " Не удалось перенаправить stderr в".red().bold(), XKEEN_UI_LOG, e);
        }
    }
}

fn stdio_is_interactive() -> bool {
    unsafe { nix::libc::isatty(nix::libc::STDOUT_FILENO) == 1 || nix::libc::isatty(nix::libc::STDERR_FILENO) == 1 }
}

fn redirect_stderr_to_process_log() -> io::Result<()> {
    let file = open_process_log()?;
    nix::unistd::dup2_stderr(&file).map_err(io::Error::from)?;
    Ok(())
}

fn write_process_log(level: &str, msg: &str) {
    if let Ok(mut file) = open_process_log() {
        let _ = writeln!(file, "{} [{}] {}", ts(), level, msg);
    }
}

fn report_process_error(msg: &str) -> ! {
    eprintln!("{} [ERROR] {}", ts(), msg);
    if stdio_is_interactive() {
        write_process_log("ERROR", msg);
    }
    exit(1);
}

fn install_panic_logger() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| info.payload().downcast_ref::<String>().map(String::as_str))
            .unwrap_or("<non-string panic payload>");
        let location = info
            .location()
            .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
            .unwrap_or_else(|| "unknown".into());
        let thread = std::thread::current();
        let thread_name = thread.name().unwrap_or("unnamed");
        if let Ok(mut file) = open_process_log() {
            let _ = writeln!(
                file,
                "{} [PANIC] thread={} location={} payload={}",
                ts(),
                thread_name,
                location,
                payload
            );
            let backtrace = std::backtrace::Backtrace::capture();
            if matches!(backtrace.status(), std::backtrace::BacktraceStatus::Captured) {
                let _ = writeln!(file, "Backtrace:\n{}", backtrace);
            }
        }

        default_hook(info);
    }));
}

fn install_crash_signal_handlers() {
    use nix::sys::signal::{SaFlags, SigAction, SigHandler, SigSet, Signal, sigaction};

    let action = SigAction::new(
        SigHandler::Handler(fatal_signal_handler),
        SaFlags::SA_RESETHAND,
        SigSet::empty(),
    );

    for signal in [
        Signal::SIGABRT,
        Signal::SIGBUS,
        Signal::SIGFPE,
        Signal::SIGILL,
        Signal::SIGSEGV,
        Signal::SIGTERM,
    ] {
        unsafe {
            let _ = sigaction(signal, &action);
        }
    }
}

extern "C" fn fatal_signal_handler(sig: i32) {
    let msg = fatal_signal_message(sig);
    unsafe {
        let fd = nix::libc::open(
            XKEEN_UI_LOG_C.as_ptr().cast(),
            nix::libc::O_WRONLY | nix::libc::O_CREAT | nix::libc::O_APPEND,
            0o644,
        );
        if fd >= 0 {
            let _ = nix::libc::write(fd, msg.as_ptr().cast(), msg.len());
            let _ = nix::libc::close(fd);
        }
        let _ = nix::libc::kill(nix::libc::getpid(), sig);
    }
}

fn fatal_signal_message(sig: i32) -> &'static [u8] {
    match sig {
        x if x == nix::libc::SIGABRT => b"[FATAL] received SIGABRT\n",
        x if x == nix::libc::SIGBUS => b"[FATAL] received SIGBUS\n",
        x if x == nix::libc::SIGFPE => b"[FATAL] received SIGFPE\n",
        x if x == nix::libc::SIGILL => b"[FATAL] received SIGILL\n",
        x if x == nix::libc::SIGSEGV => b"[FATAL] received SIGSEGV\n",
        x if x == nix::libc::SIGTERM => b"[FATAL] received SIGTERM\n",
        _ => b"[FATAL] received fatal signal\n",
    }
}

#[tokio::main]
async fn main() {
    if std::env::args().any(|arg| arg == "-v" || arg == "-V" || arg == "--version") {
        let xkeen_config_path = XKEEN_CONF;
        let rci_token = std::fs::read_to_string(&xkeen_config_path)
            .ok()
            .and_then(|content| serde_json::from_str::<serde_json::Value>(&content).ok())
            .and_then(|json| json.get("xkeen")?.get("rci_token")?.as_str().map(String::from));

        let mut router_req = reqwest::blocking::Client::builder()
            .user_agent("XKeen-UI")
            .build()
            .unwrap()
            .get("http://127.0.0.1:79/rci/show/version");
        if let Some(ref token) = rci_token {
            router_req = router_req.header("X-Ndma-Tkn", token);
        }

        let router_info = router_req.send().ok().and_then(|resp| resp.json::<serde_json::Value>().ok());

        let device = router_info
            .as_ref()
            .and_then(|i| i["description"].as_str())
            .unwrap_or("");
        let os = router_info.as_ref().and_then(|i| i["title"].as_str()).unwrap_or("");

        println!("  {}", format!("XKeen UI {}", VERSION).cyan().bold());
        println!("  {} {}", "Target:".cyan().bold(), env!("BUILD_TARGET"));
        if !device.is_empty() {
            println!("  {} {}", "Device:".cyan().bold(), device);
        }
        if !os.is_empty() {
            println!("  {} {}", "Keenetic OS:".cyan().bold(), os);
        }
        exit(0);
    }

    let version: &'static str = Box::leak(format!("{} ({})", VERSION, get_arch()).into_boxed_str());
    let mut command = <Cli as clap::CommandFactory>::command()
        .version(version);

    if std::env::args().any(|arg| arg == "-h" || arg == "--help") {
        command.print_help().unwrap();
        println!();
        exit(0);
    }
    let matches = command.get_matches();
    let cli = Cli::from_arg_matches(&matches).unwrap_or_else(|e| e.exit());

    if let Some(command) = cli.command {
        match command {
            Command::InstallClients => {
                if let Err(error) = addon_manager::install_clients().await {
                    eprintln!("{error}"); exit(1);
                }
                return;
            }
            Command::GeodataDownload => {
                match geodata_update::update(None).await {
                    Ok(value) => println!("{value}"),
                    Err(error) => { eprintln!("{error}"); exit(1); }
                }
                return;
            }
            Command::Setup => {
                use std::os::unix::process::CommandExt;
                let err = std::process::Command::new("sh")
                    .args([
                        "-c",
                        "curl -fsSL https://raw.githubusercontent.com/Fikisq/xkeen-csqtt/codex/setup.sh -o /opt/tmp/xkeen-ui-setup.sh && sh /opt/tmp/xkeen-ui-setup.sh beta auto",
                    ])
                    .exec();
                eprintln!(" {} {}", " Ошибка запуска setup:".red().bold(), err);
                exit(1);
            }
            Command::Start | Command::Stop | Command::Restart | Command::Status => {
                if !Path::new(S99XKEEN_UI).exists() {
                    eprintln!(
                        "\n{} отсутствует init скрипт\n Создайте скрипт командой: {}\n",
                        " Ошибка:".red().bold(),
                        "xkeen-ui create-init".green().bold()
                    );
                    exit(1);
                }
                let cmd = match command {
                    Command::Start => "start",
                    Command::Stop => "stop",
                    Command::Restart => "restart",
                    Command::Status => "status",
                    _ => unreachable!(),
                };
                exec_init(cmd);
            }
            Command::CreateInit => {
                if let Err(e) = create_init() {
                    eprintln!("{} {}: {}", " Не удалось создать".red().bold(), S99XKEEN_UI, e);
                    exit(1);
                }
                println!("\n{} создан {}\n", " Успех:".green().bold(), S99XKEEN_UI);
                exit(0);
            }
            Command::ResetPassword => {
                let content = std::fs::read_to_string(APP_CONFIG).unwrap_or_default();
                let mut json: serde_json::Value =
                    serde_json::from_str(&content).unwrap_or_else(|_| serde_json::json!({}));

                if !json.is_object() {
                    json = serde_json::json!({});
                }

                let auth = json
                    .as_object_mut()
                    .unwrap()
                    .entry("auth")
                    .or_insert_with(|| serde_json::json!({}));
                if !auth.is_object() {
                    *auth = serde_json::json!({});
                }

                let auth_obj = auth.as_object_mut().unwrap();
                auth_obj.remove("password_hash");
                auth_obj.insert("session_ids".into(), serde_json::json!([]));

                std::fs::write(APP_CONFIG, serde_json::to_string_pretty(&json).unwrap()).unwrap();

                if !Path::new(S99XKEEN_UI).exists() {
                    eprintln!(
                        "\n{} отсутствует init скрипт\n Создайте скрипт командой: {}\n",
                        " Ошибка:".red().bold(),
                        "xkeen-ui create-init".green().bold()
                    );
                    exit(1);
                }
                let current_pid = std::process::id() as i32;
                if controller::get_pid("xkeen-ui")
                    .into_iter()
                    .any(|pid| pid != current_pid)
                {
                    println!("\n{} пароль сброшен\n", " Успех:".green().bold());
                    exec_init("restart");
                }
                println!("\n{} пароль сброшен\n", " Успех:".green().bold());
                exit(0);
            }
        }
    }

    setup_process_logging();
    println!("XKeen UI {} ({})", VERSION, get_arch());

    refresh_xray_log_paths();
    let error_log = error_log_path();
    let access_log = access_log_path();

    for path in [&error_log, &access_log] {
        if let Some(p) = Path::new(path).parent() {
            let _ = std::fs::create_dir_all(p);
        }
        let _ = std::fs::OpenOptions::new().create(true).append(true).open(path);
    }
    log_retention::start();

    println!(
        "{} [INFO] Defined xray logs: access={}, error={}",
        ts(),
        access_log,
        error_log
    );

    let init_file = tokio::task::spawn_blocking(|| controller::find_init_file(true))
        .await
        .unwrap()
        .or_else(|| {
            log("ERROR", "Не удалось найти файл инициализации XKeen".into());
            None
        });

    let geo_cache = Arc::new(RwLock::new(std::collections::HashMap::new()));
    let gc_clone = geo_cache.clone();
    tokio::task::spawn_blocking(move || {
        let _ = crate::geo::list_geo_files(gc_clone);
    });

    let (log_tx, _) = broadcast::channel::<String>(16);
    let log_tx_arc = Arc::new(log_tx);

    let xkeen_config_path = XKEEN_CONF;
    let rci_token = std::fs::read_to_string(&xkeen_config_path)
        .ok()
        .and_then(|content| serde_json::from_str::<serde_json::Value>(&content).ok())
        .and_then(|json| json.get("xkeen")?.get("rci_token")?.as_str().map(String::from));

    let state = AppState {
        core: Arc::new(RwLock::new(detect_core(init_file.as_deref()))),
        settings: Arc::new(RwLock::new(load_settings())),
        init_file: Arc::new(RwLock::new(init_file)),
        http_client: reqwest::Client::builder()
            .user_agent("XKeen-UI")
            .connect_timeout(std::time::Duration::from_secs(5))
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .unwrap(),
        update_checker: UpdateChecker::default(),
        geo_cache,
        log_tx: log_tx_arc,
        log_watcher: Arc::new(tokio::sync::Mutex::new(None)),
        app_config_lock: Arc::new(tokio::sync::Mutex::new(())),
        debug: cli.debug,
        rci_token,
    };

    xray_subscription_refresh::start(state.clone());
    mihomo_subscription_refresh::start(state.clone());
    if let Err(error) = management_script::install() {
        log("ERROR", format!("Установка xkeen-manager: {error}"));
    }
    panel_releases::start(state.clone());
    geodata_update::start(state.clone());
    autoswitch::start(state.clone());
    nfqws2::start_reconciler();
    csqtt_health::start();
    xray_routes::warm_after_start(state.clone());

    if let Some(ref _token) = state.rci_token {
        log("INFO", "RCI токен успешно загружен".into());
    } else {
        match state
            .http_client
            .get("http://127.0.0.1:79/rci/show/version")
            .timeout(std::time::Duration::from_secs(5))
            .send()
            .await
        {
            Ok(resp) if resp.status() == StatusCode::FORBIDDEN => {
                log("ERROR", "Ошибка доступа к RCI. Некоторый функционал может быть недоступен.".into());
            }
            _ => {}
        }
    }

    let secure_api = Router::new()
        .route(
            "/api/control",
            get(controller::get_control).post(controller::post_control),
        )
        .route(
            "/api/configs",
            get(configs::get_configs)
                .put(configs::put_config)
                .post(configs::post_config)
                .delete(configs::delete_config)
                .patch(configs::patch_config),
        )
        .route("/api/xray-config", get(configs::get_xray_setup).put(configs::put_xray_setup))
        .route("/api/autoswitch", get(autoswitch::get_settings).put(autoswitch::save_settings))
        .route("/api/autoswitch/check", post(autoswitch::check))
        .route("/api/autoswitch/restore", post(autoswitch::restore))
        .route("/api/subscription/preview", post(subscription::preview_subscription))
        .route("/api/subscriptions/meta", get(subscription_meta::get_meta).put(subscription_meta::put_meta))
        .route("/api/dns/settings", get(dns::get).put(dns::put))
        .route("/api/dns/check", post(dns::check))
        .route("/api/dns/flush", post(dns::flush))
        .route("/api/status", get(metrics::get))
        .route("/api/logs/retention", get(log_retention::get).put(log_retention::put))
        .route("/api/system/resources", get(system_resources::get_resources))
        .route("/api/xray/subscription-refresh-check", get(xray_subscription_refresh::dry_run))
        .route("/api/xray/subscription-refresh", post(xray_subscription_refresh::refresh_now))
    .route("/api/csqtt/status", get(csqtt::status))
    .route("/api/csqtt/turn-ping", post(csqtt::turn_ping))
    .route("/api/csqtt/captcha", post(csqtt::captcha_reply))
        .route("/api/csqtt/settings", get(csqtt::settings).put(csqtt::save_settings))
        .route("/api/csqtt/parse-link", post(csqtt_link::parse_link))
        .route("/api/geo/upload", post(geo::upload_geo).layer(axum::extract::DefaultBodyLimit::max(32 * 1024 * 1024)))
        .route("/api/csqtt/manual-hashes", post(manual_hashes::csqtt))
        .route("/api/csqtt/restart", post(csqtt::restart))
        .route("/api/csqtt/control", post(csqtt::control))
        .route("/api/wdtt-plus/status", get(wdtt_plus::status))
        .route("/api/wdtt-plus/settings", get(wdtt_plus::settings).put(wdtt_plus::save_settings))
        .route("/api/wdtt-plus/control", post(wdtt_plus::control))
        .route("/api/wdtt-plus/attach-xray", post(wdtt_plus::attach_xray))
        .route("/api/xray/latency", post(latency::test_latency))
        .route("/api/xray/routes", post(xray_routes::apply_routes))
        .route("/api/mihomo/global-direct", post(device_bypass::mihomo_global_direct))
        .route("/api/mihomo/device-direct", post(device_bypass::mihomo_devices))
        .route("/api/xray/sync-bypass", post(device_bypass::sync_xray_routing))
        .route("/api/mihomo/node-metadata", get(node_metadata::get_node_metadata))
        .route("/api/mihomo/node-ping", post(mihomo_latency::probe))
        .route("/api/mihomo/node-mapping", get(mihomo_latency::node_mapping))
        .route("/api/mihomo/subscription-refresh", post(mihomo_subscription_refresh::refresh_provider))
        .route("/api/backup/download", get(backuper::download_backup))
        .route("/api/backup/upload", post(backuper::upload_backup).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)))
        .route(
            "/api/backup",
            get(backuper::get_backups)
                .put(backuper::put_backup)
                .post(backuper::post_backup)
                .patch(backuper::patch_backup)
                .delete(backuper::delete_backup),
        )
        .route(
            "/api/settings",
            get(settings::get_settings).patch(settings::patch_settings),
        )
        .route("/api/version", get(version::version_handler))
        .route("/api/panel/releases", get(panel_releases::list))
        .route("/api/panel/update", post(panel_update::post))
        .route("/api/panel/update/status", get(panel_update::status))
        .route("/api/ruleset", get(ruleset_inspector::get_ruleset_content))
        .route("/api/geo/mihomo", get(ruleset_inspector::get_ruleset_files))
        .route("/api/device-list", get(api_relay::get_device_list))
        .route("/api/update", post(updater::post_update))
        .route("/api/geo", get(geo::get_geo))
        .route("/api/geo/template", post(geodata_update::apply_template))
        .route("/api/geo/categories", get(geo::get_geosite_categories))
        .route("/api/geo/records", get(geo::get_geo_records))
        .route("/api/geo/site", get(geo::get_geosite))
        .route("/api/geo/ip", get(geo::get_geoip))
        .route("/api/auth/logout", post(auth::post_logout))
        .route("/api/access-journal", get(access_journal::get_access_journal))
        .route("/api/nfqws2/status", get(nfqws2::status))
        .route("/api/nfqws2/control", post(nfqws2::control))
        .route("/api/nfqws2/settings", get(nfqws2::get_settings).post(nfqws2::save_settings))
        .route("/api/nfqws2/check", post(nfqws2::check_strategy))
        .route("/api/nfqws2/session", get(nfqws2_session::status).post(nfqws2_session::start))
        .route("/api/nfqws2/session/update", post(nfqws2_session::update))
        .route("/api/diagnostics/connections", get(connection_diagnostics::inspect))
        .route("/api/nfqws2/search", get(nfqws2::search::status).post(nfqws2::search::start))
        .route("/api/nfqws2/search/cancel", post(nfqws2::search::cancel))
        .route("/api/nfqws2/resources", get(nfqws2::resources::get).post(nfqws2::resources::save))
        .route("/api/nfqws2/resources/dns", post(nfqws2::resources::dns))
        .route("/api/nfqws2/strategies", get(nfqws2::catalog::get).post(nfqws2::catalog::save))
        .route("/api/nfqws2/attach-xray", post(nfqws2::attach_xray))
        .route("/api/addons/remove", post(addon_manager::remove))
        .route("/api/addons/install", post(addon_manager::install))
        .route("/api/auth/reset", post(auth::post_auth_reset))
        .route("/clash/{*path}", any(api_relay::proxy_http))
        .route("/clash-ws/{*path}", get(api_relay::proxy_ws))
        .route("/ws", get(websocket::ws_handler))
        .route("/api/logs/russia-vpn-watch", get(log_sources::watch_result))
        .route("/api/terminal/ws", get(terminal::connect))
        .route("/api/management", post(management_script::control))
        .route_layer(middleware::from_fn({
            let state = state.clone();
            move |req, next| {
                let state = state.clone();
                async move { auth::auth_middleware(state, req, next).await }
            }
        }));

    let unsecure_api = Router::new()
        .route("/api/auth/setup", post(auth::post_setup))
        .route("/api/auth/login", get(auth::get_login_info).post(auth::post_login));

    let app = Router::new()
        .merge(secure_api)
        .merge(unsecure_api)
        .fallback(frontend_embedder::serve)
        .layer(CorsLayer::permissive())
        .with_state(state);
    let addr: SocketAddr = format!("0.0.0.0:{}", cli.port)
        .parse()
        .unwrap_or_else(|e| report_process_error(&format!("Error listening on 0.0.0.0:{}: {}", cli.port, e)));
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .unwrap_or_else(|e| report_process_error(&format!("Error listening on {}: {}", addr, e)));
    panel_update::set_port(addr.port());
    println!("{} [INFO] Listening on {}", ts(), addr);
    dns::start();
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .await
        .unwrap_or_else(|e| report_process_error(&format!("HTTP server error: {}", e)));
}

fn get_arch() -> String {
    let arch = if std::env::consts::ARCH == "mips" && cfg!(target_endian = "little") {
        "mipsle"
    } else {
        std::env::consts::ARCH
    };
    let libc = if cfg!(target_env = "musl") { "musl" } else { "gnu" };
    format!("{}/{}", arch, libc)
}

fn detect_core(init_file: Option<&str>) -> CoreInfo {
    let content = init_file
        .and_then(|p| std::fs::read_to_string(p).ok())
        .unwrap_or_default();
    if content.contains("name_client=\"mihomo\"") {
        CoreInfo {
            name: "mihomo".into(),
            conf_dir: MIHOMO_CONF_DIR.into(),
            is_json: false,
        }
    } else {
        CoreInfo {
            name: "xray".into(),
            conf_dir: XRAY_CONF_DIR.into(),
            is_json: true,
        }
    }
}

fn load_settings() -> AppSettings {
    let (content, path) = match std::fs::read_to_string(APP_CONFIG) {
        Ok(c) => (c, APP_CONFIG),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if let Ok(c) = std::fs::read_to_string(APP_CONFIG_LEGACY) {
                if let Err(e) = std::fs::create_dir_all(XKEEN_CONF_DIR) {
                    log("WARN", format!("Не удалось создать {}: {}", XKEEN_CONF_DIR, e));
                }
                if std::fs::rename(APP_CONFIG_LEGACY, APP_CONFIG).is_ok() {
                    log(
                        "INFO",
                        format!("Успешная миграция конфига: {} -> {}", APP_CONFIG_LEGACY, APP_CONFIG),
                    );
                } else {
                    log("WARN", "Не удалось выполнить миграцию конфига".into());
                }
                (c, APP_CONFIG_LEGACY)
            } else {
                return AppSettings::default();
            }
        }
        Err(e) => {
            log("ERROR", format!("Ошибка чтения {}: {}", APP_CONFIG, e));
            return AppSettings::default();
        }
    };

    match serde_json::from_str::<AppSettings>(&content) {
        Ok(s) => s,
        Err(e) => {
            log("ERROR", format!("Ошибка парсинга {}: {}", path, e));
            AppSettings::default()
        }
    }
}
