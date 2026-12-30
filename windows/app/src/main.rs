#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod notification;
mod pairing;
mod resident;
mod update;
use tauri::{
    webview::NewWindowResponse, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

fn trusted(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("covo-talk.web.app")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}
fn account_link(url: &Url) -> bool {
    trusted(url)
        && url.path() == "/"
        && matches!(url.fragment(), Some("chat" | "talk"))
        && url
            .query_pairs()
            .any(|(key, value)| key == "accountSlot" && matches!(value.as_ref(), "0" | "1" | "2"))
}
fn auth_page(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some("accounts.google.com" | "covo-talk.firebaseapp.com")
        )
}
fn smoke() -> bool {
    std::env::args().nth(1).as_deref() == Some("--verify-login-screen")
}
#[tauri::command]
fn desktop_window(window: WebviewWindow, action: String) -> Result<bool, String> {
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
        "update" => return update::open(),
        "idle-update" => return Ok(update::idle(&window)),
        "custom" => window.set_decorations(false),
        "standard" => window.set_decorations(true),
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
fn main() {
    let check = smoke();
    let verify_tray = std::env::args().nth(1).as_deref() == Some("--verify-resident");
    let mut builder = tauri::Builder::default().manage(pairing::Pending::default());
    if !check {
        builder = builder.plugin(tauri_plugin_single_instance::init(move |app, args, _| {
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
            pairing::desktop_pair,
            pairing::desktop_activation,
            desktop_window,
            notification::desktop_notice,
            notification::desktop_history
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            pairing::receive(&handle, std::env::args().nth(1).as_deref());
            let tray = !check && resident::install(app).is_ok();
            let visible = !check
                && !verify_tray
                && !(tray && std::env::args().nth(1).as_deref() == Some("--tray"));
            let mut view =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Covo")
                    .inner_size(1200., 800.)
                    .min_inner_size(800., 480.)
                    .visible(visible)
                    .focused(visible)
                    .initialization_script(include_str!("bridge.js"))
                    .on_navigation(|url| {
                        trusted(url)
                            || (url.scheme() == "http"
                                && url.host_str() == Some("tauri.localhost")
                                && matches!(url.path(), "/" | "/index.html"))
                    })
                    .on_new_window(move |url, features| {
                        if !check && account_link(&url) {
                            if let Some(main) = handle.get_webview_window("main") {
                                let _ = main.navigate(url);
                            }
                            return NewWindowResponse::Deny;
                        }
                        if !auth_page(&url) || check {
                            return NewWindowResponse::Deny;
                        }
                        match WebviewWindowBuilder::new(
                            &handle,
                            "signin",
                            WebviewUrl::External(url),
                        )
                        .window_features(features)
                        .title("Covo • ログイン")
                        .on_navigation(auth_page)
                        .on_new_window(|_, _| NewWindowResponse::Deny)
                        .build()
                        {
                            Ok(window) => NewWindowResponse::Create { window },
                            Err(_) => NewWindowResponse::Deny,
                        }
                    });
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
            view.build()?;
            if !check && !verify_tray {
                update::check(app.handle().clone());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Covo startup")
        .run(move |_, event| {
            if !check && !verify_tray && matches!(event, tauri::RunEvent::Ready) {
                update::signal_ready();
            }
            if !check && !verify_tray && matches!(event, tauri::RunEvent::Exit) {
                update::finish();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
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
        assert!(auth_page(
            &Url::parse("https://covo-talk.firebaseapp.com/__/auth/handler").unwrap()
        ));
        assert!(!auth_page(
            &Url::parse("https://accounts.google.com.example.org").unwrap()
        ));
    }
}
