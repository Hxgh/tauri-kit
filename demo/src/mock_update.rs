use crate::kit::update::{EndpointConfig, UpdateState};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const MOCK_VERSION: &str = "9.9.9";
const MOCK_PAYLOAD_LEN: usize = 512 * 1024;
const MOCK_CHUNK_SIZE: usize = 16 * 1024;
const MOCK_CHUNK_DELAY_MS: u64 = 45;
const MOCK_NOTES: &str =
    "## Highlights\n- Simulated update served from loopback mock server\n- Exercises Range pause/resume and SHA-256 verification";

#[derive(Clone)]
pub struct MockUpdate {
    pub root_dir: PathBuf,
    pub config_dir: PathBuf,
    pub updates_dir: PathBuf,
    pub endpoints: EndpointConfig,
    payload_sha256: String,
    installed: Arc<AtomicBool>,
}

impl MockUpdate {
    pub fn start(root_dir: PathBuf) -> std::io::Result<Self> {
        let config_dir = root_dir.join("config");
        let updates_dir = root_dir.join("updates");
        std::fs::create_dir_all(&config_dir)?;
        std::fs::create_dir_all(&updates_dir)?;

        let payload = build_payload();
        let payload_sha256 = sha256_hex(&payload);
        let asset_name = mock_asset_name().to_owned();
        let sha_for_server = payload_sha256.clone();

        let (listener, port) = tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await?;
            let port = listener.local_addr()?.port();
            Ok::<_, std::io::Error>((listener, port))
        })?;

        let base_url = format!("http://127.0.0.1:{port}");
        let base_for_server = base_url.clone();
        tauri::async_runtime::spawn(async move {
            let payload = Arc::new(payload);
            let asset_name = Arc::new(asset_name);
            let sha = Arc::new(sha_for_server);
            let base = Arc::new(base_for_server);
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let payload = Arc::clone(&payload);
                let asset_name = Arc::clone(&asset_name);
                let sha = Arc::clone(&sha);
                let base = Arc::clone(&base);
                tauri::async_runtime::spawn(async move {
                    let _ = handle_conn(&mut stream, &base, &asset_name, &sha, &payload).await;
                });
            }
        });

        Ok(Self {
            root_dir,
            config_dir,
            updates_dir,
            endpoints: EndpointConfig {
                manifest_url: Some(format!("{base_url}/latest.json")),
                api_url: Some(format!("{base_url}/api/latest")),
                html_url: Some(format!("{base_url}/releases/latest")),
                allow_custom_origin: true,
            },
            payload_sha256,
            installed: Arc::new(AtomicBool::new(false)),
        })
    }

    pub fn is_installed(&self) -> bool {
        self.installed.load(Ordering::Acquire)
    }

    pub fn up_to_date_state(&self) -> UpdateState {
        let checked_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        UpdateState::UpToDate {
            current: MOCK_VERSION.to_owned(),
            checked_at,
        }
    }

    pub fn verify_cached_and_mark_installed(&self, asset_name: &str) -> Result<UpdateState, String> {
        let path = self.updates_dir.join(asset_name);
        let bytes = std::fs::read(&path)
            .map_err(|e| format!("Mock cached artifact missing: {e}"))?;
        if sha256_hex(&bytes) != self.payload_sha256 {
            return Err("Mock cached artifact failed SHA-256 verification".to_owned());
        }
        self.installed.store(true, Ordering::Release);
        Ok(self.up_to_date_state())
    }

    pub fn cleanup(&self) {
        let _ = std::fs::remove_dir_all(&self.root_dir);
    }
}

pub fn enabled_from_env() -> bool {
    let arg_hit = std::env::args().any(|a| a == "--mock-update");
    let env_hit = std::env::var("TAURI_KIT_MOCK_UPDATE")
        .is_ok_and(|v| !v.is_empty() && v != "0" && !v.eq_ignore_ascii_case("false"));
    arg_hit || env_hit
}

fn mock_asset_name() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "TauriKit_9.9.9_aarch64.app.tar.gz"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "TauriKit_9.9.9_x86_64.app.tar.gz"
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        "TauriKit_9.9.9_x64-setup.exe"
    }
    #[cfg(all(windows, target_arch = "aarch64"))]
    {
        "TauriKit_9.9.9_arm64-setup.exe"
    }
    #[cfg(not(any(
        all(
            target_os = "macos",
            any(target_arch = "aarch64", target_arch = "x86_64")
        ),
        all(windows, any(target_arch = "x86_64", target_arch = "aarch64"))
    )))]
    {
        "TauriKit_9.9.9_x86_64.app.tar.gz"
    }
}

fn build_payload() -> Vec<u8> {
    let mut out = Vec::with_capacity(MOCK_PAYLOAD_LEN);
    for i in 0..MOCK_PAYLOAD_LEN {
        out.push(((i * 31 + 17) & 0xff) as u8);
    }
    out
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn parse_range_start(header: Option<&str>) -> Option<usize> {
    header?
        .strip_prefix("bytes=")
        .and_then(|s| s.strip_suffix('-'))
        .and_then(|n| n.parse::<usize>().ok())
}

async fn handle_conn(
    stream: &mut tokio::net::TcpStream,
    base: &str,
    asset_name: &str,
    sha: &str,
    payload: &[u8],
) -> std::io::Result<()> {
    let mut buf = vec![0u8; 8192];
    let n = stream.read(&mut buf).await?;
    if n == 0 {
        return Ok(());
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let path = req
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .unwrap_or("/");
    let range_header = req.lines().find_map(|l| {
        let lower = l.to_ascii_lowercase();
        lower
            .strip_prefix("range:")
            .and_then(|_| l.split_once(':').map(|(_, v)| v.trim()))
    });

    if path == "/latest.json" {
        let url = format!("{base}/dl/{asset_name}");
        let entry = serde_json::json!({
            "url": url,
            "sha256": sha,
            "size": payload.len(),
        });
        let body = serde_json::json!({
            "version": MOCK_VERSION,
            "pub_date": "2026-12-17T00:00:00Z",
            "notes": MOCK_NOTES,
            "platforms": {
                "darwin-aarch64": entry,
                "darwin-x86_64": entry,
                "windows-x86_64": entry,
                "windows-aarch64": entry,
                "linux-x86_64": entry,
            }
        })
        .to_string();
        return write_response(stream, "200 OK", "application/json", body.as_bytes()).await;
    }

    if path == "/api/latest" {
        let body = serde_json::json!({
            "tag_name": format!("v{MOCK_VERSION}"),
            "prerelease": false,
            "draft": false,
            "published_at": "2026-12-17T00:00:00Z",
            "body": MOCK_NOTES,
            "assets": [{
                "name": asset_name,
                "browser_download_url": format!("{base}/dl/{asset_name}"),
                "size": payload.len(),
                "digest": format!("sha256:{sha}"),
            }]
        })
        .to_string();
        return write_response(stream, "200 OK", "application/json", body.as_bytes()).await;
    }

    if path.starts_with("/api/releases") {
        let body = serde_json::json!([{
            "tag_name": format!("v{MOCK_VERSION}"),
            "prerelease": false,
            "draft": false,
            "body": MOCK_NOTES,
        }])
        .to_string();
        return write_response(stream, "200 OK", "application/json", body.as_bytes()).await;
    }

    if path == "/releases/latest" {
        let head = format!(
            "HTTP/1.1 302 Found\r\nLocation: {base}/Hxgh/tauri-kit/releases/tag/v{MOCK_VERSION}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        return stream.write_all(head.as_bytes()).await;
    }

    if path == format!("/Hxgh/tauri-kit/releases/tag/v{MOCK_VERSION}") {
        return write_response(stream, "200 OK", "text/html", b"<html></html>").await;
    }

    if path == format!("/Hxgh/tauri-kit/releases/expanded_assets/v{MOCK_VERSION}") {
        let html = format!(
            r#"<ul><li><a href="/Hxgh/tauri-kit/releases/download/v{MOCK_VERSION}/{asset_name}">asset</a></li><li><a href="/Hxgh/tauri-kit/releases/download/v{MOCK_VERSION}/SHA256SUMS.txt">sums</a></li></ul>"#
        );
        return write_response(stream, "200 OK", "text/html", html.as_bytes()).await;
    }

    if path == format!("/Hxgh/tauri-kit/releases/download/v{MOCK_VERSION}/SHA256SUMS.txt") {
        let sums = format!("{sha}  {asset_name}\n");
        return write_response(stream, "200 OK", "text/plain", sums.as_bytes()).await;
    }

    if path == format!("/dl/{asset_name}") {
        let total = payload.len();
        let (status_line, start, extra_headers) = match parse_range_start(range_header) {
            Some(off) if off >= total => {
                let head = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
                return stream.write_all(head.as_bytes()).await;
            }
            Some(off) if off > 0 => (
                "206 Partial Content",
                off,
                format!("Content-Range: bytes {off}-{}/{total}\r\n", total - 1),
            ),
            _ => ("200 OK", 0, String::new()),
        };
        let slice = &payload[start..];
        let head = format!(
            "HTTP/1.1 {status_line}\r\nContent-Type: application/octet-stream\r\nETag: \"mock-v{MOCK_VERSION}\"\r\n{extra_headers}Content-Length: {}\r\nConnection: close\r\n\r\n",
            slice.len()
        );
        stream.write_all(head.as_bytes()).await?;
        for chunk in slice.chunks(MOCK_CHUNK_SIZE) {
            if stream.write_all(chunk).await.is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(MOCK_CHUNK_DELAY_MS)).await;
        }
        return Ok(());
    }

    write_response(stream, "404 Not Found", "text/plain", b"not found").await
}

async fn write_response(
    stream: &mut tokio::net::TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body).await
}
