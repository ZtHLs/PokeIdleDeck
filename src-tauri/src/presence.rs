use std::mem::size_of;
use std::{sync::{mpsc, Mutex}, time::Duration};
use tauri::{Emitter, EventTarget, State, Webview};
use windows_sys::Win32::{
    System::SystemInformation::GetTickCount,
    UI::Input::KeyboardAndMouse::{
        GetLastInputInfo, SendInput, INPUT, INPUT_0, INPUT_MOUSE, LASTINPUTINFO,
        MOUSEEVENTF_MOVE, MOUSEEVENTF_MOVE_NOCOALESCE, MOUSEINPUT,
    },
};

#[derive(Default)]
pub struct Presence(Mutex<Option<mpsc::Sender<()>>>);

fn last_input() -> Option<u32> {
    let mut last = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    (unsafe { GetLastInputInfo(&mut last) } != 0).then_some(last.dwTime)
}

fn signal_if_idle() -> Result<(), &'static str> {
    let last = last_input().ok_or("O Windows não informou o tempo de inatividade.")?;
    if unsafe { GetTickCount() }.wrapping_sub(last) < 90_000 { return Ok(()); }

    let inputs = [1, -1].map(|dx| INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT {
            dx, dy: 0, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_MOVE_NOCOALESCE,
            time: 0, dwExtraInfo: 0,
        }},
    });
    if unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32) } != inputs.len() as u32 {
        return Err("O Windows bloqueou o movimento do Anti-AFK.");
    }
    std::thread::sleep(Duration::from_millis(100));
    match last_input() {
        Some(current) if current != last => Ok(()),
        _ => Err("O Windows não registrou atividade do Anti-AFK."),
    }
}

#[tauri::command]
pub fn discord_activity(webview: Webview, state: State<Presence>, enabled: Option<bool>) -> Result<bool, String> {
    super::require_dashboard(&webview)?;
    let mut worker = state.0.lock().map_err(super::message)?;
    match enabled {
        Some(true) if worker.is_none() => {
            let (send, receive) = mpsc::channel();
            let dashboard = webview.clone();
            std::thread::Builder::new().name("discord-activity".into()).spawn(move || {
                let mut previous_error = None;
                loop {
                    let error = signal_if_idle().err();
                    if error != previous_error {
                        if let Some(error) = error {
                            let _ = dashboard.emit_to(EventTarget::webview("dashboard"), "deck-presence-error", error);
                        }
                        previous_error = error;
                    }
                    if receive.recv_timeout(Duration::from_secs(15)) != Err(mpsc::RecvTimeoutError::Timeout) { break; }
                }
            }).map_err(super::message)?;
            *worker = Some(send);
        }
        Some(false) => { worker.take(); }
        _ => {}
    }
    Ok(worker.is_some())
}
