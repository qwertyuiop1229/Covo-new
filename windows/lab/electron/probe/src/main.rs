const APP_ID: &str = "dev.covo.lab.electron";
#[path = "../../../native/notice.rs"]
mod notice;
fn main() -> windows::core::Result<()> {
    let mode = std::env::args().nth(1).unwrap_or_default();
    match mode.as_str() {
        "check" | "restart" => println!("{}", notice::probe(&mode)?),
        _ => std::process::exit(2),
    }
    Ok(())
}
