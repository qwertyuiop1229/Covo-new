#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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
    let mut builder = tauri::Builder::default();
    if !check {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.show();
                let _ = main.unminimize();
                let _ = main.set_focus();
            }
        }));
    }
    builder
        .invoke_handler(tauri::generate_handler![desktop_window])
        .setup(move |app| {
            let handle = app.handle().clone();
            let mut view =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Covo")
                    .inner_size(1200., 800.)
                    .min_inner_size(800., 480.)
                    .visible(!check)
                    .focused(!check)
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
            if check {
                let dir = app.path().app_local_data_dir()?.join("login-check");
                view = view.data_directory(dir);
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(35));
                    handle.exit(2)
                });
            }
            view.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Covo startup");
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
