use serde::{Deserialize, Serialize};
use std::{fs, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Webview};
use webview2_com::{CoTaskMemPWSTR, WebMessageReceivedEventHandler};
use windows_core::PWSTR;

const LIMIT: usize = 60;

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub struct Trainer {
    pub name: String,
    pub level: u32,
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub struct Resume {
    pub account: usize,
    pub name: String,
}

#[derive(Default)]
pub struct ResumeWriter(Mutex<()>);

pub fn load_resume(app: &AppHandle) -> Option<Resume> {
    let data = fs::read(super::data_root(app).ok()?.join("resume.json")).ok()?;
    let resume: Resume = serde_json::from_slice(&data).ok()?;
    (resume.account < super::COUNT && !resume.name.is_empty() && resume.name.len() <= 96).then_some(resume)
}

fn save_resume(app: AppHandle) {
    let _task = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let writer = app.state::<ResumeWriter>();
        let _write = writer.0.lock().map_err(super::message)?;
        let resume = app.state::<Mutex<super::Deck>>().lock().map_err(super::message)?.resume.clone();
        let Some(resume) = resume else { return Ok(()); };
        let root = super::data_root(&app)?;
        fs::create_dir_all(&root).map_err(super::message)?;
        let pending = root.join("resume.tmp");
        let data = serde_json::to_vec(&resume).map_err(super::message)?;
        fs::write(&pending, data).map_err(super::message)?;
        fs::rename(pending, root.join("resume.json")).map_err(super::message)
    });
}

#[derive(Clone, Serialize)]
pub struct Shiny {
    account: usize,
    trainer: Trainer,
    pokemon: String,
    level: Option<u32>,
    hunt: Option<String>,
    captured: bool,
    timestamp: u64,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Report {
    Trainer { name: String, level: u32 },
    Disconnected,
    Seen { pokemon: String, level: Option<u32>, hunt: Option<String> },
    Captured { pokemon: String, level: Option<u32>, hunt: Option<String> },
}

fn notify<T: Serialize + Clone>(app: &AppHandle, name: &str, payload: T) {
    let _ = app.emit_to(EventTarget::webview("dashboard"), name, payload);
}

fn report(app: &AppHandle, account: usize, report: Report) {
    let state = app.state::<std::sync::Mutex<super::Deck>>();
    let Ok(mut deck) = state.lock() else { return; };
    let captured = matches!(report, Report::Captured { .. });
    match report {
        Report::Disconnected => {
            if deck.trainers[account].take().is_some() {
                drop(deck);
                notify(app, "deck-trainer", (account, None::<Trainer>));
            }
        }
        Report::Trainer { name, level } => {
            let name = name.trim();
            if name.is_empty() || name.len() > 96 || level == 0 { return; }
            let trainer = Trainer { name: name.to_owned(), level };
            if deck.trainers[account].as_ref() == Some(&trainer) { return; }
            let first_login = deck.trainers[account].as_ref().map(|prior| &prior.name) != Some(&trainer.name);
            deck.trainers[account] = Some(trainer.clone());
            let resume = Resume { account, name: trainer.name.clone() };
            let changed = first_login && deck.resume.as_ref() != Some(&resume);
            if changed { deck.resume = Some(resume.clone()); }
            drop(deck);
            notify(app, "deck-trainer", (account, trainer));
            if changed {
                save_resume(app.clone());
                notify(app, "deck-resume", resume);
            }
        }
        Report::Seen { pokemon, level, hunt } | Report::Captured { pokemon, level, hunt } => {
            if pokemon.is_empty() || pokemon.len() > 128 { return; }
            let Some(trainer) = deck.trainers[account].clone() else { return; };
            let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
            let item = Shiny {
                account, trainer, pokemon, level, hunt: hunt.filter(|name| !name.is_empty() && name.len() <= 128), captured, timestamp,
            };
            if deck.shinies.len() >= LIMIT { deck.shinies.pop_back(); }
            deck.shinies.push_front(item.clone());
            drop(deck);
            notify(app, "deck-shiny", item);
        }
    }
}

pub fn listen(app: &AppHandle, view: &Webview, account: usize) -> Result<(), String> {
    let app = app.clone();
    super::extensions::on_webview(view, move |native| {
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()); };
            let mut source = PWSTR::null();
            unsafe { args.Source(&mut source)?; }
            let source = CoTaskMemPWSTR::from(source).to_string();
            if !source.starts_with("https://pokeidle.io/app") { return Ok(()); }
            let mut raw = PWSTR::null();
            if unsafe { args.TryGetWebMessageAsString(&mut raw) }.is_err() { return Ok(()); }
            let raw = CoTaskMemPWSTR::from(raw).to_string();
            let Some(raw) = raw.strip_prefix("idledeck:") else { return Ok(()); };
            if raw.len() <= 1024 {
                if let Ok(update) = serde_json::from_str(raw) { report(&app, account, update); }
            }
            Ok(())
        }));
        unsafe {
            let web = native.controller().CoreWebView2().map_err(super::message)?;
            let mut token = 0;
            web.add_WebMessageReceived(&handler, &mut token).map_err(super::message)?;
        }
        Ok(())
    })
}
