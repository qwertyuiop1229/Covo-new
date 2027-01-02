use std::{
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewWindow};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
use windows::{core::w, Win32::UI::WindowsAndMessaging::*};

static RESTARTING: AtomicBool = AtomicBool::new(false);
pub fn is_restarting() -> bool {
    RESTARTING.load(Ordering::SeqCst)
}

fn action(kind: COREWEBVIEW2_PROCESS_FAILED_KIND, repeated: bool) -> Option<bool> {
    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => Some(true),
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => Some(repeated),
        _ => None, // GPU and utility processes are restarted by WebView2 itself.
    }
}

// Do not recreate a WebView inside its own COM callback. The existing launcher
// waits for the single-instance lock to clear and verifies the active package.
fn recover(app: AppHandle, started: Instant) {
    if RESTARTING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let retry = std::env::var_os("COVO_VIEW_RETRIED").is_some()
            && started.elapsed() < Duration::from_secs(90);
        let visible = app
            .get_webview_window("main")
            .is_some_and(|w| w.is_visible().unwrap_or(true));
        if retry
            && (!visible
                || unsafe {
                    MessageBoxW(None, w!("画面の表示に再び失敗しました。Covo を再起動しますか？\n繰り返す場合は、画面に重ねて表示するツールを終了してからお試しください。"),
                w!("Covo"), MB_RETRYCANCEL | MB_ICONWARNING) != IDRETRY
                })
        {
            app.exit(0);
            return;
        }
        let spawned = crate::resident::launcher().and_then(|launcher| {
            Command::new(launcher)
                .arg("--idle")
                .env("COVO_VIEW_RETRIED", "1")
                .env("COVO_RESTORE_VIEW", if visible { "1" } else { "0" })
                .spawn()
                .ok()
        });
        if spawned.is_none() {
            RESTARTING.store(false, Ordering::SeqCst);
            unsafe {
                MessageBoxW(
                    None,
                    w!("画面を復旧できませんでした。スタートメニューから Covo を開いてください。"),
                    w!("Covo"),
                    MB_ICONWARNING,
                );
            }
        }
        app.exit(0);
    });
}

pub fn watch(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let started = Instant::now();
    let _ = window.with_webview(move |view| unsafe {
        let Ok(web) = view.controller().CoreWebView2() else {
            return recover(app, started);
        };
        let mut token = 0;
        let handle = app.clone();
        let mut last: Option<Instant> = None;
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            if let Some(args) = args {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let repeated = last.is_some_and(|at| at.elapsed() < Duration::from_secs(30));
                if let Some(restart) = action(kind, repeated) {
                    if restart || sender.is_none_or(|web| web.Reload().is_err()) {
                        recover(handle.clone(), started);
                    } else {
                        last = Some(Instant::now());
                    }
                }
            }
            Ok(())
        }));
        let _ = web.add_ProcessFailed(&handler, &mut token);
        let mut pid = 0;
        if web.BrowserProcessId(&mut pid).is_err() || pid == 0 {
            recover(app, started);
        }
    });
}

#[test]
fn failures() {
    assert_eq!(
        action(
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            false
        ),
        Some(true)
    );
    assert_eq!(
        action(
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            false
        ),
        Some(false)
    );
    assert_eq!(
        action(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, true),
        Some(true)
    );
    assert_eq!(
        action(COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED, true),
        None
    );
}
