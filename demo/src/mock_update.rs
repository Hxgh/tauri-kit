use crate::kit::update::{EndpointConfig, UpdateState};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const MOCK_VERSION: &str = "9.9.9";
const MOCK_PAYLOAD_LEN: usize = 512 * 1024;
const MOCK_CHUNK_SIZE: usize = 16 * 1024;
const MOCK_CHUNK_DELAY_MS: u64 = 45;
const MOCK_NOTES: &str = "## Highlights\n- Simulated update served from loopback mock server\n- Exercises Range pause/resume, SHA-256 and Minisign verification";
// Public-only fixture generated with `@tauri-apps/cli@2.13.1 signer generate` for the
// deterministic 512 KiB mock payload below; no private key is stored in the repository.
const MOCK_MINISIGN_PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEIyNDE1MkFBREU3NTJDOUQKUldTZExIWGVxbEpCc2x0VEVKQ1JLOGRFUzducm11T3prRHp2c2NLSWdSVzNUZjZ0Q0ttZm9XTXgK";

fn mock_signature_for(asset_name: &str) -> &'static str {
    match asset_name {
        "TauriKit_9.9.9_aarch64.app.tar.gz" => {
            "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTZExIWGVxbEpCc25YOElzeVJUTTdJbkNhOEVybjNhUU14bnRkbFAxb3hSRlk4N0ZXZXNBL2ZMM1BBdnRHczJ2bHlyZ1NKT08wVzJad0luRjJYUmdCN01sWEtEdVBwdmdNPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTk2NTAyCWZpbGU6VGF1cmlLaXRfOS45LjlfYWFyY2g2NC5hcHAudGFyLmd6CXZlcnNpb246OS45LjkKanUyVFdPZ2NSYzc4WjNPQ0dnVjcxUDZuSUp3ZnVuWXpMYnJoQUtBdnN3VVdENzRsSWlUTUZibWFmMjNXaWtUOGgrRDZ4RjdtZXdOREFPU2hlWmEvQmc9PQo="
        }
        "TauriKit_9.9.9_x86_64.app.tar.gz" => {
            "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTZExIWGVxbEpCc2lwZ3NQczNENkw2T05tNHhmL3VUNE43cldqY1FiWVlPamtqSVlpT2pNRGJVbGVsKzBlNyszaG0yN1BjL2pUTVE5dy9rVGl3OG0zVXA1R3o5OWEzaFF3PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTk2NTAzCWZpbGU6VGF1cmlLaXRfOS45LjlfeDg2XzY0LmFwcC50YXIuZ3oJdmVyc2lvbjo5LjkuOQpJYXpra1pNSXkzOFJTS1JiUkROQ0pkdHA4MnYrWmN2RU53ZVpST2ZBTm1palVXS2xJZ1F3VUNXZUd1VWdRMVlUSkJBZFkxNloyekN3cThPdkYvcG9Ddz09Cg=="
        }
        "TauriKit_9.9.9_x64-setup.exe" => {
            "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTZExIWGVxbEpCc245cU81TlM0cmJGcGZjRHRVR1R1STU5NGVZMU96Q3h0N3ZaUXBVRnI3dlNiKzZxYzhzbDBzbmF5Vk1xVmc5M0RVVGFWU1ovUlMxdmQ2TmlkNmhqZHdjPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTk2NTAzCWZpbGU6VGF1cmlLaXRfOS45LjlfeDY0LXNldHVwLmV4ZQl2ZXJzaW9uOjkuOS45CnBCM1ByUDgwb0I4aUJIeXJ3dFY3ZU9LRUtXa0RGZlgrSS82WFI2WTl3OTlVaVVkbWh2bUkxSlEySDB6UjkzbDJDNHdkN2czT0JqUmMzSGErdnBPcEN3PT0K"
        }
        "TauriKit_9.9.9_arm64-setup.exe" => {
            "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTZExIWGVxbEpCc25pUGxJU0h4dWRQdFlhdFN3ZUxIL01FMUZvWGdMSzROT3NGMG4vS3Z5T1lDcVI0SkhMeU01aXZ6bnNCVlZUVTRWcG03UjU4bnJOWS8renc4UWNMVkFnPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTk2NTA0CWZpbGU6VGF1cmlLaXRfOS45LjlfYXJtNjQtc2V0dXAuZXhlCXZlcnNpb246OS45LjkKc20rTmpXYWZwL1dFbUczMTZEV2tRSTlRaGxxWG9IakhoQTUzajRBTU5iSFJWenBYMlhsTkZUeUNoYXJVL1E2Q05kZ2V4cUFsLzFncG5MVVloUlAwRGc9PQo="
        }
        other => panic!("unexpected mock asset name: {other}"),
    }
}

#[derive(Clone)]
pub struct MockUpdate {
    pub root_dir: PathBuf,
    pub config_dir: PathBuf,
    pub updates_dir: PathBuf,
    pub endpoints: EndpointConfig,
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
        let sha_for_server = payload_sha256;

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

    pub fn pubkey(&self) -> &'static str {
        MOCK_MINISIGN_PUBKEY
    }

    pub fn mark_installed(&self) -> UpdateState {
        self.installed.store(true, Ordering::Release);
        self.up_to_date_state()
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

    let sig = mock_signature_for(asset_name);
    if path == "/latest.json" {
        let url = format!("{base}/dl/{asset_name}");
        let entry = serde_json::json!({
            "url": url,
            "sha256": sha,
            "size": payload.len(),
            "signature": sig,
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
            "assets": [
                {
                    "name": asset_name,
                    "browser_download_url": format!("{base}/dl/{asset_name}"),
                    "size": payload.len(),
                    "digest": format!("sha256:{sha}"),
                },
                {
                    "name": format!("{asset_name}.sig"),
                    "browser_download_url": format!("{base}/dl/{asset_name}.sig"),
                }
            ]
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
            r#"<ul><li><a href="/Hxgh/tauri-kit/releases/download/v{MOCK_VERSION}/{asset_name}">asset</a></li><li><a href="/Hxgh/tauri-kit/releases/download/v{MOCK_VERSION}/{asset_name}.sig">sig</a></li><li><a href="/Hxgh/tauri-kit/releases/download/v{MOCK_VERSION}/SHA256SUMS.txt">sums</a></li></ul>"#
        );
        return write_response(stream, "200 OK", "text/html", html.as_bytes()).await;
    }

    if path == format!("/Hxgh/tauri-kit/releases/download/v{MOCK_VERSION}/SHA256SUMS.txt") {
        let sums = format!("{sha}  {asset_name}\n");
        return write_response(stream, "200 OK", "text/plain", sums.as_bytes()).await;
    }

    if path == format!("/dl/{asset_name}.sig")
        || path == format!("/Hxgh/tauri-kit/releases/download/v{MOCK_VERSION}/{asset_name}.sig")
    {
        return write_response(stream, "200 OK", "text/plain", sig.as_bytes()).await;
    }

    if path == format!("/dl/{asset_name}")
        || path == format!("/Hxgh/tauri-kit/releases/download/v{MOCK_VERSION}/{asset_name}")
    {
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
