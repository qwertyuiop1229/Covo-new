use std::{io, path::Path};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};
use winreg::{
    enums::{HKEY_CURRENT_USER, KEY_SET_VALUE},
    RegKey,
};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const VALUE: &str = if crate::BETA {
    "CovoDesktop"
} else {
    "CovoStable"
};
const OPTIONS: [(&str, &str); 3] = [
    ("off", "起動しない"),
    ("tray", "トレイに常駐"),
    ("open", "ウィンドウを開く"),
];

fn command(exe: &Path, mode: &str) -> io::Result<Option<String>> {
    let path = exe.to_str().ok_or(io::ErrorKind::InvalidInput)?;
    match mode {
        "off" => Ok(None),
        "tray" | "open" => Ok(Some(format!(
            "\"{path}\"{}",
            if mode == "tray" { " --tray" } else { "" }
        ))),
        _ => Err(io::ErrorKind::InvalidInput.into()),
    }
}
fn startup() -> usize {
    let value: io::Result<String> = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(RUN)
        .and_then(|k| k.get_value(VALUE));
    match value {
        Ok(line) if line.ends_with(" --tray") => 1,
        Ok(_) => 2,
        Err(_) => 0,
    }
}
pub fn launcher() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let versions = exe.parent()?.parent()?;
    if versions.file_name()? != "versions" {
        return None;
    }
    let path = versions.parent()?.join("Covo.exe");
    if !path.is_file() {
        return None;
    }
    let registered: String = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(if crate::BETA {
            r"Software\Classes\covo"
        } else {
            r"Software\Classes\covo-stable"
        })
        .ok()?
        .get_value("CovoOwner")
        .ok()?;
    (Path::new(&registered) == path).then_some(path)
}
fn copy_link(source: &Path, destination: &Path) -> io::Result<()> {
    use std::fs;
    let bytes = fs::read(source)?;
    if bytes.is_empty() || bytes.len() > 1024 * 1024 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    match fs::File::create_new(destination) {
        Ok(mut file) => {
            use std::io::Write;
            if let Err(err) = file.write_all(&bytes) {
                drop(file);
                let _ = fs::remove_file(destination);
                return Err(err);
            }
            Ok(())
        }
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists
            && fs::symlink_metadata(destination)?.is_file()
            && fs::metadata(destination)?.len() == bytes.len() as u64
            && fs::read(destination)? == bytes => Ok(()),
        Err(e) => Err(e),
    }
}

pub fn desktop_shortcut(desktop: &Path) -> io::Result<()> {
    use windows::Win32::{System::Com::CoTaskMemFree, UI::Shell::{SHGetKnownFolderPath, FOLDERID_Programs, KF_FLAG_DEFAULT}};
    launcher().ok_or(io::ErrorKind::NotFound)?;
    let programs = unsafe {
        let ptr = SHGetKnownFolderPath(&FOLDERID_Programs, KF_FLAG_DEFAULT, None)
            .map_err(|_| io::ErrorKind::NotFound)?;
        let folder = ptr.to_hstring();
        CoTaskMemFree(Some(ptr.0.cast()));
        folder.to_os_string()
    };
    let name = format!("{}.lnk", crate::PRODUCT);
    let menu = if crate::BETA { "Covo Beta" } else { "Covo Stable" };
    copy_link(&Path::new(&programs).join(menu).join(&name), &desktop.join(name))
}

#[test]
fn shortcut_never_overwrites() {
    let dir = std::env::temp_dir().join(format!("covo-link-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let source = dir.join("menu.lnk");
    let target = dir.join("desktop.lnk");
    std::fs::write(&source, b"channel").unwrap();
    copy_link(&source, &target).unwrap();
    copy_link(&source, &target).unwrap();
    std::fs::write(&target, b"private").unwrap();
    assert!(copy_link(&source, &target).is_err());
    assert_eq!(std::fs::read(&target).unwrap(), b"private");
    std::fs::remove_dir_all(dir).unwrap();
}

fn set_startup(mode: &str) -> io::Result<()> {
    let line = command(&launcher().unwrap_or(std::env::current_exe()?), mode)?;
    let run = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey_with_flags(RUN, KEY_SET_VALUE)?
        .0;
    match line {
        Some(value) => run.set_value(VALUE, &value),
        None => match run.delete_value(VALUE) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        },
    }
}

pub fn restore(app: &AppHandle) {
    crate::update::active();
    crate::update::check(app.clone());
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

pub fn install(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(
        app,
        "show",
        format!("{} を開く", crate::PRODUCT),
        true,
        None::<&str>,
    )?;
    let repair = MenuItem::with_id(
        app,
        "repair",
        format!("{} の更新と修復", crate::PRODUCT),
        launcher().is_some(),
        None::<&str>,
    )?;
    let reload = MenuItem::with_id(
        app,
        "refresh",
        "Web 画面を再読み込み（未保存の入力は破棄）",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(
        app,
        "quit",
        format!("{} を終了", crate::PRODUCT),
        true,
        None::<&str>,
    )?;
    let settings = Submenu::new(app, "サインイン時の起動", true)?;
    let current = startup();
    let mut items = Vec::new();
    for (i, (id, label)) in OPTIONS.iter().enumerate() {
        let item = CheckMenuItem::with_id(app, *id, *label, true, current == i, None::<&str>)?;
        settings.append(&item)?;
        items.push(item);
    }
    let menu = Menu::with_items(app, &[&show, &settings, &repair, &reload, &quit])?;
    TrayIconBuilder::with_id("covo")
        .icon(app.default_window_icon().expect("Covo icon").clone())
        .tooltip(crate::PRODUCT)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show" => restore(app),
            "repair" => {
                let _ = crate::update::open();
            }
            "refresh" => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.reload();
                    restore(app);
                }
            }
            "quit" => app.exit(0),
            mode if OPTIONS.iter().any(|(id, _)| *id == mode) => {
                let ok = set_startup(mode).is_ok();
                let selected = startup();
                for (i, item) in items.iter().enumerate() {
                    let _ = item.set_checked(i == selected);
                }
                let _ = settings.set_text(if ok {
                    "サインイン時の起動"
                } else {
                    "サインイン時の起動（保存失敗）"
                });
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                restore(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[test]
fn separate_channels() {
    let expected = if crate::BETA {
        ("Covo Beta", "dev.covo.windows", "covo", "CovoDesktop")
    } else {
        ("Covo", "dev.covo.windows.stable", "covo-stable", "CovoStable")
    };
    assert_eq!((crate::PRODUCT, crate::APP_ID, crate::SCHEME, VALUE), expected);
}
#[test]
fn startup_modes() {
    let exe = Path::new(r"C:\ユーザー 名\Covo.exe");
    assert_eq!(command(exe, "off").unwrap(), None);
    assert_eq!(
        command(exe, "tray").unwrap().unwrap(),
        r#""C:\ユーザー 名\Covo.exe" --tray"#
    );
    assert_eq!(
        command(exe, "open").unwrap().unwrap(),
        r#""C:\ユーザー 名\Covo.exe""#
    );
    assert!(command(exe, "other").is_err());
}

pub fn verify(app: AppHandle) {
    std::thread::spawn(move || {
        let Some(win) = app.get_webview_window("main") else {
            app.exit(3);
            return;
        };
        if win.is_visible().unwrap_or(true) {
            app.exit(4);
            return;
        }
        let started = std::time::Instant::now();
        restore(&app);
        if !win.is_visible().unwrap_or(false) || started.elapsed().as_secs() > 1 {
            app.exit(5);
            return;
        }
        if win.close().is_err() {
            app.exit(6);
            return;
        }
        for _ in 0..100 {
            std::thread::sleep(std::time::Duration::from_millis(20));
            if matches!(win.is_visible(), Ok(false)) && app.tray_by_id("covo").is_some() {
                app.exit(10);
                return;
            }
        }
        app.exit(7)
    });
}
