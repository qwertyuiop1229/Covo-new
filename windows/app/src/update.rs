use crate::resident::launcher;
use std::{
    process::Command,
    sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Manager};

static LAST_CHECK: AtomicU64 = AtomicU64::new(0);
static IDLE: AtomicUsize = AtomicUsize::new(0);
static REOPEN: AtomicBool = AtomicBool::new(false);

pub fn open() -> Result<bool, String> {
    let path = launcher().ok_or("not installed")?;
    Command::new(path)
        .arg("--repair")
        .spawn()
        .map_err(|_| "update")?;
    Ok(true)
}
fn pending(idle: bool) -> bool {
    launcher()
        .and_then(|p| {
            let root = p.parent()?;
            Some(
                root.join("pending").is_file()
                    && (!idle || std::fs::read(root.join("mode")).ok()? == b"1"),
            )
        })
        .unwrap_or(false)
}
pub fn active() {
    IDLE.fetch_add(1, Ordering::SeqCst);
}
pub fn hidden(app: AppHandle) {
    let ticket = IDLE.fetch_add(1, Ordering::SeqCst) + 1;
    if !pending(true) {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(900));
        if IDLE.load(Ordering::SeqCst) != ticket || !pending(true) {
            return;
        }
        if let Some(win) = app.get_webview_window("main") {
            if !win.is_visible().unwrap_or(true) && app.get_webview_window("signin").is_none() {
                let _ = win.eval("window.dispatchEvent(new Event('covo-idle-update'))");
            }
        }
    });
}
pub fn idle(win: &tauri::WebviewWindow) -> bool {
    if !pending(true)
        || win.is_visible().unwrap_or(true)
        || win.app_handle().get_webview_window("signin").is_some()
    {
        return false;
    }
    REOPEN.store(true, Ordering::SeqCst);
    win.app_handle().exit(0);
    true
}
pub fn check(app: AppHandle) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    if LAST_CHECK
        .try_update(Ordering::SeqCst, Ordering::SeqCst, |last| {
            (now.saturating_sub(last) >= 43200).then_some(now)
        })
        .is_err()
    {
        return;
    }
    if let Some(path) = launcher() {
        std::thread::spawn(move || {
            let _ = Command::new(path).arg("--check").status();
            if let Some(win) = app.get_webview_window("main") {
                if !win.is_visible().unwrap_or(true) {
                    hidden(app);
                }
            }
        });
    }
}
pub fn restart(app: &AppHandle) {
    if pending(false) {
        app.exit(0);
    }
}
pub fn finish() {
    if pending(false) {
        if let Some(path) = launcher() {
            let arg = if REOPEN.load(Ordering::SeqCst) {
                "--idle"
            } else {
                "--finish"
            };
            let _ = Command::new(path).arg(arg).spawn();
        }
    }
}

// Native startup is independent of the network and of a successful Web login.
pub fn signal_ready() {
    if let Some(path) = launcher() {
        if let Some(root) = path.parent() {
            let _ = std::fs::write(root.join(format!("ready-{}", std::process::id())), b"1");
        }
    }
}
