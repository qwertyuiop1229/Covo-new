use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::atomic::{AtomicU8, Ordering},
    time::{Duration, Instant},
};
use tauri::{Url, WebviewWindow};
use windows::{
    core::{w, HSTRING},
    Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
};

static FLOW: AtomicU8 = AtomicU8::new(0);
pub fn busy() -> bool {
    FLOW.load(Ordering::SeqCst) != 0
}
struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        FLOW.store(0, Ordering::SeqCst)
    }
}
type Result<T> = std::result::Result<T, &'static str>;
fn random() -> Result<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "random")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
fn authorize(id: &str, redirect: &str, state: &str, verifier: &str) -> Url {
    let mut url = Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
    url.query_pairs_mut().extend_pairs([
        ("client_id", id),
        ("response_type", "code"),
        ("redirect_uri", redirect),
        ("scope", "openid email profile"),
        ("prompt", "select_account"),
        ("state", state),
        ("code_challenge_method", "S256"),
        (
            "code_challenge",
            &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
        ),
    ]);
    url
}
fn callback(raw: &str, host: &str, state: &str) -> Option<Result<String>> {
    let mut lines = raw.split("\r\n");
    let target = lines
        .next()?
        .strip_prefix("GET /?")?
        .strip_suffix(" HTTP/1.1")?;
    let mut hosts = lines
        .take_while(|l| !l.is_empty())
        .filter_map(|l| l.split_once(':'))
        .filter(|(k, _)| k.eq_ignore_ascii_case("host"));
    if hosts.next()?.1.trim() != host || hosts.next().is_some() {
        return None;
    }
    let mut code = None;
    let mut confirmed = false;
    for (key, value) in tauri::Url::parse(&format!("http://127.0.0.1/?{target}"))
        .ok()?
        .query_pairs()
    {
        match key.as_ref() {
            "state" if !confirmed && value == state => confirmed = true,
            "code" if code.is_none() && !value.is_empty() => code = Some(Ok(value.into_owned())),
            "error" if code.is_none() => code = Some(Err("cancel")),
            "state" | "error" | "code" => return None,
            _ => {}
        }
    }
    if confirmed {
        code
    } else {
        None
    }
}
fn callback_page(success: bool) -> String {
    let (result, title, hint) = if success {
        ("success", "ブラウザーでの認証が完了しました", "このタブを閉じて、Windows 版に戻ってください。")
    } else {
        ("failure", "認証を完了できませんでした", "Windows 版に戻って、もう一度お試しください。")
    };
    include_str!("signed-in.html")
        .replace("{{result}}", result)
        .replace("{{title}}", title)
        .replace("{{hint}}", hint)
}

fn read_callback(stream: &mut TcpStream, host: &str, state: &str) -> Option<Result<String>> {
    stream.set_read_timeout(Some(Duration::from_secs(1))).ok()?;
    stream
        .set_write_timeout(Some(Duration::from_secs(1)))
        .ok()?;
    let mut data = [0; 8192];
    let mut len = 0;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(2) {
        let n = stream.read(&mut data[len..]).ok()?;
        if n == 0 {
            return None;
        }
        len += n;
        if data[..len].windows(4).any(|v| v == b"\r\n\r\n") {
            return callback(std::str::from_utf8(&data[..len]).ok()?, host, state);
        }
    }
    None
}
fn wait(
    listener: TcpListener,
    state: &str,
    timeout: Duration,
    exchange: impl FnOnce(String) -> Result<String>,
) -> Result<String> {
    let host = listener.local_addr().map_err(|_| "local")?.to_string();
    listener.set_nonblocking(true).map_err(|_| "local")?;
    let start = Instant::now();
    while start.elapsed() < timeout && FLOW.load(Ordering::SeqCst) != 2 {
        match listener.accept() {
            Ok((mut stream, _)) => {
                stream.set_nonblocking(false).map_err(|_| "local")?;
                if let Some(r) = read_callback(&mut stream, &host, state) {
                    drop(listener);
                    let result = if FLOW.load(Ordering::SeqCst) == 2 {
                        Err("cancel")
                    } else {
                        r.and_then(exchange)
                    };
                    let success = result.is_ok() && FLOW.load(Ordering::SeqCst) != 2;
                    let page = callback_page(success);
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'\r\nConnection: close\r\n\r\n{page}");
                    return result;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100))
            }
            _ => return Err("local"),
        }
    }
    Err("cancel")
}
pub fn client_id() -> Option<&'static str> {
    option_env!("COVO_GOOGLE_DESKTOP_ID").filter(|v| {
        v.strip_suffix(".apps.googleusercontent.com")
            .is_some_and(|name| {
                !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
    })
}
fn login() -> Result<String> {
    let id = client_id().ok_or("config")?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| "local")?;
    let redirect = format!("http://{}/", listener.local_addr().map_err(|_| "local")?);
    let verifier = random()?;
    let state = random()?;
    let url = authorize(id, &redirect, &state, &verifier);
    let opened = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(url.as_str()),
            None,
            None,
            SW_SHOWNORMAL,
        )
    };
    if opened.0 as isize <= 32 {
        return Err("browser");
    }
    wait(listener, &state, Duration::from_secs(180), |code| {
        exchange_code(id, &redirect, &verifier, code)
    })
}
fn exchange_code(id: &str, redirect: &str, verifier: &str, code: String) -> Result<String> {
    let mut params = vec![
        ("client_id", id),
        ("code", &code),
        ("redirect_uri", redirect),
        ("code_verifier", verifier),
        ("grant_type", "authorization_code"),
    ];
    if let Some(value) = option_env!("COVO_GOOGLE_DESKTOP_SECRET").filter(|v| !v.is_empty()) {
        params.push(("client_secret", value))
    }
    let res = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "network")?
        .post("https://oauth2.googleapis.com/token")
        .form(&params)
        .send()
        .map_err(|_| "network")?;
    if !res.status().is_success() {
        return Err("exchange");
    }
    #[derive(serde::Deserialize)]
    struct Token {
        id_token: String,
    }
    let token: Token = serde_json::from_reader(res.take(65536)).map_err(|_| "exchange")?;
    if token.id_token.is_empty() {
        return Err("exchange");
    }
    Ok(token.id_token)
}
#[tauri::command]
pub async fn desktop_google(window: WebviewWindow, cancel: bool) -> Result<String> {
    if window.label() != "main" || !super::trusted(&window.url().map_err(|_| "origin")?) {
        return Err("origin");
    }
    if cancel {
        let _ = FLOW.compare_exchange(1, 2, Ordering::SeqCst, Ordering::SeqCst);
        return Ok(String::new());
    }
    FLOW.compare_exchange(0, 1, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "busy")?;
    let guard = Guard;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let result = login();
        if FLOW.load(Ordering::SeqCst) == 2 {
            return Err("cancel");
        }
        result
    })
    .await
    .map_err(|_| "cancel")?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires an explicit interactive run and a Google account"]
    fn browser_oauth() {
        assert_eq!(std::env::var("COVO_INTERACTIVE_GOOGLE").as_deref(), Ok("1"));
        let token = login().expect("Google authorization failed");
        assert!(!token.is_empty(), "No Google ID token returned");
        // Do not log the ID token or persist a session in this standalone probe.
        drop(token);
        println!("\nCOVO_GOOGLE_OAUTH_OK");
    }
    #[test]
    fn browser_result_pages() {
        let success = callback_page(true);
        let failure = callback_page(false);
        assert!(success.contains("認証が完了しました"));
        assert!(failure.contains("認証を完了できませんでした"));
        for page in [success, failure] {
            assert!(!page.contains("{{"));
            assert!(!page.contains("Covo ✓"));
            assert!(!page.contains("<script"));
        }
    }
    #[test]
    fn state_and_host() {
        let check = |q: &str| {
            callback(
                &format!("GET /?{q} HTTP/1.1\r\nHost: 127.0.0.1:80\r\n\r\n"),
                "127.0.0.1:80",
                "expected",
            )
        };
        for q in [
            "code=a",
            "state=other&code=a",
            "state=expected&state=expected&code=a",
            "state=expected&code=a&error=x",
        ] {
            assert_eq!(check(q), None)
        }
        assert_eq!(
            check("state=expected&error=access_denied"),
            Some(Err("cancel"))
        );
        assert_eq!(
            callback(
                "GET /?state=a&code=x HTTP/1.1\r\nHost: other\r\n\r\n",
                "127.0.0.1:80",
                "a"
            ),
            None
        );
    }
    #[test]
    fn local_redirect() {
        let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let host = l.local_addr().unwrap();
        let t = std::thread::spawn(move || wait(l, "valid", Duration::from_secs(5), Ok));
        for s in ["wrong", "valid"] {
            let mut c = TcpStream::connect(host).unwrap();
            write!(
                c,
                "GET /?state={s}&code=a%2Bb HTTP/1.1\r\nHost: {host}\r\n\r\n"
            )
            .unwrap();
            let mut response = String::new();
            c.read_to_string(&mut response).unwrap();
            assert_eq!(response.starts_with("HTTP/1.1 200"), s == "valid");
            assert!(!response.contains("a+b"));
        }
        assert_eq!(t.join().unwrap().unwrap(), "a+b");
        assert!(TcpStream::connect_timeout(&host, Duration::from_millis(150)).is_err());
    }
    #[test]
    fn callback_reports_exchange_failure_and_cancellation() {
        for (query, expected) in [("code=sample", "exchange"), ("error=access_denied", "cancel")] {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let host = listener.local_addr().unwrap();
            let task = std::thread::spawn(move || {
                wait(listener, "valid", Duration::from_secs(5), |_| Err("exchange"))
            });
            let mut stream = TcpStream::connect(host).unwrap();
            write!(stream, "GET /?state=valid&{query} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).unwrap();
            assert_eq!(task.join().unwrap(), Err(expected));
            assert!(response.contains("data-result=\"failure\""));
            assert!(!response.contains("sample"));
        }
    }
    #[test]
    fn challenge() {
        let verifier = random().unwrap();
        let state = random().unwrap();
        let url = authorize("client", "http://127.0.0.1:8888/", &state, &verifier);
        assert!(!url.as_str().contains(&verifier));
        assert!(url.as_str().contains("code_challenge_method=S256"));
        assert_eq!(url.host_str(), Some("accounts.google.com"));
    }
}
