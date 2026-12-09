//! Uploads must send every local file the current extension filter allows and the
//! remote does not already hold, whatever the filter was before the change and
//! whether the remote listing cache was cleared in between.

use scs_rclient_lib::dav_client::Client;
use scs_rclient_lib::webdav::{
    clear_remote_cache, execute_webdav_action_with_progress, ExtensionFilter, ExtensionFilterMode,
};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::Duration;

/// Every case sets process-wide environment (cache file, loopback allowance).
static SERIAL: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug)]
enum Layout {
    Flat,
    Nested,
}

fn local_files(layout: Layout) -> Vec<(&'static str, &'static str)> {
    match layout {
        Layout::Flat => vec![
            ("page.html", "<p>page</p>"),
            ("notes.txt", "notes body"),
            ("data.bin", "binary payload"),
            ("img.png", "png pixels"),
        ],
        Layout::Nested => vec![
            ("docs/page.html", "<p>page</p>"),
            ("docs/notes.txt", "notes body"),
            ("data.bin", "binary payload"),
            ("img/img.png", "png pixels"),
        ],
    }
}

#[derive(Clone, Copy, Debug)]
enum Filter {
    Off,
    Whitelist,
    Blacklist,
}

impl Filter {
    fn build(self) -> Option<ExtensionFilter> {
        match self {
            Filter::Off => None,
            Filter::Whitelist => Some(ExtensionFilter::new(
                ExtensionFilterMode::Whitelist,
                &["html".to_string()],
            )),
            Filter::Blacklist => Some(ExtensionFilter::new(
                ExtensionFilterMode::Blacklist,
                &["txt".to_string()],
            )),
        }
    }

    fn allows(self, name: &str) -> bool {
        let ext = name.rsplit('.').next().unwrap_or("");
        match self {
            Filter::Off => true,
            Filter::Whitelist => ext == "html",
            Filter::Blacklist => ext != "txt",
        }
    }
}

/// Files the mock remote holds, plus every path a PUT touched, in arrival order.
#[derive(Default)]
struct Remote {
    files: Mutex<BTreeMap<String, String>>,
    puts: Mutex<Vec<String>>,
}

impl Remote {
    fn take_puts(&self) -> Vec<String> {
        let mut puts = std::mem::take(&mut *self.puts.lock().unwrap());
        puts.sort();
        puts
    }
}

fn read_request(stream: &mut TcpStream) -> Option<String> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(head_end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..head_end]).to_ascii_lowercase();
            let body_len = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            if buf.len() >= head_end + 4 + body_len {
                break;
            }
        }
    }
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn response(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/xml; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn listing(remote: &Remote) -> String {
    let mut xml = String::from(
        r#"<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"#,
    );
    for (name, body) in remote.files.lock().unwrap().iter() {
        xml.push_str(&format!(
            r#"<D:response><D:href>/dav/{name}</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>{}</D:getcontentlength><D:getlastmodified>Sun, 01 Jan 2040 00:00:00 GMT</D:getlastmodified></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"#,
            body.len()
        ));
    }
    xml.push_str("</D:multistatus>");
    xml
}

fn handle(stream: &mut TcpStream, remote: &Remote) {
    let Some(request) = read_request(stream) else {
        return;
    };
    let mut parts = request.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");
    let name = path.strip_prefix("/dav/").unwrap_or("").to_string();
    let reply = match method {
        "PROPFIND" => response("207 Multi-Status", &listing(remote)),
        "PUT" => {
            let body = request
                .split_once("\r\n\r\n")
                .map(|(_, body)| body.to_string())
                .unwrap_or_default();
            remote.files.lock().unwrap().insert(name.clone(), body);
            remote.puts.lock().unwrap().push(name);
            response("201 Created", "")
        }
        "MKCOL" => response("201 Created", ""),
        _ => response("405 Method Not Allowed", ""),
    };
    let _ = stream.write_all(reply.as_bytes());
}

/// Starts an in-process WebDAV server; the listener thread lives for the test binary.
fn start_mock() -> (String, std::sync::Arc<Remote>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let remote = std::sync::Arc::new(Remote::default());
    let shared = remote.clone();
    std::thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(stream) = conn else { continue };
            let shared = shared.clone();
            std::thread::spawn(move || {
                let mut stream = stream;
                handle(&mut stream, &shared);
            });
        }
    });
    (format!("http://127.0.0.1:{port}/dav/"), remote)
}

fn put(url: &str, local: &Path, filter: Filter) -> Result<(), String> {
    let client = Client::init("u", "p", url)?;
    let cancel = AtomicBool::new(false);
    let filter = filter.build();
    let log = Mutex::new(String::new());
    let result = execute_webdav_action_with_progress(
        &client,
        "put",
        url,
        local,
        &cancel,
        None,
        None,
        &[],
        filter.as_ref(),
        |_| {},
        |msg: &str| log.lock().unwrap().push_str(msg),
    );
    result.map_err(|e| format!("{e}\nlog:\n{}", log.lock().unwrap()))
}

/// The files a correct upload must send: allowed now, and not already held remotely.
fn expected(files: &[(&str, &str)], filter: Filter, already_remote: &[String]) -> Vec<String> {
    let mut names: Vec<String> = files
        .iter()
        .map(|(name, _)| name.to_string())
        .filter(|name| filter.allows(name) && !already_remote.contains(name))
        .collect();
    names.sort();
    names
}

fn run_case(
    layout: Layout,
    preseed: bool,
    before: Filter,
    after: Filter,
    clear_cache_between: bool,
) {
    let _serial = SERIAL.lock().unwrap_or_else(|p| p.into_inner());
    let tag = format!(
        "layout={layout:?} preseed={preseed} before={before:?} after={after:?} clear_cache={clear_cache_between}"
    );
    let files = local_files(layout);
    let base = std::env::temp_dir().join(format!(
        "scs_filter_cache_{}_{}",
        std::process::id(),
        tag.replace(|c: char| !c.is_alphanumeric(), "_")
    ));
    let _ = std::fs::remove_dir_all(&base);
    let local = base.join("local");
    std::fs::create_dir_all(&local).unwrap();
    for (name, body) in &files {
        let path = local.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
    }
    std::env::set_var("ALLOW_INSECURE_WEBDAV", "1");
    // Under a live TEST_WEBDAV_URL the cache stays off unless explicitly enabled.
    std::env::set_var("ENABLE_WEBDAV_CACHE_IN_TEST", "1");
    std::env::remove_var("WEBDAV_CACHE_DISABLED");
    std::env::set_var("WEBDAV_CACHE_FILE", base.join("cache.json"));

    let (url, remote) = start_mock();
    let preseeded: Vec<String> = if preseed {
        let (name, body) = files[0];
        remote.files.lock().unwrap().insert(name.to_string(), body.to_string());
        vec![name.to_string()]
    } else {
        Vec::new()
    };

    put(&url, &local, before).unwrap_or_else(|e| panic!("[{tag}] first run failed: {e}"));
    let first = remote.take_puts();
    assert_eq!(first, expected(&files, before, &preseeded), "[{tag}] first run uploads");

    if clear_cache_between {
        clear_remote_cache().unwrap();
    }

    put(&url, &local, after).unwrap_or_else(|e| panic!("[{tag}] second run failed: {e}"));
    let second = remote.take_puts();
    let mut held = preseeded.clone();
    held.extend(first);
    assert_eq!(
        second,
        expected(&files, after, &held),
        "[{tag}] second run must upload every allowed local file the remote lacks"
    );

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn clearing_whitelist_and_cache_uploads_every_unsent_file() {
    run_case(Layout::Flat, false, Filter::Whitelist, Filter::Off, true);
}

#[test]
fn clearing_whitelist_keeping_cache_uploads_every_unsent_file() {
    run_case(Layout::Flat, false, Filter::Whitelist, Filter::Off, false);
}

#[test]
fn all_filter_and_cache_combinations_upload_every_unsent_file() {
    let filters = [Filter::Off, Filter::Whitelist, Filter::Blacklist];
    for layout in [Layout::Flat, Layout::Nested] {
        for preseed in [false, true] {
            for before in filters {
                for after in filters {
                    for clear in [true, false] {
                        run_case(layout, preseed, before, after, clear);
                    }
                }
            }
        }
    }
}
