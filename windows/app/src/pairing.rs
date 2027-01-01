use std::sync::Mutex;
use std::time::Instant;
use tauri::{Manager, WebviewWindow};

#[derive(Default)]
pub struct Pending(Mutex<Option<(String, Instant)>>);

fn parse(arg: &str) -> Option<String> {
    let token = arg.strip_prefix(crate::SCHEME)?.strip_prefix("://pair/")?;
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
#[derive(Default)]
pub struct Activation(Mutex<Option<(String, Instant)>>);
#[tauri::command]
pub fn desktop_activation(
    window: WebviewWindow,
    state: tauri::State<'_, Activation>,
) -> Option<String> {
    if window.label() != "main" || !super::trusted(&window.url().ok()?) {
        return None;
    }
    let (tag, time) = state.0.lock().ok()?.take()?;
    (time.elapsed().as_secs() < 300).then_some(tag)
}
pub fn receive(app: &tauri::AppHandle, arg: Option<&str>) {
    if let Some(tag) = arg
        .and_then(|v| v.strip_prefix(crate::SCHEME)?.strip_prefix("://notice/"))
        .filter(|tag| crate::notification::valid_tag(tag))
    {
        if let Ok(mut pending) = app.state::<Activation>().0.lock() {
            *pending = Some((tag.to_owned(), Instant::now()));
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.eval("window.dispatchEvent(new Event('covo-activation-pending'))");
        }
        return;
    }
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

pub fn verify_notice(app: &tauri::AppHandle) -> bool {
    app.state::<Activation>()
        .0
        .lock()
        .ok()
        .and_then(|mut v| v.take())
        .is_some_and(|(tag, _)| tag == "CovoTest12345678")
}

#[test]
fn accepts_only_pair_links() {
    let url = &format!(
        "{}://pair/6f708551-3624-4c74-abca-ff1234567890",
        crate::SCHEME
    );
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
