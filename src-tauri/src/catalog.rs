use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex, time::{Duration, Instant}};
use tauri::{AppHandle, Manager};

const MAX_PENDING: usize = 96;
const MAX_MESSAGE: usize = 512 * 1024;

#[derive(Default)]
pub struct Catalog(Mutex<Router>);

#[derive(Default)]
struct Router {
    owner: Option<usize>,
    sequence: u64,
    pending: HashMap<u64, Pending>,
}

struct Pending {
    account: usize,
    id: u64,
    started: Instant,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Message {
    Request { id: u64, task: Task },
    Result { ticket: u64, value: Value },
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "operation", rename_all = "snake_case")]
enum Task {
    Score { pokemon: Value },
    Matchups { species_id: u32, types: Vec<String>, chart: Value, hunts: Vec<(String, Vec<u32>)> },
}

impl Task {
    fn valid(&self) -> bool {
        match self {
            Self::Score { pokemon } => pokemon.is_object()
                && pokemon.get("ivs").is_some_and(Value::is_object)
                && pokemon.to_string().len() <= 1024,
            Self::Matchups { types, chart, hunts, .. } => (chart.is_object() || chart.is_array()) && types.len() <= 2
                && types.iter().all(|kind| kind.len() <= 24)
                && hunts.len() <= 6000
                && hunts.iter().all(|(name, ids)| name.len() <= 128 && ids.len() <= 128),
        }
    }
}

fn dispatch(app: &AppHandle, account: usize, event: &str, detail: Value) -> bool {
    let Some(view) = app.get_webview(&super::account_view(account)) else { return false; };
    let encoded = serde_json::to_string(&detail.to_string()).expect("JSON string");
    let script = format!(r#"if (location.origin === 'https://pokeidle.io' && /^\/app\/?$/.test(location.pathname))
        window.dispatchEvent(new CustomEvent('{event}', {{detail: JSON.parse({encoded})}}));"#);
    view.eval(script).is_ok()
}

pub fn receive(app: &AppHandle, account: usize, raw: &str) {
    if raw.len() > MAX_MESSAGE { return; }
    let Ok(message) = serde_json::from_str(raw) else { return; };
    let state = app.state::<Catalog>();
    match message {
        Message::Request { id, task } => {
            if !task.valid() { return; }
            let Ok(mut router) = state.0.lock() else { return; };
            router.pending.retain(|_, entry| entry.started.elapsed() < Duration::from_secs(25));
            if router.pending.len() >= MAX_PENDING {
                drop(router);
                dispatch(app, account, "idledeck-catalog-reply", json!({"id": id, "retry": true}));
                return;
            }
            let owner = *router.owner.get_or_insert(account);
            router.sequence += 1;
            let ticket = router.sequence;
            router.pending.insert(ticket, Pending { account, id, started: Instant::now() });
            drop(router);
            if !dispatch(app, owner, "idledeck-catalog-job", json!({"ticket": ticket, "task": task})) {
                detach(app, owner);
            }
        }
        Message::Result { ticket, value } => {
            let Ok(mut router) = state.0.lock() else { return; };
            if router.owner != Some(account) { return; }
            let Some(pending) = router.pending.remove(&ticket) else { return; };
            drop(router);
            dispatch(app, pending.account, "idledeck-catalog-reply", json!({"id": pending.id, "value": value}));
        }
    }
}

pub fn detach(app: &AppHandle, account: usize) {
    let state = app.state::<Catalog>();
    let Ok(mut router) = state.0.lock() else { return; };
    router.pending.retain(|_, entry| entry.account != account);
    if router.owner != Some(account) { return; }
    router.owner = None;
    let pending = std::mem::take(&mut router.pending);
    drop(router);
    for (_, pending) in pending {
        dispatch(app, pending.account, "idledeck-catalog-reply", json!({"id": pending.id, "retry": true}));
    }
}
