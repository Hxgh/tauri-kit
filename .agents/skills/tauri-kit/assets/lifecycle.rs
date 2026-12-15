use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Close {
    ExitUi,
    DestroyWindow,
    Quit,
}

pub fn close(explicit_quit: bool, separate_core: bool, tray_running: bool) -> Close {
    if explicit_quit || !tray_running {
        return Close::Quit;
    }
    if separate_core {
        Close::ExitUi
    } else {
        Close::DestroyWindow
    }
}

pub fn show_on_launch(login: bool, background_available: bool, explicit_open: bool) -> bool {
    explicit_open || !login || !background_available
}

pub fn set_login<E>(
    saved: &mut bool,
    requested: bool,
    register_and_read: impl FnOnce(bool) -> Result<bool, E>,
) -> Result<bool, E> {
    let actual = register_and_read(requested)?;
    *saved = actual;
    Ok(actual)
}

pub fn is_valid_installed_exe(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    if raw.is_empty() {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        if raw.contains("/Volumes/") || raw.contains("/AppTranslocation/") {
            return false;
        }
    }
    !raw.contains("/target/") && !raw.contains("\\target\\")
}

#[allow(dead_code)]
pub fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

#[allow(dead_code)]
pub fn launch_agent_plist(label: &str, program: &str, args: &[&str]) -> String {
    let mut items = String::new();
    items.push_str("    <string>");
    items.push_str(&xml_escape(program));
    items.push_str("</string>\n");
    for arg in args {
        items.push_str("    <string>");
        items.push_str(&xml_escape(arg));
        items.push_str("</string>\n");
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n\
         <dict>\n\
         \x20\x20<key>Label</key>\n\
         \x20\x20<string>{}</string>\n\
         \x20\x20<key>ProgramArguments</key>\n\
         \x20\x20<array>\n\
         {items}\x20\x20</array>\n\
         \x20\x20<key>RunAtLoad</key>\n\
         \x20\x20<true/>\n\
         \x20\x20<key>KeepAlive</key>\n\
         \x20\x20<false/>\n\
         </dict>\n\
         </plist>\n",
        xml_escape(label)
    )
}

pub fn acquire_single_instance(port_file: &Path, magic: &str) -> Option<TcpListener> {
    let existing_port = std::fs::read_to_string(port_file)
        .ok()
        .and_then(|raw| raw.trim().parse::<u16>().ok())
        .filter(|&port| port > 0);
    if let Some(port) = existing_port {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        if let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) {
            let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));
            let mut payload = String::with_capacity(magic.len() + 1);
            payload.push_str(magic);
            payload.push('\n');
            if stream.write_all(payload.as_bytes()).is_ok() {
                let _ = stream.flush();
                return None;
            }
        }
    }

    let listener = match TcpListener::bind("127.0.0.1:0") {
        Ok(l) => l,
        Err(_) => return None,
    };
    if let Ok(addr) = listener.local_addr() {
        if let Some(parent) = port_file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = port_file.with_extension("port.tmp");
        let port_str = addr.port().to_string();
        if std::fs::write(&tmp, &port_str).is_ok() {
            let _ = std::fs::rename(&tmp, port_file);
        } else {
            let _ = std::fs::write(port_file, &port_str);
        }
    }
    Some(listener)
}

pub fn spawn_focus_loop(
    listener: TcpListener,
    magic: &'static str,
    on_focus: impl Fn() + Send + 'static,
) {
    let _ = std::thread::Builder::new()
        .name("kit-single-instance".to_owned())
        .spawn(move || {
            for incoming in listener.incoming() {
                let Ok(mut stream) = incoming else {
                    break;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
                let mut buf = [0u8; 256];
                let Ok(n) = stream.read(&mut buf) else {
                    continue;
                };
                if std::str::from_utf8(&buf[..n]).is_ok_and(|text| text.trim() == magic) {
                    on_focus();
                }
            }
        });
}
