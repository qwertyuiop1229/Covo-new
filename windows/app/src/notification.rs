use tauri::Manager;
use windows::UI::Notifications::ToastNotification;
#[derive(Default)]
pub struct ActiveToasts(std::sync::Mutex<std::collections::VecDeque<(String, ToastNotification)>>);

use windows::{
    core::PWSTR,
    Win32::System::RemoteDesktop::{
        WTSActive, WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
        WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK,
    },
};

// Read the session once per eligible arrival. Unknown sessions get the private preview.
fn unlocked() -> bool {
    let mut bytes = 0;
    let mut data = PWSTR::null();
    // The query allocates a WTSINFOEXW for this session. Copy only after checking
    // its size and free the WTS allocation before inspecting the tagged union.
    unsafe {
        if WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut data,
            &mut bytes,
        )
        .is_err()
            || data.is_null()
        {
            return false;
        }
        let info = (bytes as usize >= std::mem::size_of::<WTSINFOEXW>())
            .then(|| data.0.cast::<WTSINFOEXW>().read_unaligned());
        WTSFreeMemory(data.0.cast());
        let Some(info) = info else { return false };
        if info.Level != 1 {
            return false;
        }
        let state = info.Data.WTSInfoExLevel1;
        state.SessionState == WTSActive && state.SessionFlags == WTS_SESSIONSTATE_UNLOCK as i32
    }
}

#[derive(Clone, Copy, PartialEq, Debug, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Preview {
    Detail,
    Sender,
    Hidden,
}

pub struct Arrival<'a> {
    pub sender: &'a str,
    pub room: &'a str,
    pub text: &'a str,
    pub current: bool,
    pub eligible: bool,
}
#[derive(Debug, PartialEq)]
pub enum Decision {
    Excluded,
    Reading,
    InApp,
    Toast(String),
}

fn escape(text: &str, limit: usize) -> String {
    text.chars().filter(|c|!c.is_control() && !matches!(c,'\u{fffe}'|'\u{ffff}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        .take(limit).collect::<String>().replace('&',"&amp;").replace('<',"&lt;").replace('>',"&gt;")
}
pub fn decide(event: &Arrival, preview: Preview, focused: bool, other: bool) -> Decision {
    decide_with(event, preview, focused, other, unlocked)
}
fn decide_with(
    event: &Arrival,
    preview: Preview,
    focused: bool,
    other: bool,
    check: impl FnOnce() -> bool,
) -> Decision {
    if !event.eligible {
        return Decision::Excluded;
    }
    let private = preview == Preview::Hidden && !focused || !check();
    if focused && !private {
        if event.current {
            return Decision::Reading;
        }
        if !other {
            return Decision::InApp;
        }
    }
    let mut title = "Covo".to_string();
    let mut body = "新しいメッセージがあります".to_string();
    if !private && preview != Preview::Hidden {
        let sender = escape(event.sender, 64);
        let room = escape(event.room, 80);
        if !sender.is_empty() {
            title = sender
        }
        if !room.is_empty() && room != title {
            title.push_str(" · ");
            title.push_str(&room)
        }
        if preview == Preview::Detail {
            let text = escape(event.text, 240);
            if !text.trim().is_empty() {
                body = text
            }
        }
    }
    Decision::Toast(format!(
        r#"<toast><visual><binding template="ToastGeneric"><text>{title}</text><text>{body}</text></binding></visual></toast>"#
    ))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Notice {
    tag: String,
    preview: Preview,
    current: bool,
    notify_other: bool,
    sender: String,
    room: String,
    text: String,
}

pub fn valid_tag(tag: &str) -> bool {
    tag.len() == 16
        && tag
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

fn tags(app: &str) -> windows::core::Result<Vec<String>> {
    let items = windows::UI::Notifications::ToastNotificationManager::History()?
        .GetHistoryWithId(&app.into())?;
    let mut tags = Vec::new();
    for i in 0..items.Size()? {
        let item = items.GetAt(i)?;
        if item.Group()?.to_string() != "messages" {
            continue;
        }
        let tag = item.Tag()?.to_string();
        if valid_tag(&tag) {
            tags.push(tag)
        }
    }
    Ok(tags)
}

fn remove_tag(app: &str, tag: &str) -> windows::core::Result<()> {
    windows::UI::Notifications::ToastNotificationManager::History()?.RemoveGroupedTagWithId(
        &tag.into(),
        &"messages".into(),
        &app.into(),
    )
}

#[tauri::command]
pub fn desktop_history(
    window: tauri::WebviewWindow,
    remove: Vec<String>,
) -> Result<Vec<String>, &'static str> {
    if window.label() != "main"
        || !crate::trusted(&window.url().map_err(|_| "origin")?)
        || crate::smoke()
    {
        return Err("origin");
    }
    if remove.len() > 512 || remove.iter().any(|tag| !valid_tag(tag)) {
        return Err("format");
    }
    let state = window.state::<ActiveToasts>();
    if !remove.is_empty() {
        let notifier =
            windows::UI::Notifications::ToastNotificationManager::CreateToastNotifierWithId(
                &APP_ID.into(),
            )
            .map_err(|_| "notifier")?;
        let mut active = state.0.lock().unwrap_or_else(|e| e.into_inner());
        for tag in &remove {
            if let Some((_, toast)) = active.iter().find(|(key, _)| key == tag) {
                let _ = notifier.Hide(toast);
            }
            remove_tag(APP_ID, tag).map_err(|_| "remove")?;
            active.retain(|(key, _)| key != tag);
        }
    }
    let present = tags(APP_ID).map_err(|_| "history")?;
    Ok(present)
}

#[tauri::command]
pub fn desktop_notice(
    window: tauri::WebviewWindow,
    event: Notice,
) -> Result<&'static str, &'static str> {
    if window.label() != "main"
        || !crate::trusted(&window.url().map_err(|_| "origin")?)
        || crate::smoke()
    {
        return Err("origin");
    }
    if !valid_tag(&event.tag)
        || event.sender.len() > 1024
        || event.room.len() > 1024
        || event.text.len() > 4096
    {
        return Err("format");
    }
    let foreground = window.is_visible().unwrap_or(false)
        && window.is_focused().unwrap_or(false)
        && !window.is_minimized().unwrap_or(true);
    let arrival = Arrival {
        sender: &event.sender,
        room: &event.room,
        text: &event.text,
        current: event.current,
        eligible: true,
    };
    match decide(&arrival, event.preview, foreground, event.notify_other) {
        Decision::Excluded => Ok("excluded"),
        Decision::Reading => Ok("reading"),
        Decision::InApp => Ok("in-app"),
        Decision::Toast(xml) => {
            submit(APP_ID, &event.tag, &xml, false, Some(&window)).map_err(|_| "os-error")
        }
    }
}

fn protocol_xml(xml: &str, tag: &str) -> String {
    if !valid_tag(tag) {
        return xml.to_owned();
    }
    xml.replacen(
        "<toast",
        &format!(
            r#"<toast activationType="protocol" launch="{}://notice/{tag}""#,
            crate::SCHEME
        ),
        1,
    )
}
#[test]
fn protocol_uses_only_opaque_tags() {
    let source = "<toast></toast>";
    assert!(protocol_xml(source, "1234567890abcdef")
        .contains(&format!("{}://notice/1234567890abcdef", crate::SCHEME)));
    assert_eq!(protocol_xml(source, "bad"), source);
    let long = protocol_xml(r#"<toast duration="long"></toast>"#, "CovoTest12345678");
    assert_eq!(
        long,
        format!(
            r#"<toast activationType="protocol" launch="{}://notice/CovoTest12345678" duration="long"></toast>"#,
            crate::SCHEME
        )
    );
}
use crate::APP_ID;
fn submit(
    app: &str,
    tag: &str,
    xml: &str,
    silent: bool,
    main: Option<&tauri::WebviewWindow>,
) -> windows::core::Result<&'static str> {
    use windows::{
        Data::Xml::Dom::XmlDocument,
        UI::Notifications::{NotificationSetting, ToastNotification, ToastNotificationManager},
    };
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&app.into())?;
    match notifier.Setting() {
        Ok(setting) if setting != NotificationSetting::Enabled => return Ok("disabled"),
        // Windows can lack a settings record until the first successful Show.
        Err(error) if error.code().0 as u32 != 0x80070490 => return Err(error),
        _ => {}
    }
    let protocol = main.is_some() && crate::resident::launcher().is_some();
    let xml = if protocol {
        protocol_xml(xml, tag)
    } else {
        xml.to_string()
    };
    let doc = XmlDocument::new()?;
    doc.LoadXml(&xml.as_str().into())?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    toast.SetTag(&tag.into())?;
    toast.SetGroup(&"messages".into())?;
    if silent {
        toast.SetSuppressPopup(true)?;
    }
    if let Some(win) = main.filter(|_| !protocol) {
        use windows::{core::IInspectable, Foundation::TypedEventHandler};
        let target = win.clone();
        let key = tag.to_owned();
        toast.Activated(&TypedEventHandler::<ToastNotification,IInspectable>::new(move |_,_|{
            if valid_tag(&key) {
                let key=serde_json::to_string(&key).unwrap();
                let _=target.eval(format!(r#"if(location.origin==='https://covo-talk.web.app')window.dispatchEvent(new CustomEvent('covo-native-activation',{{detail:{key}}}))"#));
            }
            Ok(())
        }))?;
    }
    notifier.Show(&toast)?;
    if let Some(win) = main {
        let state = win.state::<ActiveToasts>();
        let mut active = state.0.lock().unwrap_or_else(|e| e.into_inner());
        active.retain(|(id, _)| id != tag);
        active.push_back((tag.to_owned(), toast));
        while active.len() > 512 {
            active.pop_front();
        }
    }
    // Show succeeds even when focus assist suppresses the banner.
    Ok("submitted")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "interactive Windows banner check, use banner.ps1"]
    fn banner_activation() -> windows::core::Result<()> {
        use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? }
        let pid = std::env::var("COVO_TEST_PID")
            .expect("use banner.ps1")
            .parse::<u32>()
            .unwrap();
        let app = format!("dev.covo.test.banner.{pid}");
        let tag = "CovoTest12345678";
        let xml = protocol_xml(
            r#"<toast duration="long"><visual><binding template="ToastGeneric"><text>Covo 通知テスト</text><text>起動確認用のテスト通知です。</text></binding></visual><audio silent="true"/></toast>"#,
            tag,
        );
        assert!(xml.contains(&format!(
            r#"launch="{}://notice/CovoTest12345678""#,
            crate::SCHEME
        )));
        let silent = std::env::var_os("COVO_TEST_URI_ONLY").is_some();
        assert_eq!(submit(&app, tag, &xml, silent, None)?, "submitted");
        let mut seen = false;
        for _ in 0..240 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if tags(&app)?.iter().any(|value| value == tag) {
                seen = true;
                if silent {
                    break;
                }
            } else if seen {
                break;
            }
        }
        remove_tag(&app, tag)?;
        assert!(seen, "test banner was absent from history");
        Ok(())
    }
    #[test]
    #[ignore = "uses an isolated Windows notification registration"]
    fn notification_center() -> windows::core::Result<()> {
        use windows::{
            Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED},
            UI::Notifications::ToastNotificationManager as Toast,
        };
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? }
        let test_id = std::env::var("COVO_TEST_PID")
            .expect("run notice-history.ps1")
            .parse::<u32>()
            .unwrap();
        let app_id = format!("dev.covo.test.notices.{test_id}");
        let app = app_id.as_str();
        let history = Toast::History()?;
        let peer = format!("{app}.peer");
        // Simulate the same account receiving identical tags in two release channels.
        struct Cleanup<'a>(&'a str, &'a str);
        impl Drop for Cleanup<'_> {
            fn drop(&mut self) {
                if let Ok(history) = Toast::History() {
                    for id in [self.0, self.1] {
                        let _ = history.ClearWithId(&id.into());
                    }
                }
            }
        }
        let _cleanup = Cleanup(app, &peer);
        let msg = Arrival {
            sender: "Alice",
            room: "Club",
            text: "Test <private> & message",
            current: false,
            eligible: true,
        };
        for (i, (preview, open)) in [
            (Preview::Detail, true),
            (Preview::Sender, true),
            (Preview::Hidden, true),
            (Preview::Detail, false),
        ]
        .into_iter()
        .enumerate()
        {
            let tag = format!("CovoTest{:08}", i);
            let Decision::Toast(xml) = decide_with(&msg, preview, false, false, || open) else {
                panic!()
            };
            let quiet =
                protocol_xml(&xml, &tag).replace("</toast>", r#"<audio silent="true"/></toast>"#);
            assert_eq!(submit(app, &tag, &quiet, true, None)?, "submitted");
            assert_eq!(submit(&peer, &tag, &quiet, true, None)?, "submitted");
            let mut content = None;
            for _ in 0..50 {
                std::thread::sleep(std::time::Duration::from_millis(60));
                let items = history.GetHistoryWithId(&app.into())?;
                for j in 0..items.Size()? {
                    let item = items.GetAt(j)?;
                    if item.Tag()?.to_string() == tag {
                        content = Some(item.Content()?.GetXml()?.to_string());
                        break;
                    }
                }
                if content.is_some() {
                    break;
                }
            }

            assert!(tags(app)?.contains(&tag));
            let value = content.expect("notification missing in Windows history");
            assert!(value.contains(&format!("{}://notice/{tag}", crate::SCHEME)));
            assert_eq!(value.contains("Alice"), i <= 1);
            assert_eq!(value.contains("Club"), i <= 1);
            assert_eq!(value.contains("private"), i == 0);
        }
        let expected = (0..4)
            .map(|i| format!("CovoTest{i:08}"))
            .collect::<Vec<_>>();
        fn expect_tags(id: &str, expected: &[String]) -> windows::core::Result<()> {
            for attempt in 0..50 {
                let mut found = tags(id)?;
                found.sort();
                if found == expected {
                    return Ok(());
                }
                if attempt == 49 {
                    assert_eq!(found, expected, "Unexpected history for {id}");
                }
                std::thread::sleep(std::time::Duration::from_millis(30));
            }
            Ok(())
        }
        expect_tags(&peer, &expected)?;
        for i in [1, 3, 0, 2] {
            let tag = format!("CovoTest{:08}", i);
            let mut before = tags(app)?;
            assert!(before.contains(&tag));
            before.retain(|t| t != &tag);
            before.sort();
            let started = std::time::Instant::now();
            remove_tag(app, &tag)?;
            expect_tags(app, &before)?;
            expect_tags(&peer, &expected)?;
            println!(
                "History item {i} removed in {:?}, {} remaining",
                started.elapsed(),
                before.len()
            );
        }
        // Clear a populated history as on exit, not just an already empty list.
        let xml = r#"<toast><visual><binding template="ToastGeneric"><text>Test</text></binding></visual><audio silent="true"/></toast>"#;
        assert_eq!(submit(app, &expected[0], xml, true, None)?, "submitted");
        expect_tags(app, &expected[..1])?;
        history.ClearWithId(&app.into())?;
        expect_tags(app, &[])?;
        expect_tags(&peer, &expected)?;
        history.ClearWithId(&peer.as_str().into())?;
        expect_tags(&peer, &[])?;
        println!("Peer retained all four tags until its own clear");
        Ok(())
    }

    #[test]
    #[ignore = "run via windows/checks/ledger-history.mjs"]
    fn ledger_bridge() -> windows::core::Result<()> {
        use std::io::{BufRead, Write};
        use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? }
        let pid = std::env::var("COVO_TEST_PID")
            .unwrap()
            .parse::<u32>()
            .unwrap();
        let app = format!("dev.covo.test.notices.{pid}");
        let xml = r#"<toast><visual><binding template="ToastGeneric"><text>Covo test</text></binding></visual><audio silent="true"/></toast>"#;
        for line in std::io::stdin().lock().lines() {
            let line = line.unwrap();
            let mut fields = line.split_whitespace();
            let action = fields.next().unwrap();
            for tag in fields {
                assert!(valid_tag(tag));
                match action {
                    "add" => assert_eq!(submit(&app, tag, xml, true, None)?, "submitted"),
                    "remove" => remove_tag(&app, tag)?,
                    _ => panic!("unknown action"),
                }
            }
            println!(
                "COVO_HISTORY={}",
                serde_json::to_string(&tags(&app)?).unwrap()
            );
            std::io::stdout().flush().unwrap();
        }
        for tag in tags(&app)? {
            remove_tag(&app, &tag)?;
        }
        Ok(())
    }

    #[test]
    fn policy_matrix() {
        for preview in [Preview::Detail, Preview::Sender, Preview::Hidden] {
            for i in 0..32 {
                let (eligible, current, focused, other, open) =
                    (i & 1 != 0, i & 2 != 0, i & 4 != 0, i & 8 != 0, i & 16 != 0);
                let message = Arrival {
                    sender: "Alice",
                    room: "Club",
                    text: "<private>&\0",
                    eligible,
                    current,
                };
                let result = decide_with(&message, preview, focused, other, || {
                    assert!(eligible);
                    open
                });
                if !eligible {
                    assert_eq!(result, Decision::Excluded)
                } else if open && focused && current {
                    assert_eq!(result, Decision::Reading)
                } else if open && focused && !other {
                    assert_eq!(result, Decision::InApp)
                } else {
                    let Decision::Toast(xml) = result else {
                        panic!("{result:?}")
                    };
                    assert_eq!(xml.contains("Alice"), open && preview != Preview::Hidden);
                    assert_eq!(xml.contains("Club"), open && preview != Preview::Hidden);
                    assert_eq!(xml.contains("private"), open && preview == Preview::Detail);
                    assert!(!xml.contains("<private>") && !xml.contains('\0'));
                }
            }
        }
    }
    #[test]
    fn message_tags() {
        assert!(valid_tag("aR3_b884-1234567"));
        for invalid in ["short", "aR3_b884/1234567", "aR3_b884-12345678"] {
            assert!(!valid_tag(invalid))
        }
    }
    #[test]
    fn local_session() {
        let msg = Arrival {
            sender: "",
            room: "",
            text: "",
            eligible: true,
            current: false,
        };
        assert!(matches!(
            decide(&msg, Preview::Detail, false, false),
            Decision::Toast(_)
        ));
    }
}
