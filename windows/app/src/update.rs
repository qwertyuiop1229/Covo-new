use crate::resident::launcher;
use std::{
    process::Command,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Sender},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

static LAST_CHECK: AtomicU64 = AtomicU64::new(0);
struct IdleTimer {
    since: Instant,
    _cancel: Sender<()>,
}
static IDLE: Mutex<Option<IdleTimer>> = Mutex::new(None);
const WAIT: Duration = Duration::from_secs(900);
fn due(elapsed: Duration, visible: bool, signin: bool) -> bool {
    elapsed >= WAIT && !visible && !signin
}
#[test]
fn idle_requires_full_delay_and_no_ui() {
    assert!(!due(WAIT - Duration::from_millis(1), false, false));
    assert!(due(WAIT, false, false));
    assert!(!due(WAIT, true, false));
    assert!(!due(WAIT, false, true));
}
static REOPEN: AtomicBool = AtomicBool::new(false);

pub fn open() -> Result<bool, String> {
    open_check(false)
}
pub fn open_check(check: bool) -> Result<bool, String> {
    let path = launcher().ok_or("not installed")?;
    Command::new(path)
        .arg("--repair")
        .env("COVO_CHECK_NOW", if check { "1" } else { "0" })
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
    if let Ok(mut timer) = IDLE.lock() {
        *timer = None;
    }
}
pub fn hidden(app: AppHandle) {
    if !pending(true) {
        return;
    }
    let (tx, rx) = mpsc::channel();
    let since = Instant::now();
    if let Ok(mut timer) = IDLE.lock() {
        *timer = Some(IdleTimer { since, _cancel: tx });
    } else {
        return;
    }
    std::thread::spawn(move || {
        if !matches!(rx.recv_timeout(WAIT), Err(mpsc::RecvTimeoutError::Timeout)) || !pending(true)
        {
            return;
        }
        if let Some(win) = app.get_webview_window("main") {
            if !win.is_visible().unwrap_or(true) && !super::google::busy() {
                let _ = win.eval("window.dispatchEvent(new Event('covo-idle-update'))");
            }
        }
    });
}
pub fn idle(win: &tauri::WebviewWindow) -> bool {
    let visible = win.is_visible().unwrap_or(true);
    let signin = super::google::busy();
    if !pending(true)
        || !IDLE.lock().ok().is_some_and(|timer| {
            timer
                .as_ref()
                .is_some_and(|entry| due(entry.since.elapsed(), visible, signin))
        })
    {
        return false;
    }
    active();
    REOPEN.store(true, Ordering::SeqCst);
    win.app_handle().exit(0);
    true
}
pub fn check(app: AppHandle) {
    if cfg!(feature = "beta") {
        // The signed-in UI checks the private channel after authorization.
        return;
    }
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
            // Spread background checks on shared networks. Manual checks remain immediate.
            std::thread::sleep(Duration::from_secs(
                2 + u64::from(std::process::id() / 4) % 29,
            ));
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
