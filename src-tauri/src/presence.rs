use std::mem::size_of;
use std::{sync::{mpsc, Mutex}, time::Duration};
use tauri::{State, Webview};
use windows_sys::Win32::{
    System::SystemInformation::GetTickCount,
    UI::Input::KeyboardAndMouse::{
        GetLastInputInfo, SendInput, INPUT, INPUT_0, INPUT_MOUSE, LASTINPUTINFO,
        MOUSEEVENTF_MOVE, MOUSEINPUT,
    },
};

#[derive(Default)]
pub struct Presence(Mutex<Option<mpsc::Sender<()>>>);

fn signal_if_idle() {
    let mut last = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    unsafe {
        if GetLastInputInfo(&mut last) == 0 || GetTickCount().wrapping_sub(last.dwTime) < 90_000 {
            return;
        }
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 { mi: MOUSEINPUT {
                dx: 0, dy: 0, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE, time: 0, dwExtraInfo: 0,
            }},
        };
        SendInput(1, &input, size_of::<INPUT>() as i32);
    }
}

#[tauri::command]
pub fn discord_activity(webview: Webview, state: State<Presence>, enabled: Option<bool>) -> Result<bool, String> {
    super::require_dashboard(&webview)?;
    let mut worker = state.0.lock().map_err(super::message)?;
    match enabled {
        Some(true) if worker.is_none() => {
            let (send, receive) = mpsc::channel();
            std::thread::Builder::new().name("discord-activity".into()).spawn(move || {
                while let Err(mpsc::RecvTimeoutError::Timeout) = receive.recv_timeout(Duration::from_secs(30)) {
                    signal_if_idle();
                }
            }).map_err(super::message)?;
            *worker = Some(send);
        }
        Some(false) => { worker.take(); }
        _ => {}
    }
    Ok(worker.is_some())
}
