use std::{thread::sleep, time::Duration};
use windows::{
    core::{IInspectable, Result, HSTRING},
    Data::Xml::Dom::XmlDocument,
    Foundation::TypedEventHandler,
    UI::Notifications::{ToastNotification, ToastNotificationManager as Toast},
};

const ID: &str = "dev.covo.lab.tauri";
const GROUP: &str = "qa54";
pub fn show(
    tag: &'static str,
    silent: bool,
    activate: impl Fn() + Send + 'static,
) -> Result<ToastNotification> {
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(format!(
        r#"<toast launch="{}"><visual><binding template="ToastGeneric"><text>Covo Tauri Lab</text><text>通知の同期テスト {}</text></binding></visual><audio silent="true"/></toast>"#,
        tag,tag
    )))?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    toast.SetGroup(&GROUP.into())?;
    toast.SetTag(&tag.into())?;
    toast.SetSuppressPopup(silent)?;
    toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
        move |_, _| {
            activate();
            Ok(())
        },
    ))?;
    Toast::CreateToastNotifierWithId(&ID.into())?.Show(&toast)?;
    Ok(toast)
}
pub fn history() -> Result<Vec<String>> {
    let items = Toast::History()?.GetHistoryWithId(&ID.into())?;
    let mut tags = Vec::new();
    for i in 0..items.Size()? {
        let item = items.GetAt(i)?;
        if item.Group()?.to_string() == GROUP {
            tags.push(item.Tag()?.to_string());
        }
    }
    tags.sort();
    Ok(tags)
}
pub fn remove(tag: &str) -> Result<()> {
    Toast::History()?.RemoveGroupedTagWithId(&tag.into(), &GROUP.into(), &ID.into())
}
pub fn clear() -> Result<()> {
    Toast::History()?.RemoveGroupWithId(&GROUP.into(), &ID.into())
}
pub fn wait(tags: &[&str]) -> Result<Vec<String>> {
    for _ in 0..50 {
        let current = history()?;
        if current == tags {
            return Ok(current);
        }
        sleep(Duration::from_millis(100));
    }
    history()
}
