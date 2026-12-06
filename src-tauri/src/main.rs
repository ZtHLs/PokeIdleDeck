#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod extensions;
mod telemetry;
mod activity;
mod activity_toast;
mod presence;
mod system_log;
mod catalog;

use serde::{Deserialize, Serialize};
use std::{collections::{HashMap, VecDeque}, fs, path::PathBuf, sync::Mutex};
use windows_sys::Win32::System::ProcessStatus::{K32GetPerformanceInfo, PERFORMANCE_INFORMATION};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{Color, WebviewBuilder},
    AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, State, Webview, WebviewUrl, WindowEvent,
};

const GAME: &str = "https://pokeidle.io/app";
const STANDARD_FLAGS: &str = "--mute-audio --disable-audio-output --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
const ROTOM_FLAGS: &str = "--mute-audio --disable-audio-output --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
const BACKGROUND: &str = concat!("const IDLEDECK_ULTRA_CSS = `", include_str!("ultra.css"), "`;\n", include_str!("../../dist/market-pricing-model.js"), "\n", include_str!("background.js"));
const HEADER: f64 = 154.0;
const COMPACT_HEADER: f64 = 206.0;
const COMPACT_WIDTH: f64 = 660.0;
const COUNT: usize = 4;
const DECK_BACKGROUND: Color = Color(0x10, 0x14, 0x20, 0xff);

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
struct Account {
    hunt: bool,
    rotom: bool,
    shared: Option<bool>,
}

impl Default for Account {
    fn default() -> Self {
        Self { hunt: true, rotom: false, shared: None }
    }
}

#[derive(Default)]
struct Deck {
    accounts: [Account; COUNT],
    selected: Option<usize>,
    cockpit: bool,
    in_tray: bool,
    visible: Option<String>,
    resume: Option<activity::Resume>,
    trainers: [Option<activity::Trainer>; COUNT],
    trainer_start_levels: HashMap<String, u32>,
    sessions: [activity::Session; COUNT],
    journal: VecDeque<activity::Entry>,
    sales: [Vec<activity::MarketEntry>; COUNT],
    purchases: [Vec<activity::MarketEntry>; COUNT],
    connections: [system_log::Connection; COUNT],
    system_log: VecDeque<system_log::Entry>,
    system_log_generation: u64,
    economy: bool,
}

#[derive(Serialize)]
struct Snapshot {
    resume: Option<activity::Resume>,
    trainers: [Option<activity::Trainer>; COUNT],
    sessions: [activity::Session; COUNT],
    journal: VecDeque<activity::Entry>,
    sales: [Vec<activity::MarketEntry>; COUNT],
    purchases: [Vec<activity::MarketEntry>; COUNT],
    connections: [system_log::Connection; COUNT],
    system_log: VecDeque<system_log::Entry>,
    system_log_generation: u64,
    accounts: [Account; COUNT],
    active: [bool; COUNT],
    rotom_open: [bool; COUNT],
    selected: Option<usize>,
    cockpit: bool,
    in_tray: bool,
    economy: bool,
}

fn account_view(index: usize) -> String { format!("account-{}", index + 1) }
fn cockpit_view(index: usize) -> String { format!("rotom-{}", index + 1) }
fn data_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(message)
}
fn message(error: impl std::fmt::Display) -> String { error.to_string() }

fn snapshot(app: &AppHandle, deck: &Deck) -> Snapshot {
    Snapshot {
        resume: deck.resume.clone(),
        trainers: deck.trainers.clone(),
        sessions: deck.sessions.clone(),
        journal: deck.journal.clone(),
        sales: deck.sales.clone(),
        purchases: deck.purchases.clone(),
        connections: deck.connections.clone(),
        system_log: deck.system_log.clone(),
        system_log_generation: deck.system_log_generation,
        accounts: deck.accounts.clone(),
        active: std::array::from_fn(|index| app.get_webview(&account_view(index)).is_some()),
        rotom_open: std::array::from_fn(|index| app.get_webview(&cockpit_view(index)).is_some()),
        selected: deck.selected,
        cockpit: deck.cockpit,
        in_tray: deck.in_tray,
        economy: deck.economy,
    }
}

fn game_position() -> LogicalPosition<f64> { LogicalPosition::new(0.0, HEADER) }

fn detect_economy() -> bool {
    let cores = std::thread::available_parallelism().map_or(1, |count| count.get());
    let mut info: PERFORMANCE_INFORMATION = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<PERFORMANCE_INFORMATION>() as u32;
    info.cb = size;
    let has_memory = unsafe { K32GetPerformanceInfo(&mut info, size) } != 0;
    let total = info.PhysicalTotal.saturating_mul(info.PageSize);
    let available = info.PhysicalAvailable.saturating_mul(info.PageSize);
    cores <= 4 || (has_memory && (total <= 9 * 1024 * 1024 * 1024 || available < 1536 * 1024 * 1024))
}

fn profile_location(root: &std::path::Path, index: usize, account: &Account) -> (PathBuf, String, Option<String>) {
    let name = account_view(index);
    let profiles = root.join("profiles");
    if account.shared == Some(true) {
        let args = format!("{ROTOM_FLAGS} --idledeck-profile={name}");
        (profiles.join("shared"), args, Some(name))
    } else {
        let flags = if account.rotom { ROTOM_FLAGS } else { STANDARD_FLAGS };
        (profiles.join(name), flags.to_owned(), None)
    }
}

fn layout(app: &AppHandle) -> Result<(), String> {
    let Some(window) = app.get_window("deck") else { return Ok(()); };
    let state = app.state::<Mutex<Deck>>();
    let (selected, old, next, low, in_tray) = {
        let deck = state.lock().map_err(message)?;
        let next = deck.selected.map(|index| if deck.cockpit { cockpit_view(index) } else { account_view(index) });
        let low = !deck.cockpit && deck.selected.is_some_and(|index| deck.sessions[index].low_memory());
        (deck.selected, deck.visible.clone(), next, low, deck.in_tray)
    };
    if in_tray {
        if let Some(view) = old.as_deref().and_then(|label| app.get_webview(label)) {
            view.hide().map_err(message)?;
            extensions::memory_target(&view, true);
        }
        state.lock().map_err(message)?.visible = None;
        return Ok(());
    }
    let physical_size = window.inner_size().map_err(message)?;
    if physical_size.width == 0 || physical_size.height == 0 { return Ok(()); }
    let size = physical_size.to_logical::<f64>(window.scale_factor().map_err(message)?);
    let header = if size.width >= 1080.0 { 106.0 } else if size.width <= COMPACT_WIDTH { COMPACT_HEADER } else { HEADER };
    let game_size = LogicalSize::new(size.width, (size.height - header).max(1.0));
    let mut dashboard_size = size;
    if selected.is_some() { dashboard_size.height = header; }
    if let Some(dashboard) = app.get_webview("dashboard") {
        dashboard.set_size(dashboard_size).map_err(message)?;
    }
    if old != next {
        if let Some(old) = old.as_deref().and_then(|label| app.get_webview(label)) {
            old.hide().map_err(message)?;
            extensions::memory_target(&old, true);
        }
    }
    if let Some(view) = next.as_deref().and_then(|label| app.get_webview(label)) {
        view.set_position(LogicalPosition::new(0.0, header)).map_err(message)?;
        view.set_size(game_size).map_err(message)?;
        if old != next {
            extensions::memory_target(&view, low);
            view.show().map_err(message)?;
        }
    }
    state.lock().map_err(message)?.visible = next;
    Ok(())
}

async fn update_layout(
    app: &AppHandle,
    update: impl FnOnce(&AppHandle) -> Result<(), String> + Send + 'static,
) -> Result<Snapshot, String> {
    let (send, mut receive) = tauri::async_runtime::channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let state = handle.state::<Mutex<Deck>>();
        let result = (|| {
            update(&handle)?;
            layout(&handle)?;
            let deck = state.lock().map_err(message)?;
            Ok(snapshot(&handle, &deck))
        })();
        let _ = send.try_send(result);
    }).map_err(message)?;
    receive.recv().await.ok_or_else(|| "A janela do PokeIdleDECK foi encerrada.".to_owned())?
}

fn tray_mode(app: &AppHandle, in_tray: bool) -> Result<(), String> {
    let Some(window) = app.get_window("deck") else { return Ok(()); };
    let state = app.state::<Mutex<Deck>>();
    if in_tray {
        {
            let mut deck = state.lock().map_err(message)?;
            if deck.in_tray { return Ok(()); }
            deck.in_tray = true;
        }
        window.hide().map_err(message)?;
        layout(app)?;
    } else {
        if window.is_minimized().map_err(message)? { window.unminimize().map_err(message)?; }
        let was_in_tray = {
            let mut deck = state.lock().map_err(message)?;
            std::mem::replace(&mut deck.in_tray, false)
        };
        if was_in_tray { layout(app)?; }
        window.show().map_err(message)?;
        window.set_focus().map_err(message)?;
    }
    let _ = app.emit_to(EventTarget::webview("dashboard"), "deck-tray", in_tray);
    if in_tray { refresh_tray(app); }
    Ok(())
}

struct TraySessions(Vec<MenuItem<tauri::Wry>>);

fn refresh_tray(app: &AppHandle) {
    let Some(items) = app.try_state::<TraySessions>() else { return; };
    let accounts = {
        let state = app.state::<Mutex<Deck>>();
        let Ok(deck) = state.lock() else { return; };
        std::array::from_fn::<_, COUNT, _>(|index| {
            let open = app.get_webview(&account_view(index)).is_some();
            let trainer = deck.trainers[index].as_ref();
            let session = &deck.sessions[index];
            let status = if !open { "encerrada" }
                else if trainer.is_none() { "aguardando login" }
                else if session.hunting { "caçando" }
                else { "conectada, sem caçar" };
            let name = trainer.map(|trainer| format!(" · {}", trainer.name)).unwrap_or_default();
            let hunt = session.hunt.as_ref().filter(|_| session.hunting)
                .map(|hunt| format!(" · {hunt}")).unwrap_or_default();
            format!("Conta {}{name} · {status}{hunt}", index + 1)
        })
    };
    for (item, text) in items.0.iter().zip(accounts) {
        let text = text.replace('&', "&&");
        if item.text().ok().as_deref() != Some(text.as_str()) { let _ = item.set_text(text); }
    }
}

fn validate_index(index: usize) -> Result<(), String> {
    if index < COUNT { Ok(()) } else { Err("Escolha uma conta de 1 a 4.".into()) }
}

fn require_dashboard(webview: &Webview) -> Result<(), String> {
    if webview.label() == "dashboard" { Ok(()) }
    else { Err("Comando dispon?vel somente na interface do IdleDeck.".into()) }
}

#[tauri::command]
fn get_deck(webview: Webview, app: AppHandle, state: State<Mutex<Deck>>) -> Result<Snapshot, String> {
    require_dashboard(&webview)?;
    let deck = state.lock().map_err(message)?;
    Ok(snapshot(&app, &deck))
}

#[tauri::command]
async fn request_market_quotes(webview: Webview, app: AppHandle, index: usize, request_id: u32, cancel: bool) -> Result<(), String> {
    require_dashboard(&webview)?;
    validate_index(index)?;
    let view = app.get_webview(&account_view(index)).ok_or("Abra a conta selecionada no Deck.")?;
    let url = view.url().map_err(message)?;
    if url.scheme() != "https" || url.host_str() != Some("pokeidle.io") || !matches!(url.path(), "/app" | "/app/") {
        return Err("Abra o PokéIdle na conta selecionada.".into());
    }
    let script = format!(
        "window.idleDeckMarketQuotes?.({request_id}, {cancel}) ?? false"
    );
    if cancel { return view.eval(script).map_err(message); }
    view.eval_with_callback(script, move |value| {
        if value != "true" {
            let _ = app.emit_to(EventTarget::webview("dashboard"), "deck-market-quotes", (
                index,
                serde_json::json!({
                    "requestId": request_id,
                    "error": "Aguarde a conta concluir a conexão com o Mercado do PokéIdle.",
                }),
            ));
        }
    }).map_err(message)
}

#[tauri::command]
async fn request_pokemon_market(webview: Webview, app: AppHandle, index: usize, request_id: u32, pokemon_id: Option<u32>, cancel: bool, portrait_ids: Option<Vec<u32>>, item_id: Option<u32>, by_look: Option<bool>) -> Result<(), String> {
    require_dashboard(&webview)?;
    validate_index(index)?;
    if portrait_ids.as_ref().is_some_and(|ids| ids.len() > 8) {
        return Err("Selecione até oito sprites por consulta.".into());
    }
    let view = app.get_webview(&account_view(index)).ok_or("Abra a conta selecionada no Deck.")?;
    let url = view.url().map_err(message)?;
    if url.scheme() != "https" || url.host_str() != Some("pokeidle.io") || !matches!(url.path(), "/app" | "/app/") {
        return Err("Abra o PokéIdle na conta selecionada.".into());
    }
    let pokemon_id = serde_json::json!(pokemon_id);
    let by_look = by_look.unwrap_or(false);
    let portrait_ids = serde_json::json!(portrait_ids);
    let item_id = serde_json::json!(item_id);
    let script = format!("window.idleDeckPokemonMarket?.({request_id}, {pokemon_id}, {cancel}, {portrait_ids}, {item_id}, {by_look}) ?? false");
    if cancel { return view.eval(script).map_err(message); }
    view.eval_with_callback(script, move |value| {
        if value != "true" {
            let _ = app.emit_to(EventTarget::webview("dashboard"), "deck-pokemon-market", (
                index,
                serde_json::json!({"requestId": request_id, "error": "Aguarde a conta concluir a conexão com o PokéIdle."}),
            ));
        }
    }).map_err(message)
}

#[tauri::command]
fn refresh_market_history(webview: Webview, app: AppHandle, state: State<Mutex<Deck>>, index: Option<usize>, history: activity::MarketHistory) -> Result<bool, String> {
    require_dashboard(&webview)?;
    if let Some(index) = index { validate_index(index)?; }
    let connected = {
        let deck = state.lock().map_err(message)?;
        std::array::from_fn::<_, COUNT, _>(|slot| deck.trainers[slot].is_some())
    };
    let mut requested = false;
    for (slot, online) in connected.into_iter().enumerate() {
        if !online || index.is_some_and(|index| slot != index) { continue; }
        if let Some(view) = app.get_webview(&account_view(slot)) {
            view.eval(history.refresh_script()).map_err(message)?;
            requested = true;
        }
    }
    Ok(requested)
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AssistantMarketAction {
    action: String,
    id: Option<u32>,
    pokemon: Option<bool>,
    price: Option<u64>,
    quantity: Option<u32>,
    currency: Option<String>,
    days: Option<u8>,
    reserve: Option<u32>,
    coin_cap: Option<u64>,
    gem_cap: Option<u64>,
    margin: Option<u32>,
    exchange: Option<u64>,
    pokemon_margin: Option<u32>,
    item_margin: Option<u32>,
    minimum_score: Option<f64>,
    pokemon_names: Option<Vec<String>>,
    market_pokemon: Option<bool>,
    market_items: Option<Vec<u64>>,
    collection: Option<Vec<u64>>,
    receipts: Option<Vec<String>>,
}

#[tauri::command]
async fn assistant_market(webview: Webview, app: AppHandle, state: State<'_, Mutex<Deck>>, index: usize,
    trainer_id: u64, command: AssistantMarketAction) -> Result<(), String> {
    require_dashboard(&webview)?;
    validate_index(index)?;
    {
        let deck = state.lock().map_err(message)?;
        if deck.connections[index].connected_at.is_none()
            || deck.sessions[index].assistant.as_ref().and_then(|value| value["trainer_id"].as_u64()) != Some(trainer_id) {
            return Err("A sessão do treinador mudou.".into());
        }
    }
    let view = app.get_webview(&account_view(index)).ok_or("Abra a conta selecionada no Deck.")?;
    let url = view.url().map_err(message)?;
    if url.scheme() != "https" || url.host_str() != Some("pokeidle.io") || !matches!(url.path(), "/app" | "/app/") {
        return Err("Abra o PokéIdle na conta selecionada.".into());
    }
    let data = serde_json::to_string(&command).map_err(message)?;
    view.eval(format!("window.idleDeckAssistantMarket?.({trainer_id}, {data})")).map_err(message)
}

#[tauri::command]
fn assistant_transition(webview: Webview, app: AppHandle, state: State<Mutex<Deck>>, index: usize, trainer_id: u64, active: bool) -> Result<(), String> {
    require_dashboard(&webview)?;
    validate_index(index)?;
    let mut deck = state.lock().map_err(message)?;
    let session = &deck.sessions[index];
    if deck.connections[index].connected_at.is_none()
        || session.assistant.as_ref().and_then(|snapshot| snapshot["trainer_id"].as_u64()) != Some(trainer_id) {
        return Err("A sessão do treinador mudou.".into());
    }
    let kind = if active { system_log::Kind::AssistantStarted } else { system_log::Kind::AssistantPaused };
    let entry = system_log::record(&mut deck, index, (kind, None));
    let update = (index, deck.connections[index].clone(), entry, deck.system_log_generation);
    drop(deck);
    system_log::save_later(&app);
    let _ = app.emit_to(EventTarget::webview("dashboard"), "deck-system", update);
    Ok(())
}

#[tauri::command]
fn clear_journal(webview: Webview, app: AppHandle, state: State<Mutex<Deck>>) -> Result<Snapshot, String> {
    require_dashboard(&webview)?;
    let mut deck = state.lock().map_err(message)?;
    let empty = VecDeque::new();
    activity::write_journal(&app, &empty)?;
    deck.journal = empty;
    Ok(snapshot(&app, &deck))
}

#[tauri::command]
fn clear_system_log(webview: Webview, app: AppHandle) -> Result<Snapshot, String> {
    require_dashboard(&webview)?;
    system_log::clear(&app)
}

#[tauri::command]
async fn save_account(
    webview: Webview, app: AppHandle, state: State<'_, Mutex<Deck>>, index: usize, account: Account,
) -> Result<Snapshot, String> {
    require_dashboard(&webview)?;
    validate_index(index)?;
    if account.rotom && !extensions::rotom_installed(&data_root(&app)?) {
        let root = data_root(&app)?;
        tauri::async_runtime::spawn_blocking(move || extensions::install_rotom(&root))
            .await.map_err(message)??;
    }
    let mut deck = state.lock().map_err(message)?;
    let previous = &deck.accounts[index];
    if app.get_webview(&account_view(index)).is_some()
        && (account.hunt != previous.hunt || account.rotom != previous.rotom || account.shared != previous.shared)
    {
        return Err("Encerre esta sessão antes de trocar as extensões.".into());
    }
    let mut accounts = deck.accounts.clone();
    accounts[index] = account;
    let dir = data_root(&app)?;
    fs::create_dir_all(&dir).map_err(message)?;
    let pending = dir.join("accounts.tmp");
    fs::write(&pending, serde_json::to_vec_pretty(&accounts).map_err(message)?).map_err(message)?;
    fs::rename(&pending, dir.join("accounts.json")).map_err(message)?;
    deck.accounts = accounts;
    Ok(snapshot(&app, &deck))
}

fn game_view(app: &AppHandle, index: usize, account: &Account) -> Result<Webview, String> {
    let root = data_root(app)?;
    let (profile, args, name) = profile_location(&root, index, account);
    fs::create_dir_all(&profile).map_err(message)?;
    let packages = extensions::packages(&root, account.hunt, account.rotom)?;
    let window = app.get_window("deck").ok_or("Janela do PokeIdleDECK indisponível.")?;
    let game = window.add_child(
        WebviewBuilder::new(account_view(index), WebviewUrl::External("about:blank".parse().unwrap()))
            .background_color(DECK_BACKGROUND)
            .data_directory(profile)
            .browser_extensions_enabled(true)
            .additional_browser_args(&args)
            .initialization_script(BACKGROUND)
            .on_page_load(move |view, payload| {
                if payload.event() == tauri::webview::PageLoadEvent::Started { catalog::detach(view.app_handle(), index); }
            })
            .focused(false),
        game_position(),
        LogicalSize::new(1.0, 1.0),
    ).map_err(message)?;
    extensions::mute(&game);
    game.hide().map_err(message)?;
    if let Err(error) = extensions::configure(&game, packages, name) {
        let _ = game.close();
        return Err(error);
    }
    let start = || -> Result<(), String> {
        activity::listen(app, &game, index)?;
        app.state::<Mutex<Deck>>().lock().map_err(message)?.connections[index].opened_at = Some(system_log::now());
        game.navigate(GAME.parse().unwrap()).map_err(message)
    };
    if let Err(error) = start() {
        if let Ok(mut deck) = app.state::<Mutex<Deck>>().lock() {
            deck.connections[index] = system_log::Connection::default();
        }
        let _ = game.close();
        return Err(error);
    }
    if account.rotom { extensions::check_rotom_once(root); }
    Ok(game)
}

#[tauri::command]
async fn select_account(
    webview: Webview, app: AppHandle, state: State<'_, Mutex<Deck>>, index: Option<usize>,
) -> Result<Snapshot, String> {
    require_dashboard(&webview)?;
    if let Some(index) = index {
        validate_index(index)?;
        if app.get_webview(&account_view(index)).is_none() {
            let account = {
                let deck = state.lock().map_err(message)?;
                deck.accounts[index].clone()
            };
            if (0..COUNT).all(|slot| app.get_webview(&account_view(slot)).is_none()) {
                let _ = extensions::apply_rotom_update(&data_root(&app)?);
            }
            game_view(&app, index, &account)?;
        }
    }
    let result = update_layout(&app, move |app| {
        let state = app.state::<Mutex<Deck>>();
        let mut deck = state.lock().map_err(message)?;
        deck.selected = index;
        deck.cockpit = false;
        Ok(())
    }).await?;
    refresh_tray(&app);
    Ok(result)
}

#[tauri::command]
async fn close_account(
    webview: Webview, app: AppHandle, index: usize,
) -> Result<Snapshot, String> {
    require_dashboard(&webview)?;
    validate_index(index)?;
    if let Some(view) = app.get_webview(&cockpit_view(index)) { view.close().map_err(message)?; }
    if let Some(view) = app.get_webview(&account_view(index)) { view.close().map_err(message)?; }
    catalog::detach(&app, index);
    let result = update_layout(&app, move |app| {
        let state = app.state::<Mutex<Deck>>();
        let mut deck = state.lock().map_err(message)?;
        if let Some(transition) = deck.connections[index].closed(system_log::Kind::Closed) {
            system_log::record(&mut deck, index, transition);
        }
        deck.connections[index] = system_log::Connection::default();
        deck.trainers[index] = None;
        deck.sessions[index] = activity::Session::default();
        if deck.selected == Some(index) {
            deck.selected = None;
            deck.cockpit = false;
        }
        Ok(())
    }).await;
    system_log::save_later(&app);
    refresh_tray(&app);
    result
}

#[tauri::command]
async fn reload_account(webview: Webview, app: AppHandle, index: usize) -> Result<(), String> {
    require_dashboard(&webview)?;
    validate_index(index)?;
    let game = app.get_webview(&account_view(index)).ok_or("A sessão foi encerrada.")?;
    tauri::async_runtime::spawn_blocking(move || extensions::on_webview(&game, move |native| {
        unsafe { native.controller().CoreWebView2().and_then(|web| web.Reload()) }.map_err(message)?;
        let state = app.state::<Mutex<Deck>>();
        let deck = state.lock().map_err(message)?;
        activity::mark_disconnected(&app, index, deck, system_log::Kind::Reloading);
        Ok(())
    })).await.map_err(message)?
}

#[tauri::command]
async fn account_tool(
    webview: Webview, app: AppHandle, state: State<'_, Mutex<Deck>>, tool: String,
) -> Result<Snapshot, String> {
    require_dashboard(&webview)?;
    let (index, account) = {
        let deck = state.lock().map_err(message)?;
        let index = deck.selected.ok_or("Abra uma conta primeiro.")?;
        (index, deck.accounts[index].clone())
    };
    let game = app.get_webview(&account_view(index)).ok_or("A sessão foi encerrada.")?;
    match tool.as_str() {
        "hunt" if account.hunt => game.eval("document.documentElement.toggleAttribute('data-idledeck-pokecatch');").map_err(message)?,
        "rotom" if account.rotom => {
            if app.get_webview(&cockpit_view(index)).is_none() {
                let (folder, args, name) = profile_location(&data_root(&app)?, index, &account);
                extensions::open_rotom(&app, &game, index, &cockpit_view(index), game_position(), folder, args, name)?;
            }
        }
        "game" => {}
        _ => return Err("Esta ferramenta está desativada nesta conta.".into()),
    }
    update_layout(&app, move |app| {
        let state = app.state::<Mutex<Deck>>();
        let mut deck = state.lock().map_err(message)?;
        deck.cockpit = tool == "rotom";
        Ok(())
    }).await
}

#[tauri::command]
async fn account_usage(webview: Webview, app: AppHandle, state: State<'_, Mutex<Deck>>) -> Result<UsageReport, String> {
    require_dashboard(&webview)?;
    let shared: [bool; COUNT] = {
        let deck = state.lock().map_err(message)?;
        std::array::from_fn(|index| deck.accounts[index].shared == Some(true))
    };
    let mut pids: [Vec<u32>; COUNT + 1] = std::array::from_fn(|_| Vec::new());
    for index in 0..COUNT {
        if let Some(game) = app.get_webview(&account_view(index)) {
            let slot = if shared[index] { COUNT } else { index };
            if pids[slot].is_empty() { pids[slot] = extensions::processes(&game)?; }
        }
    }
    let mut samples = tauri::async_runtime::spawn_blocking(move || telemetry::measure(pids)).await.map_err(message)?;
    Ok(UsageReport { shared: samples[COUNT].take(), accounts: std::array::from_fn(|index| samples[index].take()) })
}

#[derive(Serialize)]
struct UsageReport {
    shared: Option<telemetry::Usage>,
    accounts: [Option<telemetry::Usage>; COUNT],
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let app_handle = app.handle();
    let window = tauri::window::WindowBuilder::new(app, "deck")
        .title("Iniciando PokeIdleDECK…")
        .background_color(DECK_BACKGROUND)
        .inner_size(1050.0, 740.0)
        .min_inner_size(520.0, 400.0)
        .center()
        .build()?;
    let root = data_root(app_handle)?;
    let mut accounts: [Account; COUNT] = fs::read(root.join("accounts.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    for (index, account) in accounts.iter_mut().enumerate() {
        account.shared.get_or_insert_with(|| !root.join("profiles").join(account_view(index)).exists());
    }
    let resume = activity::load_resume(app_handle);
    let journal = activity::load_journal(app_handle);
    let sales = activity::load_market_history(app_handle, activity::MarketHistory::Sales);
    let purchases = activity::load_market_history(app_handle, activity::MarketHistory::Purchases);
    let system_log = system_log::load(app_handle);
    activity_toast::load_preference(&root);
    app.manage(activity::ResumeWriter::default());
    app.manage(system_log::Writer::default());
    app.manage(Mutex::new(Deck { accounts, resume, journal, sales, purchases, system_log, economy: detect_economy(), ..Deck::default() }));

    let handle = app_handle.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let handle = handle.clone();
            tauri::async_runtime::spawn(async move { handle.exit(0); });
        }
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            if handle.get_window("deck").is_some_and(|window| window.is_minimized().unwrap_or(false)) {
                let _ = tray_mode(&handle, true);
            } else {
                let _ = layout(&handle);
            }
        }
        _ => {}
    });

    Ok(())
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Abrir PokeIdleDECK", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open])?;
    let sessions = (0..COUNT).map(|index| {
        MenuItem::new(app, format!("Conta {} · encerrada", index + 1), false, None::<&str>)
    }).collect::<tauri::Result<Vec<_>>>()?;
    for item in &sessions { menu.append(item)?; }
    menu.append(&quit)?;
    app.manage(TraySessions(sessions));
    let mut tray = TrayIconBuilder::with_id("idledeck").tooltip("PokeIdleDECK").menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => { let _ = tray_mode(app, false); }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(event, TrayIconEvent::Click { button: MouseButton::Left,
                    button_state: MouseButtonState::Up, .. }) {
                let _ = tray_mode(tray.app_handle(), false);
            }
        });
    if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
    tray.build(app)?;
    refresh_tray(app);
    Ok(())
}

fn open_dashboard(app: &AppHandle) -> Result<(), String> {
    let window = app.get_window("deck").ok_or("Janela do PokeIdleDECK indisponível.")?;
    let size = window.inner_size().map_err(message)?.to_logical::<f64>(window.scale_factor().map_err(message)?);
    let dashboard = window.add_child(
        WebviewBuilder::new("dashboard", WebviewUrl::App("index.html".into()))
            .background_color(DECK_BACKGROUND)
            .additional_browser_args("--mute-audio --disable-audio-output"),
        LogicalPosition::new(0.0, 0.0), size,
    ).map_err(message)?;
    extensions::mute(&dashboard);
    window.set_title("PokeIdleDECK").map_err(message)?;
    Ok(())
}

fn main() {
    let result = tauri::Builder::default()
        .manage(presence::Presence::default())
        .manage(catalog::Catalog::default())
        .setup(setup)
        .invoke_handler(tauri::generate_handler![presence::discord_activity, activity_toast::activity_notifications, get_deck, request_market_quotes, request_pokemon_market, refresh_market_history, assistant_market, assistant_transition, clear_journal, clear_system_log, save_account, select_account, close_account, reload_account, account_tool, account_usage])
        .build(tauri::generate_context!());
    match result {
        Ok(app) => app.run(|app, event| {
            if matches!(event, tauri::RunEvent::Ready) {
                let dashboard = open_dashboard(app);
                if let Err(error) = setup_tray(app) { eprintln!("PokeIdleDECK bandeja: {error}"); }
                if let Err(error) = dashboard {
                    eprintln!("PokeIdleDECK: {error}");
                    if let Some(window) = app.get_window("deck") {
                        let _ = window.set_title("Falha ao iniciar PokeIdleDECK");
                    }
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                activity::save_journal(app);
                activity::save_market_history(app, activity::MarketHistory::Sales);
                activity::save_market_history(app, activity::MarketHistory::Purchases);
                if let Ok(mut deck) = app.state::<Mutex<Deck>>().lock() {
                    for index in 0..COUNT {
                        if let Some(transition) = deck.connections[index].closed(system_log::Kind::AppClosed) {
                            system_log::record(&mut deck, index, transition);
                        }
                    }
                }
                system_log::flush(app);
            }
        }),
        Err(error) => eprintln!("PokeIdleDECK: {error}"),
    }
}
