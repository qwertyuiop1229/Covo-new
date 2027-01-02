#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod google;
mod notification;
mod pairing;
mod resident;
mod update;
mod view_recovery;
use tauri::{
    webview::NewWindowResponse, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

// A taskbar pin must follow the verified launcher across updates and rollbacks.
fn taskbar_launch(hwnd: windows::Win32::Foundation::HWND, clear: bool) -> windows::core::Result<()> {
    use windows::Win32::{
        Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_AppUserModel_RelaunchCommand,
            PKEY_AppUserModel_RelaunchDisplayNameResource, PKEY_AppUserModel_RelaunchIconResource},
        System::Com::StructuredStorage::PROPVARIANT,
        UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow},
    };
    let path = if clear { String::new() } else {
        let Some(path) = resident::launcher() else { return Ok(()) };
        path.to_string_lossy().into_owned()
    };
    let store: IPropertyStore = unsafe { SHGetPropertyStoreForWindow(hwnd)? };
    // Set the ID last, once Explorer can resolve the complete relaunch command.
    for (key, text) in [
        (PKEY_AppUserModel_RelaunchCommand, format!("\"{path}\"")),
        (PKEY_AppUserModel_RelaunchDisplayNameResource, PRODUCT.to_owned()),
        (PKEY_AppUserModel_RelaunchIconResource, format!("{path},0")),
        (PKEY_AppUserModel_ID, APP_ID.to_owned()),
    ] {
        let value = if clear { PROPVARIANT::default() } else { PROPVARIANT::from(text.as_str()) };
        unsafe { store.SetValue(&key, &value)? };
    }
    Ok(())
}

fn title_height(dpi: u32) -> i32 {
    (38 * dpi.max(96)).div_ceil(96) as i32
}

// The entire 38 CSS px title bar belongs to WebView2, including both corners.
// Subtract from Tauri's own region to preserve its side and bottom resize grips.
unsafe fn exclude_title_bar(grip: windows::Win32::Graphics::Gdi::HRGN, width: i32, dpi: u32) -> bool {
    use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, RGN_DIFF};
    let bar = CreateRectRgn(0, 0, width, title_height(dpi));
    if bar.0.is_null() { return false; }
    let ok = CombineRgn(Some(grip), Some(grip), Some(bar), RGN_DIFF).0 != 0;
    let _ = DeleteObject(bar.into());
    ok
}

fn install_tab_edge(window: &WebviewWindow) {
    use windows::{
        core::w,
        Win32::{
            Foundation::{HWND, LPARAM, LRESULT, WPARAM, RECT},
            Graphics::Gdi::{CreateRectRgn, DeleteObject, GetWindowRgn, SetWindowRgn},
            UI::HiDpi::GetDpiForWindow,
            UI::{
                Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
                WindowsAndMessaging::{FindWindowExW, GetClientRect, GetWindowRect,
                    WM_NCDESTROY, WM_SIZE, WM_DPICHANGED, WM_NCHITTEST,
                    HTCLIENT},
            },
        },
    };
    // HTTRANSPARENT only forwards to windows on the same thread. Exclude
    // the strip from Tauri's grip region so WebView2 receives real mouse input.
    unsafe fn clip(parent: HWND) {
        let Ok(child) = FindWindowExW(Some(parent), None,
            w!("TAURI_DRAG_RESIZE_BORDERS"), w!("TAURI_DRAG_RESIZE_WINDOW")) else {return};
        let mut rect = RECT::default();
        if GetClientRect(child, &mut rect).is_err() || rect.right <= 0 {return}
        let grip = CreateRectRgn(0,0,0,0);
        if GetWindowRgn(child,grip).0 == 0 ||
           !exclude_title_bar(grip, rect.right, GetDpiForWindow(parent)) ||
           SetWindowRgn(child,Some(grip),true) == 0 {
            let _ = DeleteObject(grip.into());
        }
    }
    unsafe extern "system" fn edge(
        hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, id: usize, _: usize,
    ) -> LRESULT {
        if msg == WM_NCDESTROY {
            let _ = taskbar_launch(hwnd, true);
            let _ = RemoveWindowSubclass(hwnd, Some(edge), id);
        }
        let result = DefSubclassProc(hwnd, msg, wp, lp);
        // Tao also handles WM_NCHITTEST on the parent. Its top/corner result
        // survives clipping the child and can still intercept caption controls.
        // DefWindowProc can also report caption/system buttons inside this strip.
        if msg == WM_NCHITTEST && result.0 > HTCLIENT as isize {
            let mut frame = RECT::default();
            let mut client = RECT::default();
            let x = lp.0 as i16 as i32;
            let y = (lp.0 >> 16) as i16 as i32;
            if GetWindowRect(hwnd, &mut frame).is_ok()
                // A decorated offline/recovery window still needs its OS frame.
                && GetClientRect(hwnd, &mut client).is_ok()
                && client.bottom == frame.bottom - frame.top
                && (frame.left..frame.right).contains(&x)
                && (0..title_height(GetDpiForWindow(hwnd))).contains(&(y - frame.top))
            {
                return LRESULT(HTCLIENT as isize);
            }
        }
        if msg == WM_SIZE || msg == WM_DPICHANGED {clip(hwnd)}
        result
    }
    if let Ok(parent) = window.hwnd() {
        unsafe {
            let hwnd=HWND(parent.0);
            // Opt into native rounding without Tao's extra resize frame.
            // DWM keeps snapped/maximized windows flush and scales the curve for DPI.
            // Older systems can reject this preference without affecting hit testing.
            use windows::Win32::Graphics::Dwm::{
                DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
            };
            let corners = DWMWCP_ROUND;
            let _ = DwmSetWindowAttribute(
                hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, std::ptr::from_ref(&corners).cast(),
                std::mem::size_of_val(&corners) as u32,
            );
            let _ = SetWindowSubclass(hwnd, Some(edge), 0x434f564f, 0);
            clip(hwnd);
        }
    }
}

fn trusted(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("covo-talk.web.app")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}
fn account_link(url: &Url) -> bool {
    if !trusted(url) || url.path() != "/" || !matches!(url.fragment(), Some("chat" | "talk")) {
        return false;
    }
    let mut slot = false;
    let mut view = false;
    for (key, value) in url.query_pairs() {
        match (key.as_ref(), value.as_ref()) {
            ("accountSlot", "0" | "1" | "2") if !slot => slot = true,
            ("view", "chat") if !view => view = true,
            _ => return false,
        }
    }
    slot
}
fn removing() -> bool {
    std::env::args().nth(1).as_deref() == Some("--remove-device")
}
fn smoke() -> bool {
    std::env::args().nth(1).as_deref() == Some("--verify-login-screen")
}
#[tauri::command]
async fn desktop_window(window: WebviewWindow, action: String) -> Result<bool, String> {
    if window.label() != "main" || !trusted(&window.url().map_err(|e| e.to_string())?) {
        return Err("origin".into());
    }
    let outcome = match action.as_str() {
        "ready" => {
            if smoke() {
                window.app_handle().exit(0)
            }
            return Ok(true);
        }
        "restore" => {
            resident::restore(window.app_handle());
            return Ok(true);
        }
        "remove-confirmed" if removing() => {
            let _ = windows::UI::Notifications::ToastNotificationManager::History()
                .and_then(|history| history.ClearWithId(&APP_ID.into()));
            window.app_handle().exit(47);
            return Ok(true);
        }
        "remove-cancel" if removing() => {
            window.app_handle().exit(0);
            return Ok(true);
        }
        action if BETA && action.starts_with("beta-stage:") => {
            let fields: Vec<_> = action.split(':').collect();
            if fields.len()!=4 || !matches!(fields[1],"auto"|"manual")
                || fields[2].split('.').count()!=3 || !fields[2].split('.').all(|n|n.parse::<u16>().is_ok())
                || fields[3].len()!=44 || !fields[3].bytes().all(|b|b.is_ascii_alphanumeric() || b"+/=".contains(&b)) {
                return Err("version".into());
            }
            let path = resident::launcher().ok_or("not installed")?;
            let manual = fields[1]=="manual";
            std::process::Command::new(path)
                .env("COVO_BETA_TARGET",fields[2]).env("COVO_BETA_KEY",fields[3])
                .env("COVO_CHECK_NOW","1").arg(if manual {"--repair"} else {"--check"})
                .spawn().map_err(|_|"update")?;
            return Ok(true)
        }
        "beta-auto" if cfg!(feature = "beta") => {
            return Ok(resident::launcher()
                .and_then(|path| Some(path.parent()?.join("mode")))
                .is_some_and(|mode| match std::fs::read(mode) {
                    Ok(value) => value == b"0" || value == b"1",
                    Err(e) => e.kind() == std::io::ErrorKind::NotFound,
                }));
        }
        "pair-browser" | "beta-download" => {
            use windows::core::w;
            use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
            let result = unsafe {
                ShellExecuteW(
                    None,
                    w!("open"),
                    if action == "pair-browser" {
                        if BETA {
                            w!("https://covo-talk.web.app/?pairWindows=1&pairChannel=beta#talk")
                        } else {
                            w!("https://covo-talk.web.app/?pairWindows=1&pairChannel=stable#talk")
                        }
                    } else if cfg!(feature = "beta") {
                        w!("https://covo-talk.web.app/?windowsBeta=1#talk")
                    } else {
                        return Ok(false);
                    },
                    None,
                    None,
                    SW_SHOWNORMAL,
                )
            };
            return Ok(result.0 as isize > 32);
        }
        "is-maximized" => return window.is_maximized().map_err(|e| e.to_string()),
        "desktop-shortcut" => {
            let desktop = window.path().desktop_dir().map_err(|e| e.to_string())?;
            return tauri::async_runtime::spawn_blocking(move || {
                resident::desktop_shortcut(&desktop).is_ok()
            }).await.map_err(|e| e.to_string());
        }
        "check-update" => return update::open_check(true),
        "update" => return update::open(),
        "idle-update" => return Ok(update::idle(&window)),
        "custom" => {
            let result = window.set_decorations(false);
            let native = window.clone();
            let _ = window.run_on_main_thread(move || install_tab_edge(&native));
            result
        }
        "standard" => window.set_decorations(true),
        "enter-fullscreen" => window.set_fullscreen(true),
        "leave-fullscreen" => window.set_fullscreen(false),
        "minimize" => window.minimize(),
        "maximize" => match window.is_maximized() {
            Ok(true) => window.unmaximize(),
            Ok(false) => window.maximize(),
            Err(e) => Err(e),
        },
        "drag" => window.start_dragging(),
        "close" => window.close(),
        _ => return Err("action".into()),
    };
    outcome.map(|_| true).map_err(|e| e.to_string())
}
const BETA: bool = cfg!(feature = "beta");
const PRODUCT: &str = if BETA { "Covo Beta" } else { "Covo" };
const APP_ID: &str = if BETA {
    "dev.covo.windows"
} else {
    "dev.covo.windows.stable"
};
const SCHEME: &str = if BETA { "covo" } else { "covo-stable" };

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = APP_ID.into();
    context.config_mut().product_name = Some(PRODUCT.into());
    if std::env::args().nth(1).as_deref() == Some("--check-google-client") {
        std::process::exit(if google::client_id().is_some() { 0 } else { 3 });
    }
    let check = smoke();
    let verify_tray = std::env::args().nth(1).as_deref() == Some("--verify-resident");
    let mut builder = tauri::Builder::default().manage(pairing::Pending::default());
    if !check {
        builder = builder.plugin(tauri_plugin_single_instance::init(move |app, args, _| {
            if args.get(1).map(String::as_str) == Some("--quit-for-setup") {
                if !verify_tray && !removing() && !google::busy() {
                    app.exit(0);
                }
                return;
            }
            if args.get(1).map(String::as_str) == Some("--restart-update") {
                update::restart(app);
                return;
            }
            if args.iter().any(|s| s == "--verify-resident") {
                if verify_tray {
                    if pairing::verify_notice(app) {
                        resident::verify(app.clone());
                    } else {
                        app.exit(11);
                    }
                }
                return;
            }
            if !args.iter().any(|s| s == "--tray") {
                pairing::receive(app, args.get(1).map(String::as_str));
                if !verify_tray {
                    resident::restore(app)
                }
            }
        }));
    }
    builder
        .manage(pairing::Activation::default())
        .manage(notification::ActiveToasts::default())
        .on_window_event(|win, event| {
            if win.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    if win.app_handle().tray_by_id("covo").is_some() && win.hide().is_ok() {
                        api.prevent_close();
                        update::hidden(win.app_handle().clone());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            google::desktop_google,
            pairing::desktop_pair,
            pairing::desktop_activation,
            desktop_window,
            notification::desktop_notice,
            notification::desktop_history
        ])
        .setup(move |app| {
            // The resident app may have exited between detection and the single-instance handoff.
            if std::env::args().nth(1).as_deref() == Some("--quit-for-setup") {
                app.handle().exit(0);
                return Ok(());
            }
            let handle = app.handle().clone();
            pairing::receive(&handle, std::env::args().nth(1).as_deref());
            let tray = !check && !removing() && resident::install(app).is_ok();
            let visible = !check
                && !verify_tray
                && !(tray && std::env::args().nth(1).as_deref() == Some("--tray"));
            let mut view =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    // Let WebView2 deliver File objects to the chat drop zone.
                    .disable_drag_drop_handler()
                    .title(PRODUCT)
                    .decorations(false)
                    // Keep the WebView flush with the physical window corners.
                    .shadow(false)
                    .inner_size(1200., 800.)
                    .min_inner_size(800., 480.)
                    .visible(visible)
                    .focused(visible)
                    .initialization_script(include_str!("bridge.js").replace("__COVO_APP_VERSION__", env!("CARGO_PKG_VERSION")).replace(
                        "__COVO_BETA_VERSION__",
                        if cfg!(feature = "beta") {
                            env!("CARGO_PKG_VERSION")
                        } else {
                            ""
                        },
                    ))
                    .on_navigation(|url| {
                        trusted(url)
                            || (url.scheme() == "http"
                                && url.host_str() == Some("tauri.localhost")
                                && matches!(url.path(), "/" | "/index.html"))
                    })
                    .on_new_window(move |url, _features| {
                        if !check && account_link(&url) {
                            if let Some(main) = handle.get_webview_window("main") {
                                let _ = main.navigate(url);
                            }
                            return NewWindowResponse::Deny;
                        }
                        NewWindowResponse::Deny
                    });
            if removing() {
                view = view.initialization_script(
                    "if(location.origin==='https://covo-talk.web.app'&&window===top)Object.defineProperty(window,'__COVO_REMOVING__',{value:true});"
                );
            }
            if verify_tray {
                if !tray {
                    return Err("tray unavailable".into());
                }
                view = view.position(-20000., -20000.);
            }
            if check || verify_tray {
                let dir = app.path().app_local_data_dir()?.join(if verify_tray {
                    "tray-check"
                } else {
                    "login-check"
                });
                view = view.data_directory(dir);
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let timeout = if verify_tray && std::env::var_os("COVO_TEST_SOAK").is_some() {
                        1200
                    } else {
                        35
                    };
                    std::thread::sleep(std::time::Duration::from_secs(timeout));
                    handle.exit(2)
                });
            }
            let main = view.build()?;
            if let Ok(hwnd) = main.hwnd() {
                let _ = taskbar_launch(windows::Win32::Foundation::HWND(hwnd.0), false);
            }
            install_tab_edge(&main);
            if !check && !verify_tray && !removing() {
                view_recovery::watch(&main);
            }
            // Offline bootstrap cannot invoke commands reserved for the hosted application.
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(9));
                if main.url().map_or(true, |url| !trusted(&url)) {
                    let _ = main.set_decorations(true);
                }
            });
            if !check && !verify_tray && !removing() {
                update::check(app.handle().clone());
            }
            Ok(())
        })
        .build(context)
        .expect("Covo startup")
        .run(move |_, event| {
            if !check && !verify_tray && !removing() && matches!(event, tauri::RunEvent::Ready) {
                update::signal_ready();
            }
            if !check && !verify_tray && !removing() && matches!(event, tauri::RunEvent::Exit) {
                if !view_recovery::is_restarting() { update::finish(); }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn title_corners_are_clickable_and_lower_grips_still_resize() {
        use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, PtInRegion};
        for (width, dpi) in [(800, 96), (1440, 120), (1920, 144), (2560, 192)] {
            unsafe {
                let grip = CreateRectRgn(0, 0, width, 640);
                assert!(exclude_title_bar(grip, width, dpi));
                let bottom = (38 * dpi).div_ceil(96) as i32;
                for x in 0..width {
                    assert!(!PtInRegion(grip, x, 0).as_bool());
                    assert!(!PtInRegion(grip, x, bottom - 1).as_bool());
                }
                for x in [0, width - 1] {
                    assert!(PtInRegion(grip, x, bottom).as_bool());
                    assert!(PtInRegion(grip, x, 639).as_bool());
                }
                let _ = DeleteObject(grip.into());
            }
        }
    }
    #[test]
    fn account_routes() {
        for n in 0..=2 {
            assert!(account_link(
                &Url::parse(&format!(
                    "https://covo-talk.web.app/?view=chat&accountSlot={n}#chat"
                ))
                .unwrap()
            ));
        }
        for bad in [
            "https://example.org/?accountSlot=0#chat",
            "https://covo-talk.web.app/?accountSlot=3#talk",
            "https://covo-talk.web.app/?accountSlot=0&accountSlot=1#talk",
            "https://covo-talk.web.app/?view=manage&accountSlot=1#chat",
            "https://covo-talk.web.app/?accountSlot=2#manage",
        ] {
            assert!(!account_link(&Url::parse(bad).unwrap()));
        }
    }
    #[test]
    fn origin_boundaries() {
        assert!(trusted(
            &Url::parse("https://covo-talk.web.app/?accountSlot=2#talk").unwrap()
        ));
        for url in [
            "http://covo-talk.web.app/",
            "https://covo-talk.web.app.example.org/",
            "https://example.com@covo-talk.web.app/",
            "https://covo-talk.web.app:8443/",
            "https://covo-talk.pages.dev/",
            "https://accounts.google.com/",
            "file:///local",
        ] {
            assert!(!trusted(&Url::parse(url).unwrap()), "{url}");
        }
    }
}
