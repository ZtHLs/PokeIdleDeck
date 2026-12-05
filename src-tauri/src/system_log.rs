use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, fs, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};
use tauri::{AppHandle, Manager};

const LIMIT: usize = 200;

#[derive(Default)]
pub struct Writer(Mutex<()>);

#[derive(Clone, Default, Serialize)]
pub struct Connection {
    pub opened_at: Option<u64>,
    pub connected_at: Option<u64>,
    pub offline_since: Option<u64>,
    pub offline_ms: u64,
    trainer: Option<String>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind { Connected, Disconnected, Reloading, Reconnected, Closed, AppClosed, AssistantStarted, AssistantPaused }

#[derive(Clone, Deserialize, Serialize)]
pub struct Entry {
    account: usize,
    trainer: Option<String>,
    kind: Kind,
    timestamp: u64,
    duration_ms: Option<u64>,
}

impl Entry {
    pub(super) fn notification(&self) -> Option<super::activity_toast::Toast> {
        let (title, detail, positive) = match self.kind {
            Kind::Disconnected => ("Desconexão", "A conexão com o PokéIdle caiu.".to_owned(), false),
            Kind::Reconnected => {
                let seconds = self.duration_ms.unwrap_or_default() / 1000;
                let detail = if seconds == 0 { "Menos de 1 s sem conexão".to_owned() }
                    else if seconds >= 60 { format!("{} min {} s sem conexão", seconds / 60, seconds % 60) }
                    else { format!("{seconds} s sem conexão") };
                ("Reconexão", detail, true)
            }
            _ => return None,
        };
        Some(super::activity_toast::Toast {
            category: Some(super::activity_toast::Category::System),
            account: self.account,
            title,
            detail,
            identity: self.trainer.clone().unwrap_or_else(|| format!("Conta {}", self.account + 1)),
            map: None,
            hunt: None,
            positive,
            visual: None,
        })
    }
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

impl Connection {
    pub fn connected(&mut self, trainer: String) -> Option<(Kind, Option<u64>)> {
        self.opened_at?;
        self.trainer = Some(trainer);
        if self.connected_at.is_some() { return None; }
        let timestamp = now();
        self.connected_at = Some(timestamp);
        let Some(start) = self.offline_since.take() else { return Some((Kind::Connected, None)); };
        let elapsed = timestamp.saturating_sub(start);
        self.offline_ms = self.offline_ms.saturating_add(elapsed);
        Some((Kind::Reconnected, Some(elapsed)))
    }

    pub fn disconnected(&mut self, kind: Kind) -> Option<(Kind, Option<u64>)> {
        self.connected_at.take()?;
        self.offline_since = Some(now());
        Some((kind, None))
    }

    pub fn closed(&self, kind: Kind) -> Option<(Kind, Option<u64>)> {
        self.opened_at?;
        Some((kind, self.offline_since.map(|start| now().saturating_sub(start))))
    }
}

pub fn load(app: &AppHandle) -> VecDeque<Entry> {
    let Ok(root) = super::data_root(app) else { return VecDeque::new(); };
    let path = root.join("system-log.json");
    if !fs::metadata(&path).is_ok_and(|info| info.len() <= 512 * 1024) { return VecDeque::new(); }
    let mut entries: VecDeque<Entry> = fs::read(path).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    entries.retain(|entry| entry.account < super::COUNT);
    entries.truncate(LIMIT);
    entries
}

pub fn record(deck: &mut super::Deck, account: usize, transition: (Kind, Option<u64>)) -> Entry {
    let (kind, duration_ms) = transition;
    let entry = Entry { account, trainer: deck.connections[account].trainer.clone(), kind, timestamp: now(), duration_ms };
    deck.system_log.push_front(entry.clone());
    deck.system_log.truncate(LIMIT);
    entry
}

pub fn save_later(app: &AppHandle) {
    let app = app.clone();
    let _task = tauri::async_runtime::spawn_blocking(move || flush(&app));
}

pub fn flush(app: &AppHandle) {
    if let Err(error) = save(app) { eprintln!("PokeIdleDECK: {error}"); }
}

fn save(app: &AppHandle) -> Result<(), String> {
    let writer = app.state::<Writer>();
    let _write = writer.0.lock().map_err(super::message)?;
    let entries = app.state::<Mutex<super::Deck>>().lock().map_err(super::message)?.system_log.clone();
    if entries.is_empty() { return Ok(()); }
    write(app, &entries)
}

pub(super) fn clear(app: &AppHandle) -> Result<super::Snapshot, String> {
    let writer = app.state::<Writer>();
    let _write = writer.0.lock().map_err(super::message)?;
    let state = app.state::<Mutex<super::Deck>>();
    let mut deck = state.lock().map_err(super::message)?;
    let empty = VecDeque::new();
    write(app, &empty)?;
    deck.system_log = empty;
    deck.system_log_generation += 1;
    Ok(super::snapshot(app, &deck))
}

fn write(app: &AppHandle, entries: &VecDeque<Entry>) -> Result<(), String> {
    let root = super::data_root(app)?;
    fs::create_dir_all(&root).map_err(super::message)?;
    let pending = root.join("system-log.tmp");
    fs::write(&pending, serde_json::to_vec(entries).map_err(super::message)?).map_err(super::message)?;
    fs::rename(pending, root.join("system-log.json")).map_err(super::message)
}
