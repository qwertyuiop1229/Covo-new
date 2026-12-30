use std::sync::Mutex;
use std::time::Instant;
use tauri::{Manager, WebviewWindow};

#[derive(Default)]
pub struct Pending(Mutex<Option<(String, Instant)>>);

fn parse(arg: &str) -> Option<String> {
    let token = arg.strip_prefix("covo://pair/")?;
    if token.len() != 36
        || !token.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
    {
        return None;
    }
    Some(token.to_owned())
}
pub fn receive(app: &tauri::AppHandle, arg: Option<&str>) {
    let Some(token) = arg.and_then(parse) else {
        return;
    };
    if let Ok(mut pending) = app.state::<Pending>().0.lock() {
        *pending = Some((token, Instant::now()));
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval("window.dispatchEvent(new Event('covo-pair-request'))");
    }
}
#[tauri::command]
pub fn desktop_pair(window: WebviewWindow, state: tauri::State<'_, Pending>) -> Option<String> {
    if window.label() != "main" || !super::trusted(&window.url().ok()?) {
        return None;
    }
    let (token, time) = state.0.lock().ok()?.take()?;
    (time.elapsed().as_secs() < 120).then_some(token)
}

#[test]
fn accepts_only_pair_links() {
    let url = "covo://pair/6f708551-3624-4c74-abca-ff1234567890";
    assert!(parse(url).is_some());
    for bad in [
        format!("{url}/"),
        format!("{url}?next=a"),
        url.replace("pair", "other"),
        url.replace("ff", "zz"),
    ] {
        assert!(parse(&bad).is_none());
    }
}
