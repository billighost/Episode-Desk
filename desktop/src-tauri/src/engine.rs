use serde::Deserialize;
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct HealthInfo {
    pub ok: bool,
    pub app: String,
    pub version: String,
    pub pid: u32,
    pub port: u16,
}

pub fn parse_health(body: &str) -> Option<HealthInfo> {
    let info: HealthInfo = serde_json::from_str(body.trim()).ok()?;
    if !info.ok || info.app != "episode-desk" {
        return None;
    }
    Some(info)
}

fn decode_chunked(body: &str) -> std::io::Result<String> {
    let mut out = String::new();
    let mut rest = body;
    loop {
        let Some((size_line, after)) = rest.split_once("\r\n") else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "truncated chunked body",
            ));
        };
        let size_text = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16).map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("invalid chunk size: {size_text}"),
            )
        })?;
        if size == 0 {
            return Ok(out);
        }
        let bytes = after.as_bytes();
        if bytes.len() < size + 2 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "truncated chunk data",
            ));
        }
        out.push_str(&after[..size]);
        rest = &after[size + 2..];
    }
}

pub fn parse_http_response(raw: &str) -> std::io::Result<String> {
    let (head, body) = raw.split_once("\r\n\r\n").ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid HTTP response")
    })?;
    let status_ok = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .map(|code| code.starts_with('2'))
        .unwrap_or(false);
    if !status_ok {
        return Err(std::io::Error::other(format!(
            "HTTP error: {}",
            head.lines().next().unwrap_or("no response")
        )));
    }
    let chunked = head
        .lines()
        .skip(1)
        .filter_map(|line| line.split_once(':'))
        .any(|(name, value)| {
            name.trim().eq_ignore_ascii_case("transfer-encoding")
                && value.to_ascii_lowercase().contains("chunked")
        });
    if chunked {
        decode_chunked(body)
    } else {
        Ok(body.to_string())
    }
}

/// A health probe must fail fast when a port is silently dropping packets, but
/// the first response from a loaded machine can legitimately take longer than
/// the TCP connect handshake. Keep the two budgets separate.
const CONNECT_TIMEOUT: Duration = Duration::from_millis(250);
const READ_TIMEOUT: Duration = Duration::from_millis(800);
const WRITE_TIMEOUT: Duration = Duration::from_millis(800);

pub fn connect_timeout() -> Duration {
    CONNECT_TIMEOUT
}

pub fn read_timeout() -> Duration {
    READ_TIMEOUT
}

/// Local ports an existing Episode Desk server may be listening on (the
/// default plus the same fallback range `find_free_port` hands out).
pub const ATTACH_PORTS: std::ops::RangeInclusive<u16> = 4317..=4336;

// Keep the wire extraction in one place so callers only see the full body.
fn http_request_raw(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> std::io::Result<String> {
    let addr: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    let mut stream = TcpStream::connect_timeout(&addr, connect_timeout())?;
    let _ = stream.set_read_timeout(Some(read_timeout()));
    let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n",
        body.len()
    );
    for (name, value) in headers {
        req.push_str(&format!("{name}: {value}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(body);
    stream.write_all(req.as_bytes())?;
    let mut response = Vec::new();
    stream.read_to_end(&mut response)?;
    Ok(String::from_utf8_lossy(&response).to_string())
}

fn http_request(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> std::io::Result<String> {
    let raw = http_request_raw(port, method, path, headers, body)?;
    parse_http_response(&raw)
}

fn http_status_ok(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> bool {
    http_request_raw(port, method, path, headers, body)
        .map(|raw| parse_http_response(&raw).is_ok())
        .unwrap_or(false)
}

pub fn probe_health(port: u16) -> Option<HealthInfo> {
    let body = http_request(port, "GET", "/api/health", &[], "").ok()?;
    parse_health(&body)
}

/// Return the first port in `ports` that hosts an Episode Desk server.
/// Probing the whole fallback range lets the app attach to a server started on
/// 4318+ (for example `PORT=4318 npm start`) instead of launching a second
/// engine that would collide on the shared store lock.
pub fn find_attachable<I>(ports: I) -> Option<(u16, HealthInfo)>
where
    I: IntoIterator<Item = u16>,
{
    for port in ports {
        if let Some(info) = probe_health(port) {
            return Some((port, info));
        }
    }
    None
}

pub fn find_free_port() -> Option<u16> {
    for port in 4317u16..=4336 {
        if TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return Some(port);
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).ok()?;
    listener.local_addr().ok().map(|addr| addr.port())
}

pub struct Engine {
    child: Option<Child>,
    port: u16,
    attached: bool,
    token: Option<String>,
}

impl Engine {
    fn shutdown(&mut self) {
        if self.attached {
            return;
        }
        let Some(child) = self.child.as_mut() else {
            return;
        };
        if let Some(token) = &self.token {
            let origin = format!("http://127.0.0.1:{}", self.port);
            let _ = http_status_ok(
                self.port,
                "POST",
                "/api/shutdown",
                &[
                    ("Origin", origin.as_str()),
                    ("x-desk-token", token.as_str()),
                    ("Content-Type", "application/json"),
                ],
                "{}",
            );
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(100));
                }
                _ => break,
            }
        }
        kill_engine_tree(child);
        let _ = child.wait();
    }
}

// On Windows child.kill() only terminates the Node process itself; ffmpeg
// grandchildren spawned by the theater would survive as orphans. A tree kill
// reaches the whole process tree on the hard-timeout path (the graceful
// /api/shutdown path already stops children from Node).
#[cfg(windows)]
fn kill_engine_tree(child: &mut Child) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let pid = child.id().to_string();
    let _ = Command::new("taskkill")
        .args(["/PID", pid.as_str(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
}

#[cfg(not(windows))]
fn kill_engine_tree(child: &mut Child) {
    let _ = child.kill();
}

pub struct EngineState(pub Mutex<Option<Engine>>);

fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes)
        .map_err(|e| format!("Could not generate a control token: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn ensure_log_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_log_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("episode-desk-logs"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn append_desktop_log(app: &AppHandle, message: &str) {
    let dir = ensure_log_dir(app);
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("desktop.log"))
    {
        let _ = writeln!(file, "[supervisor] {message}");
    }
}

fn resources_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if tauri::is_dev() {
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources"));
    }
    let base = app
        .path()
        .resource_dir()
        .map_err(|e| format!("Could not resolve the app resource directory: {e}"))?;
    Ok(base.join("resources"))
}

fn tail_of_file(path: &Path, max_chars: usize) -> String {
    let Ok(text) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.trim().to_string();
    }
    chars[chars.len() - max_chars..]
        .iter()
        .collect::<String>()
        .trim()
        .to_string()
}

fn navigate(window: &WebviewWindow, port: u16) -> Result<(), String> {
    let url = format!("http://127.0.0.1:{port}/")
        .parse::<tauri::Url>()
        .map_err(|e| format!("Invalid engine URL: {e}"))?;
    window
        .navigate(url)
        .map_err(|e| format!("Could not open Episode Desk UI: {e}"))
}

// Tauri's content-security-policy for the bundled splash allows only inline
// styles and inline scripts; the helper stays inside the page's own script tag.
fn show_error_script(message: &str, log_path: &Path) -> String {
    let msg = serde_json::to_string(message)
        .unwrap_or_else(|_| "\"Episode Desk could not start.\"".to_string());
    let log = serde_json::to_string(&log_path.display().to_string())
        .unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "(function(){{if(typeof window.__deskError==='function'){{window.__deskError({msg},{log});return true;}}return false;}})()"
    )
}

// The error screen is delivered by calling __deskError in the splash page.
// The splash can still be loading when the engine fails (cold WebView, slow
// disk), in which case __deskError is not registered yet and a single eval is
// silently lost. __deskError is idempotent, so re-issue the call for a
// bounded window until the page has had time to register it.
const ERROR_RETRY_WINDOW: Duration = Duration::from_secs(5);
const ERROR_RETRY_INTERVAL: Duration = Duration::from_millis(200);

fn show_error(window: &WebviewWindow, message: &str, log_path: &Path) {
    let script = show_error_script(message, log_path);
    let deadline = Instant::now() + ERROR_RETRY_WINDOW;
    loop {
        let _ = window.eval(&script);
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(ERROR_RETRY_INTERVAL);
    }
}

fn mark_ready(app: &AppHandle, engine: Engine) {
    let state = app.state::<EngineState>();
    if let Ok(mut guard) = state.0.lock() {
        *guard = Some(engine);
    };
}

pub fn run_supervisor(app: AppHandle, window: WebviewWindow) {
    append_desktop_log(&app, "supervisor start");
    match start_engine(&app) {
        Ok(port) => {
            append_desktop_log(&app, &format!("engine ready on port {port}; navigating"));
            if let Err(message) = navigate(&window, port) {
                let log_path = ensure_log_dir(&app).join("engine.log");
                append_desktop_log(&app, &format!("navigate failed: {message}"));
                show_error(&window, &message, &log_path);
            }
        }
        Err(message) => {
            append_desktop_log(&app, &format!("engine start failed: {message}"));
            let log_path = ensure_log_dir(&app).join("engine.log");
            show_error(&window, &message, &log_path);
            append_desktop_log(&app, &format!("error screen delivered (log {})", log_path.display()));
        }
    }
}

fn start_engine(app: &AppHandle) -> Result<u16, String> {
    // Attach to an existing Episode Desk server (4317, or any fallback port in
    // the range the app itself uses) instead of failing on the shared lock.
    if let Some((port, info)) = find_attachable(ATTACH_PORTS) {
        append_desktop_log(
            app,
            &format!(
                "attaching to existing Episode Desk on {port} (pid {}, version {})",
                info.pid, info.version
            ),
        );
        mark_ready(
            app,
            Engine {
                child: None,
                port,
                attached: true,
                token: None,
            },
        );
        return Ok(port);
    }

    let resources = resources_dir(app)?;
    let exe = |name: &str| {
        if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.to_string()
        }
    };
    let node = resources.join("node").join(exe("node"));
    let engine_js = resources.join("engine").join("engine.mjs");
    let ffmpeg = resources.join("bin").join(exe("ffmpeg"));
    for (label, path) in [
        ("Node runtime", &node),
        ("engine bundle", &engine_js),
        ("FFmpeg", &ffmpeg),
    ] {
        if !path.exists() {
            return Err(format!("Missing bundled {label}: {}", path.display()));
        }
    }

    let port = find_free_port().ok_or_else(|| "Could not find a free local port.".to_string())?;
    let token = random_token()?;
    let log_dir = ensure_log_dir(app);
    let engine_log = log_dir.join("engine.log");
    let log_file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&engine_log)
        .map_err(|e| format!("Could not open engine log {}: {e}", engine_log.display()))?;
    let log_file_err = log_file
        .try_clone()
        .map_err(|e| format!("Could not open engine log {}: {e}", engine_log.display()))?;

    let mut cmd = Command::new(&node);
    cmd.arg(&engine_js)
        .current_dir(&resources)
        .env("PORT", port.to_string())
        .env("EPISODE_DESK_PUBLIC_DIR", resources.join("public"))
        .env("EPISODE_DESK_THEATER_DIR", resources.join("theater"))
        .env("EPISODE_DESK_PDFJS_DIR", resources.join("pdfjs"))
        .env("FFMPEG_PATH", &ffmpeg)
        .env("EPISODE_DESK_CONTROL_TOKEN", &token)
        .env("EPISODE_DESK_PARENT_PID", std::process::id().to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_file_err));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Could not start the bundled Node engine ({}): {e}",
            node.display()
        )
    })?;
    append_desktop_log(
        app,
        &format!(
            "spawned engine pid={} port={} parent={}",
            child.id(),
            port,
            std::process::id()
        ),
    );

    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(info) = probe_health(port) {
            append_desktop_log(
                app,
                &format!(
                    "health ok version={} pid={} port={}",
                    info.version, info.pid, info.port
                ),
            );
            mark_ready(
                app,
                Engine {
                    child: Some(child),
                    port,
                    attached: false,
                    token: Some(token),
                },
            );
            return Ok(port);
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                append_desktop_log(app, &format!("engine exited before ready: {status}"));
                return Err(format!(
                    "Episode Desk's engine exited before it was ready ({status}).\n\n{}",
                    tail_of_file(&engine_log, 1200)
                ));
            }
            Ok(None) => {}
            Err(e) => return Err(format!("Could not check the engine status: {e}")),
        }
        if Instant::now() >= deadline {
            append_desktop_log(app, "engine not ready within 30s; killing");
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "Episode Desk's engine did not become ready within 30 seconds.\n\n{}",
                tail_of_file(&engine_log, 1200)
            ));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

pub fn shutdown(app: &AppHandle) {
    append_desktop_log(app, "shutdown requested");
    let state = app.state::<EngineState>();
    // Take the engine out and drop the mutex guard before the blocking
    // shutdown so a slow exit can never hold the lock that mark_ready needs.
    let engine = state.0.lock().ok().and_then(|mut guard| guard.take());
    if let Some(mut engine) = engine {
        engine.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_health_accepts_episode_desk_payload() {
        let h = parse_health(
            r#"{"ok":true,"app":"episode-desk","version":"3.1.0","pid":1234,"port":4317}"#,
        )
        .expect("valid health json");
        assert!(h.ok);
        assert_eq!(h.app, "episode-desk");
        assert_eq!(h.version, "3.1.0");
        assert_eq!(h.pid, 1234);
        assert_eq!(h.port, 4317);
    }

    #[test]
    fn parse_health_rejects_garbage_and_wrong_app() {
        assert!(parse_health("not json").is_none());
        assert!(parse_health(
            r#"{"ok":true,"app":"something-else","version":"1","pid":1,"port":1}"#
        )
        .is_none());
    }

    #[test]
    fn probe_health_returns_none_for_closed_port() {
        assert!(probe_health(1).is_none());
    }

    fn spawn_fake_http(body: &'static str) -> (u16, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind fake server");
        let port = listener.local_addr().expect("fake addr").port();
        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf);
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (port, handle)
    }

    #[test]
    fn health_http_probe_uses_separate_bounded_connect_and_read_timeouts() {
        assert!(connect_timeout() <= Duration::from_millis(300));
        assert!(read_timeout() > connect_timeout());
        assert!(read_timeout() <= Duration::from_secs(2));
    }

    #[test]
    fn attach_scan_skips_dead_ports_and_finds_an_episode_desk_server() {
        let body = r#"{"ok":true,"app":"episode-desk","version":"3.1.1","pid":42,"port":4320}"#;
        let (port, handle) = spawn_fake_http(body);
        let (found_port, info) =
            find_attachable([1u16, port].into_iter()).expect("attachable server");
        assert_eq!(found_port, port);
        assert_eq!(info.pid, 42);
        handle.join().expect("fake server thread");
        assert_eq!(*ATTACH_PORTS.start(), 4317);
        assert_eq!(*ATTACH_PORTS.end(), 4336);
    }

    #[test]
    fn attach_scan_ignores_a_foreign_http_server() {
        let body = r#"{"ok":true,"app":"something-else","version":"1","pid":1,"port":1}"#;
        let (port, handle) = spawn_fake_http(body);
        assert!(find_attachable([port].into_iter()).is_none());
        handle.join().expect("fake server thread");
    }

    #[test]
    fn find_free_port_returns_a_port() {
        let port = find_free_port().expect("a free port");
        assert!(port > 0);
    }

    #[test]
    fn show_error_script_is_valid_js_and_guards_missing_helper() {
        let script = show_error_script(
            "Engine failed \"badly\"\nline 2",
            Path::new("C:\\Users\\me\\logs\\engine.log"),
        );
        assert!(script.starts_with("(function(){"));
        assert!(script.contains("typeof window.__deskError==='function'"));
        assert!(script.contains("window.__deskError("));
        // Message and path are JSON-encoded so quotes/newlines/backslashes
        // can never break out of the JS string or the eval call.
        assert!(script.contains(r#"Engine failed \"badly\"\nline 2"#));
        assert!(script.contains(r#"C:\\Users\\me\\logs\\engine.log"#));
    }

    #[test]
    fn random_token_is_non_empty_hex() {
        let token = random_token().expect("token");
        assert_eq!(token.len(), 32);
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(token, "0".repeat(32));
    }

    #[test]
    fn parse_http_response_decodes_chunked_json_body() {
        let json = r#"{"ok":true,"app":"episode-desk","version":"3.1.0","pid":7,"port":4317}"#;
        let (first, second) = json.split_at(17);
        let raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n{}\r\n{:x}\r\n{}\r\n0\r\n\r\n",
            first.len(),
            first,
            second.len(),
            second
        );
        let body = parse_http_response(&raw).expect("chunked response");
        let health = parse_health(&body).expect("health payload after dechunking");
        assert_eq!(health.pid, 7);
        assert_eq!(health.port, 4317);
    }

    #[test]
    fn parse_http_response_returns_plain_body_and_rejects_http_errors() {
        let raw = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}";
        assert_eq!(parse_http_response(raw).unwrap(), "{}");
        let err = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n";
        assert!(parse_http_response(err).is_err());
    }
}
