use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, fs, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Webview};
use webview2_com::{CoTaskMemPWSTR, WebMessageReceivedEventHandler};
use windows_core::PWSTR;

pub(super) const LIMIT: usize = 120;
const MARKET_LIMIT: usize = 120;

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub struct Trainer {
    pub name: String,
    pub level: u32,
    pub start_level: u32,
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

#[derive(Clone, Default, Eq, PartialEq, Serialize)]
pub struct Session {
    pub hunt: Option<String>,
    pub map: Option<String>,
    pub target: Option<WildTarget>,
    pub balances: Option<Balances>,
    pub global_event: Option<GlobalEvent>,
    pub global_event_checked_at: Option<u64>,
    pub seasonal_day: Option<SeasonalDay>,
    pub active_pokemon: Option<ActivePokemon>,
    pub hunting: bool,
    pub ultra: bool,
    pub economy: bool,
    pub optimized: bool,
    pub catch_running: bool,
    pub rotom_running: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "serialize_assistant")]
    pub assistant: Option<std::sync::Arc<serde_json::Value>>,
}

fn serialize_assistant<S: serde::Serializer>(assistant: &Option<std::sync::Arc<serde_json::Value>>, serializer: S) -> Result<S::Ok, S::Error> {
    assistant.as_deref().serialize(serializer)
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub struct GlobalEvent {
    ends_at: u64,
    trainer_xp: i32,
    pokemon_xp: i32,
    farm: i32,
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub struct SeasonalDay {
    r#type: String,
    ends_at: u64,
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub struct ActivePokemon {
    name: String,
    level: Option<u32>,
    score_millis: Option<u16>,
    shiny: bool,
    portrait: Option<String>,
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub struct Balances {
    coins: Option<u64>,
    gems: u64,
    diamonds: u64,
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub struct WildTarget {
    pub pokemon: String,
    pub level: Option<u32>,
}

impl Session {
    pub fn low_memory(&self) -> bool { self.ultra || self.economy }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum EventKind { ShinySeen, ShinyCaptured, ShinyMissed, Capture, OutlandDrop }

impl EventKind {
    fn excluded_from_journal(self, map: Option<&str>) -> bool {
        matches!(self, Self::ShinySeen)
            && map.is_some_and(|name| name.trim().eq_ignore_ascii_case("Cerulean"))
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Entry {
    account: usize,
    trainer: Trainer,
    event: EventKind,
    pokemon: Option<String>,
    level: Option<u32>,
    hunt: Option<String>,
    map: Option<String>,
    score: Option<f64>,
    item: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    visual: Option<String>,
    quantity: Option<u32>,
    timestamp: u64,
}

impl Entry {
    fn notification(&self) -> super::activity_toast::Toast {
        let title = match self.event {
            EventKind::ShinySeen => "Shiny avistado",
            EventKind::ShinyCaptured => "Shiny capturado",
            EventKind::ShinyMissed => "Shiny não capturado",
            EventKind::Capture => "Captura",
            EventKind::OutlandDrop => "Drop raro da Outland",
        };
        let mut details = Vec::new();
        if let Some(item) = &self.item {
            details.push(match self.quantity.filter(|quantity| *quantity > 1) {
                Some(quantity) => format!("{item} ×{quantity}"),
                None => item.clone(),
            });
        }
        if let Some(pokemon) = &self.pokemon {
            details.push(pokemon.clone());
        }
        if let Some(level) = self.level {
            details.push(format!("NV {level}"));
        }
        if let Some(score) = self.score {
            details.push(format!("Nota {score:.3}").replace('.', ","));
        }
        super::activity_toast::Toast {
            category: match self.event {
                EventKind::ShinySeen | EventKind::ShinyCaptured | EventKind::ShinyMissed => Some(super::activity_toast::Category::Shiny),
                EventKind::Capture => Some(super::activity_toast::Category::Capture),
                EventKind::OutlandDrop => None,
            },
            account: self.account,
            title,
            detail: details.join(" · "),
            identity: format!("{} · NV {}", self.trainer.name, self.trainer.level),
            map: self.map.as_ref().map(|map| format!("Mapa · {map}")),
            hunt: self.hunt.as_ref().map(|hunt| format!("Hunt · {hunt}")),
            positive: matches!(self.event, EventKind::ShinyCaptured | EventKind::Capture),
            visual: self.visual.clone(),
        }
    }
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Currency { Coins, Gems }

#[derive(Clone, Deserialize, PartialEq, Serialize)]
struct Transaction {
    id: Option<String>,
    item: String,
    level: Option<u32>,
    score: Option<f64>,
    look: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    pokemon_id: Option<u32>,
    species_id: Option<u32>,
    item_id: Option<u32>,
    instance_id: Option<u32>,
    quantity: Option<u32>,
    unit_price: Option<u64>,
    shiny: bool,
    price: u64,
    currency: Currency,
    timestamp: u64,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct MarketEntry {
    trainer: String,
    #[serde(flatten)]
    transaction: Transaction,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketHistory { Sales, Purchases }

impl MarketHistory {
    fn filename(self) -> &'static str {
        match self {
            Self::Sales => "market-sales.json",
            Self::Purchases => "market-purchases.json",
        }
    }

    pub fn refresh_script(self) -> &'static str {
        match self {
            Self::Sales => "window.dispatchEvent(new CustomEvent('idledeck-refresh-market', {detail: 'sales'}))",
            Self::Purchases => "window.dispatchEvent(new CustomEvent('idledeck-refresh-market', {detail: 'purchases'}))",
        }
    }
}

pub fn load_market_history(app: &AppHandle, history: MarketHistory) -> [Vec<MarketEntry>; super::COUNT] {
    let path = match super::data_root(app) {
        Ok(root) => root.join(history.filename()),
        Err(_) => return Default::default(),
    };
    if !fs::metadata(&path).is_ok_and(|info| info.len() <= 1024 * 1024) { return Default::default(); }
    let mut entries: [Vec<MarketEntry>; super::COUNT] = fs::read(path).ok()
        .and_then(|data| serde_json::from_slice(&data).ok()).unwrap_or_default();
    for account in &mut entries { account.truncate(MARKET_LIMIT); }
    entries
}

pub fn save_market_history(app: &AppHandle, history: MarketHistory) {
    let result = (|| -> Result<(), String> {
        let state = app.state::<Mutex<super::Deck>>();
        let deck = state.lock().map_err(super::message)?;
        let entries = match history {
            MarketHistory::Sales => &deck.sales,
            MarketHistory::Purchases => &deck.purchases,
        };
        if entries.iter().all(Vec::is_empty) { return Ok(()); }
        let root = super::data_root(app)?;
        fs::create_dir_all(&root).map_err(super::message)?;
        let path = root.join(history.filename());
        let pending = path.with_extension("tmp");
        fs::write(&pending, serde_json::to_vec(entries).map_err(super::message)?).map_err(super::message)?;
        fs::rename(pending, path).map_err(super::message)
    })();
    if let Err(error) = result { eprintln!("PokeIdleDECK: {error}"); }
}

pub fn load_journal(app: &AppHandle) -> VecDeque<Entry> {
    let Ok(root) = super::data_root(app) else { return VecDeque::new(); };
    let path = root.join("journal.json");
    if !fs::metadata(&path).is_ok_and(|info| info.len() <= 4 * 1024 * 1024) {
        return VecDeque::new();
    }
    let mut journal: VecDeque<Entry> = fs::read(path).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    journal.retain(|entry| entry.account < super::COUNT
        && !entry.event.excluded_from_journal(entry.map.as_deref()));
    journal.truncate(LIMIT);
    journal
}

pub fn save_journal(app: &AppHandle) {
    let result = (|| -> Result<(), String> {
        let state = app.state::<Mutex<super::Deck>>();
        let deck = state.lock().map_err(super::message)?;
        if deck.journal.is_empty() { return Ok(()); }
        write_journal(app, &deck.journal)
    })();
    if let Err(error) = result { eprintln!("PokeIdleDECK: {error}"); }
}

pub fn write_journal(app: &AppHandle, journal: &VecDeque<Entry>) -> Result<(), String> {
    let root = super::data_root(app)?;
    fs::create_dir_all(&root).map_err(super::message)?;
    let pending = root.join("journal.tmp");
    fs::write(&pending, serde_json::to_vec(journal).map_err(super::message)?).map_err(super::message)?;
    fs::rename(pending, root.join("journal.json")).map_err(super::message)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Report {
    Trainer { name: String, level: u32 },
    Connected { name: String },
    Disconnected,
    Context {
        hunt: Option<String>, map: Option<String>, target: Option<WildTarget>,
        hunting: bool, ultra: bool, economy: bool, optimized: bool,
    },
    Catch { running: bool },
    Balances { balances: Balances },
    Rotom { running: bool },
    Assistant { snapshot: serde_json::Value },
    Purchase { item: Option<String>, quantity: Option<u32> },
    Sale { item: Option<String>, price: Option<u64>, currency: Currency },
    GlobalEvent { event: Option<GlobalEvent> },
    SeasonalDay { day: Option<SeasonalDay> },
    ActivePokemon { pokemon: Option<ActivePokemon> },
    MarketHistory { history: MarketHistory, trainer: String, rows: Vec<Transaction>, #[serde(default)] enriched: bool },
    Event {
        event: EventKind, pokemon: Option<String>, level: Option<u32>, visual: Option<String>,
        hunt: Option<String>, map: Option<String>, score: Option<f64>,
        item: Option<String>, quantity: Option<u32>, timestamp: Option<u64>,
    },
}

fn notify<T: Serialize + Clone>(app: &AppHandle, name: &str, payload: T) {
    let _ = app.emit_to(EventTarget::webview("dashboard"), name, payload);
}

fn short(text: Option<String>) -> Option<String> {
    text.map(|value| value.trim().to_owned()).filter(|value| !value.is_empty() && value.len() <= 128)
}

fn notify_session(app: &AppHandle, account: usize, mut session: Session) {
    session.assistant = None;
    notify(app, "deck-session", (account, session));
}

fn journal_visual(value: String) -> Option<String> {
    let valid = if let Some(encoded) = value.strip_prefix("data:image/png;base64,") {
        !encoded.is_empty() && encoded.len() <= 24_576
            && encoded.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
    } else {
        value.len() <= 256 && (value.starts_with("/assets/") || value.starts_with("/img/"))
            && value.split('/').all(|part| part != "." && part != "..")
            && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'.' | b'-' | b'_' | b'%'))
    };
    valid.then_some(value)
}

pub(super) fn mark_disconnected(
    app: &AppHandle, account: usize, mut deck: std::sync::MutexGuard<'_, super::Deck>, kind: super::system_log::Kind,
) {
    let update = deck.connections[account].disconnected(kind).map(|transition| {
        let entry = super::system_log::record(&mut deck, account, transition);
        (account, deck.connections[account].clone(), entry, deck.system_log_generation)
    });
    deck.trainers[account] = None;
    let previous = &deck.sessions[account];
    let session = Session { ultra: previous.ultra, economy: previous.economy,
        optimized: previous.optimized, rotom_running: previous.rotom_running, ..Session::default() };
    deck.sessions[account] = session.clone();
    drop(deck);
    if let Some(update) = update {
        if let Some(toast) = update.2.notification() { super::activity_toast::enqueue(app, toast); }
        super::system_log::save_later(app);
        notify(app, "deck-system", update);
    }
    notify(app, "deck-trainer", (account, None::<Trainer>));
    notify_session(app, account, session);
    super::refresh_tray(app);
}

fn report(app: &AppHandle, account: usize, report: Report) {
    let state = app.state::<std::sync::Mutex<super::Deck>>();
    let Ok(mut deck) = state.lock() else { return; };
    if deck.connections[account].opened_at.is_none() { return; }
    match report {
        Report::Connected { name } => {
            let Some(trainer) = short(Some(name)) else { return; };
            let Some(transition) = deck.connections[account].connected(trainer) else { return; };
            let entry = super::system_log::record(&mut deck, account, transition);
            let connection = deck.connections[account].clone();
            let generation = deck.system_log_generation;
            drop(deck);
            if let Some(toast) = entry.notification() { super::activity_toast::enqueue(app, toast); }
            super::system_log::save_later(app);
            notify(app, "deck-system", (account, connection, entry, generation));
        }
        Report::Disconnected => {
            mark_disconnected(app, account, deck, super::system_log::Kind::Disconnected);
        }
        Report::Trainer { name, level } => {
            let name = name.trim();
            if name.is_empty() || name.len() > 96 || level == 0 { return; }
            let start_level = *deck.trainer_start_levels.entry(name.to_owned()).or_insert(level);
            let trainer = Trainer { name: name.to_owned(), level, start_level };
            if deck.trainers[account].as_ref() == Some(&trainer) { return; }
            let first_login = deck.trainers[account].as_ref().map(|prior| &prior.name) != Some(&trainer.name);
            let cleared_balances = if first_login && deck.sessions[account].balances.take().is_some() {
                Some(deck.sessions[account].clone())
            } else { None };
            deck.trainers[account] = Some(trainer.clone());
            let resume = Resume { account, name: trainer.name.clone() };
            let changed = first_login && deck.resume.as_ref() != Some(&resume);
            if changed { deck.resume = Some(resume.clone()); }
            drop(deck);
            if let Some(session) = cleared_balances { notify_session(app, account, session); }
            notify(app, "deck-trainer", (account, trainer));
            if first_login { super::refresh_tray(app); }
            if changed {
                save_resume(app.clone());
                notify(app, "deck-resume", resume);
            }
        }
        Report::Context { hunt, map, target, hunting, ultra, economy, optimized } => {
            let previous = &deck.sessions[account];
            let target = target.and_then(|target| short(Some(target.pokemon))
                .map(|pokemon| WildTarget { pokemon, level: target.level.filter(|level| *level > 0) }));
            let session = Session { hunt: short(hunt), map: short(map), target, hunting, ultra, economy, optimized,
                ..previous.clone() };
            if previous == &session { return; }
            let tray_changed = previous.hunting != session.hunting
                || (session.hunting && previous.hunt != session.hunt);
            let low = session.low_memory();
            let changed_memory_target = low != previous.low_memory();
            let label = super::account_view(account);
            let hidden = deck.visible.as_deref() != Some(&label);
            deck.sessions[account] = session.clone();
            drop(deck);
            if changed_memory_target && !hidden {
                if let Some(view) = app.get_webview(&label) { super::extensions::memory_target(&view, low); }
            }
            notify_session(app, account, session);
            if tray_changed { super::refresh_tray(app); }
        }
        Report::GlobalEvent { event } => {
            if deck.trainers[account].is_none() { return; }
            let now = super::system_log::now();
            let event = event.filter(|value| value.ends_at > now && value.ends_at <= now + 31_536_000_000);
            let session = &mut deck.sessions[account];
            if session.global_event_checked_at.is_some() && session.global_event == event { return; }
            session.global_event_checked_at = Some(now);
            session.global_event = event;
            let session = session.clone();
            drop(deck);
            notify_session(app, account, session);
        }
        Report::SeasonalDay { day } => {
            if deck.trainers[account].is_none() { return; }
            let now = super::system_log::now();
            let day = day.filter(|value| value.ends_at > now && value.ends_at <= now + 172_800_000);
            let session = &mut deck.sessions[account];
            if session.seasonal_day == day { return; }
            session.seasonal_day = day;
            let session = session.clone();
            drop(deck);
            notify_session(app, account, session);
        }
        Report::ActivePokemon { pokemon } => {
            if deck.trainers[account].is_none() { return; }
            let pokemon = pokemon.and_then(|mut value| {
                value.name = short(Some(value.name))?;
                value.level = value.level.filter(|level| *level > 0);
                value.score_millis = value.score_millis.filter(|score| *score <= 10_000);
                value.portrait = value.portrait.and_then(journal_visual);
                Some(value)
            });
            let session = &mut deck.sessions[account];
            if session.active_pokemon == pokemon { return; }
            session.active_pokemon = pokemon;
            let session = session.clone();
            drop(deck);
            notify_session(app, account, session);
        }
        Report::Balances { balances } => {
            if deck.trainers[account].is_none() { return; }
            let session = &mut deck.sessions[account];
            if session.balances.as_ref() == Some(&balances) { return; }
            session.balances = Some(balances);
            let session = session.clone();
            drop(deck);
            notify_session(app, account, session);
        }
        Report::Catch { running } => {
            let session = &mut deck.sessions[account];
            if session.catch_running == running { return; }
            session.catch_running = running;
            let session = session.clone();
            drop(deck);
            notify_session(app, account, session);
        }
        Report::Rotom { running } => {
            let session = &mut deck.sessions[account];
            if session.rotom_running == Some(running) { return; }
            session.rotom_running = Some(running);
            let session = session.clone();
            drop(deck);
            notify_session(app, account, session);
        }
        Report::Assistant { snapshot } => {
            let Some(trainer) = deck.trainers[account].as_ref() else { return; };
            if snapshot["trainer"].as_str() != Some(trainer.name.as_str()) || !snapshot["trainer_id"].is_u64() { return; }
            deck.sessions[account].assistant = Some(std::sync::Arc::new(snapshot.clone()));
            drop(deck);
            notify(app, "deck-assistant-session", (account, snapshot));
        }
        Report::Purchase { item, quantity } => {
            let Some(trainer) = deck.trainers[account].as_ref() else { return; };
            let item = short(item).unwrap_or_else(|| "Compra confirmada pelo jogo".to_owned());
            let detail = quantity.filter(|n| *n > 1).map_or_else(|| item.clone(), |n| format!("{n} unidades · {item}"));
            let toast = super::activity_toast::Toast {
                category: Some(super::activity_toast::Category::Purchases),
                account,
                title: "Compra no mercado",
                detail,
                identity: format!("{} · NV {}", trainer.name, trainer.level),
                map: None,
                hunt: None,
                positive: true,
                visual: None,
            };
            drop(deck);
            super::activity_toast::enqueue(app, toast);
        }
        Report::Sale { item, price, currency } => {
            let Some(trainer) = &deck.trainers[account] else { return; };
            let item = short(item).unwrap_or_else(|| "Mercado da Comunidade".to_owned());
            let currency = match currency {
                Currency::Coins => "Coins",
                Currency::Gems => "Gemas",
            };
            let detail = match price.filter(|price| (1..=9_007_199_254_740_991).contains(price)) {
                Some(price) => format!("Valor recebido: {price} {currency} · {item}"),
                None => item,
            };
            let toast = super::activity_toast::Toast {
                account,
                category: Some(super::activity_toast::Category::Sales),
                title: "Venda no mercado",
                detail,
                identity: format!("{} · NV {}", trainer.name, trainer.level),
                map: None,
                hunt: None,
                positive: true,
                visual: None,
            };
            drop(deck);
            super::activity_toast::enqueue(app, toast);
        }
        Report::MarketHistory { history, trainer, rows, enriched } => {
            if deck.trainers[account].as_ref().map(|player| player.name.as_str()) != Some(trainer.as_str()) { return; }
            let now = super::system_log::now();
            let mut assistant_rows = Vec::new();
            let entries = match history {
                MarketHistory::Sales => &mut deck.sales[account],
                MarketHistory::Purchases => &mut deck.purchases[account],
            };
            let mut changed = false;
            for mut transaction in rows.into_iter().take(MARKET_LIMIT) {
                if transaction.price == 0 || transaction.price > 9_007_199_254_740_991 || transaction.timestamp == 0
                    || transaction.timestamp > now + 300_000 || transaction.item.trim().is_empty()
                    || transaction.item.len() > 384 || transaction.id.as_ref().is_some_and(|id| id.len() > 128) { continue; }
                transaction.score = transaction.score.filter(|score| (0.0..=10.0).contains(score));
                transaction.look = transaction.look.filter(|look| *look > 0);
                transaction.icon = transaction.icon.and_then(journal_visual);
                let provisional = transaction.id.as_deref().is_some_and(|id| id.starts_with("offer:"));
                let matching = |prior: &Transaction| {
                    prior.timestamp.abs_diff(transaction.timestamp) <= 30_000
                        && prior.price == transaction.price && prior.currency == transaction.currency
                        && match (prior.pokemon_id, transaction.pokemon_id) {
                            (Some(a), Some(b)) => a == b,
                            _ => prior.item == transaction.item,
                        }
                };
                if provisional && entries.iter().any(|entry| entry.trainer == trainer
                    && !entry.transaction.id.as_deref().is_some_and(|id| id.starts_with("offer:"))
                    && matching(&entry.transaction)) { continue; }
                let resolved = if provisional { None } else {
                    let mut candidates = entries.iter().enumerate().filter(|(_, entry)| entry.trainer == trainer
                        && entry.transaction.id.as_deref().is_some_and(|id| id.starts_with("offer:"))
                        && matching(&entry.transaction));
                    let first = candidates.next().map(|(index, _)| index);
                    if candidates.next().is_some() { None } else { first }
                };
                let existing = entries.iter().position(|entry| entry.trainer == trainer && match &transaction.id {
                    Some(id) => entry.transaction.id.as_ref() == Some(id) && (provisional || entry.transaction.timestamp == transaction.timestamp),
                    None => entry.transaction.id.is_none() && entry.transaction.timestamp == transaction.timestamp
                        && entry.transaction.item == transaction.item && entry.transaction.price == transaction.price
                        && entry.transaction.currency == transaction.currency,
                }).or(resolved);
                if enriched {
                    let Some(index) = existing else { continue; };
                    let previous = &mut entries[index].transaction;
                    let score = previous.score.or(transaction.score);
                    let look = previous.look.or(transaction.look);
                    changed |= score != previous.score || look != previous.look;
                    previous.score = score;
                    previous.look = look;
                    continue;
                }
                if let Some(index) = existing {
                    let previous = &entries[index].transaction;
                    transaction.level = transaction.level.or(previous.level);
                    transaction.score = transaction.score.or(previous.score);
                    transaction.look = transaction.look.or(previous.look);
                    transaction.icon = transaction.icon.or_else(|| previous.icon.clone());
                    transaction.shiny |= previous.shiny;
                    transaction.pokemon_id = transaction.pokemon_id.or(previous.pokemon_id);
                    transaction.species_id = transaction.species_id.or(previous.species_id);
                    transaction.item_id = transaction.item_id.or(previous.item_id);
                    transaction.instance_id = transaction.instance_id.or(previous.instance_id);
                    transaction.quantity = transaction.quantity.or(previous.quantity);
                    transaction.unit_price = transaction.unit_price.or(previous.unit_price);
                }
                if !provisional { assistant_rows.push(transaction.clone()); }
                let entry = MarketEntry { trainer: trainer.clone(), transaction };
                if let Some(index) = existing {
                    if entries[index] == entry { continue; }
                    entries[index] = entry;
                } else { entries.push(entry); }
                changed = true;
            }
            if !assistant_rows.is_empty() {
                notify(app, "deck-assistant-history", (account, history, &trainer, assistant_rows));
            }
            if changed {
                entries.sort_by_key(|entry| std::cmp::Reverse(entry.transaction.timestamp));
                entries.truncate(MARKET_LIMIT);
                let update = entries.clone();
                drop(deck);
                notify(app, "deck-market-history", (history, account, update));
            }
        }
        Report::Event { event, pokemon, level, hunt, map, score, item, visual, quantity, timestamp } => {
            if event.excluded_from_journal(map.as_deref().or(deck.sessions[account].map.as_deref())) { return; }
            let pokemon = short(pokemon);
            let item = short(item);
            let score = score.filter(|score| score.is_finite() && (0.0..=10.0).contains(score));
            match event {
                EventKind::OutlandDrop if item.is_none() => return,
                EventKind::Capture if pokemon.is_none() || !score.is_some_and(|score| score >= 3.5) => return,
                EventKind::ShinySeen | EventKind::ShinyCaptured | EventKind::ShinyMissed if pokemon.is_none() => return,
                _ => {}
            }
            let Some(trainer) = deck.trainers[account].clone() else { return; };
            let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
            let timestamp = timestamp.filter(|time| (now.saturating_sub(60_000)..=now).contains(time)).unwrap_or(now);
            let entry = Entry {
                account, trainer, event, pokemon, level, hunt: short(hunt),
                map: short(map), score, item, visual: visual.and_then(journal_visual), quantity, timestamp,
            };
            if deck.journal.len() >= LIMIT { deck.journal.pop_back(); }
            deck.journal.push_front(entry.clone());
            drop(deck);
            super::activity_toast::enqueue(app, entry.notification());
            notify(app, "deck-log", entry);
        }
    }
}

pub fn listen(app: &AppHandle, view: &Webview, account: usize) -> Result<(), String> {
    listen_source(app, view, account, None)
}

pub fn listen_rotom(app: &AppHandle, view: &Webview, account: usize, page: String) -> Result<(), String> {
    listen_source(app, view, account, Some(page))
}

fn listen_source(app: &AppHandle, view: &Webview, account: usize, cockpit: Option<String>) -> Result<(), String> {
    let app = app.clone();
    super::extensions::on_webview(view, move |native| {
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()); };
            let mut source = PWSTR::null();
            unsafe { args.Source(&mut source)?; }
            let source = CoTaskMemPWSTR::from(source).to_string();
            let page = source.split(['?', '#']).next().unwrap_or_default();
            let trusted = if let Some(cockpit) = &cockpit { page == cockpit } else {
                matches!(page, "https://pokeidle.io/app" | "https://pokeidle.io/app/")
            };
            if !trusted { return Ok(()); }
            let mut raw = PWSTR::null();
            if unsafe { args.TryGetWebMessageAsString(&mut raw) }.is_err() { return Ok(()); }
            let raw = CoTaskMemPWSTR::from(raw).to_string();
            if let Some(message) = raw.strip_prefix("idledeck-catalog:") {
                if cockpit.is_none() { super::catalog::receive(&app, account, message); }
                return Ok(());
            }
            let Some(raw) = raw.strip_prefix("idledeck:") else { return Ok(()); };
            if raw.starts_with("{\"kind\":\"pokemon_market\",") {
                if cockpit.is_none() && raw.len() <= 1_048_576 {
                    if let Ok(reply) = serde_json::from_str::<serde_json::Value>(raw) {
                        notify(&app, "deck-pokemon-market", (account, reply));
                    }
                }
                return Ok(());
            }
            if raw.starts_with("{\"kind\":\"market_quotes\",") {
                if cockpit.is_none() && raw.len() <= 1_048_576 {
                    if let Ok(reply) = serde_json::from_str::<serde_json::Value>(raw) {
                        notify(&app, "deck-market-quotes", (account, reply));
                    }
                }
                return Ok(());
            }
            if raw.len() <= 1024 || (raw.len() <= 65_536 && raw.starts_with("{\"kind\":\"market_history\","))
                || (raw.len() <= 28_672 && raw.starts_with("{\"kind\":\"active_pokemon\","))
                || (raw.len() <= 28_672 && raw.starts_with("{\"kind\":\"event\","))
                || (raw.len() <= 1_048_576 && raw.starts_with("{\"kind\":\"assistant\",")) {
                if let Ok(update) = serde_json::from_str(raw) {
                    if cockpit.is_none() || matches!(update, Report::Rotom { .. }) { report(&app, account, update); }
                }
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
