document.addEventListener('load', event => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !/^https:\/\/pokeidle\.io\/(?:assets|img)\//.test(img.currentSrc)
    || !/\.(?:gif|webp|apng|png)(?:[?#]|$)/i.test(img.currentSrc) || !img.isConnected) return;
  const frame = document.createElement('canvas');
  const scale = Math.min(1, 56 / Math.max(img.naturalWidth, img.naturalHeight));
  frame.width = Math.max(1, Math.round(img.naturalWidth * scale));
  frame.height = Math.max(1, Math.round(img.naturalHeight * scale));
  frame.className = img.className;
  frame.setAttribute('aria-hidden', 'true');
  const context = frame.getContext('2d');
  if (!context) return;
  context.imageSmoothingEnabled = false;
  context.drawImage(img, 0, 0, frame.width, frame.height);
  img.replaceWith(frame);
}, true);

'use strict';

const {core: {invoke}, event: events} = window.__TAURI__;
const get = id => document.getElementById(id);
const navigation = get('navigation');
const actions = get('actions');
const settings = get('settings');
const logs = get('logs');
const market = get('market');
const accounts = get('accounts');
const status = get('status');
const journal = get('journal');
const journalFilter = get('journal-filter');
const journalClear = get('journal-clear');
const systemClear = get('system-clear');
const logConfirm = get('log-confirm');
const logConfirmMessage = get('log-confirm-message');
const activityLog = get('activity-log');
const systemLog = get('system-log');
const systemFilter = get('system-filter');
const connectionStatus = get('connection-status');
const measure = get('measure');
const decimal = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 1});
const rating = new Intl.NumberFormat('pt-BR', {minimumFractionDigits: 3, maximumFractionDigits: 3});
const date = new Intl.DateTimeFormat('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric'});
const time = new Intl.DateTimeFormat('pt-BR', {hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'});
let current;
let page = 'settings';
let busy = false;
let accountSave;
const reloadingAccounts = new Set();
let clearLogCommand;
let pendingSystemUpdates;
let clock;
let marketPanel;
let assistantPanel;
let assistantModule;
let marketModule;
let marketScroll = 0;

const discordActivity = get('discord-activity');
events.listen('deck-presence-error', ({payload}) => notice(payload, true));
discordActivity.disabled = true;
invoke('discord_activity').then(enabled => {
  discordActivity.checked = enabled;
  discordActivity.disabled = false;
}).catch(error => notice(String(error), true));
discordActivity.addEventListener('change', async () => {
  discordActivity.disabled = true;
  try {
    discordActivity.checked = await invoke('discord_activity', {enabled: discordActivity.checked});
  } catch (error) {
    discordActivity.checked = !discordActivity.checked;
    notice(String(error), true);
  } finally {
    discordActivity.disabled = false;
  }
});

const notifications = get('activity-notifications');
const openNotifications = get('activity-notifications-open');
openNotifications.addEventListener('click', () => notifications.showModal());
const notificationOptions = notifications.querySelector('fieldset');
const notificationInputs = [...notificationOptions.querySelectorAll('input')];
function renderNotifications(categories) {
  for (const input of notificationInputs) input.checked = categories.includes(input.value);
  openNotifications.textContent = categories.length
    ? 'Notificações · ' + categories.length : 'Notificações desligadas';
}
invoke('activity_notifications').then(categories => {
  renderNotifications(categories);
  notificationOptions.disabled = false;
}).catch(error => notice(String(error), true));
notificationOptions.addEventListener('change', async ({target}) => {
  notificationOptions.disabled = true;
  try {
    const categories = notificationInputs.filter(input => input.checked).map(input => input.value);
    renderNotifications(await invoke('activity_notifications', {categories}));
  } catch (error) {
    target.checked = !target.checked;
    notice(String(error), true);
  } finally {
    notificationOptions.disabled = false;
  }
});

function button(text, click) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = text;
  element.addEventListener('click', click);
  return element;
}

function notice(value, error = false) {
  status.textContent = value;
  status.title = value;
  status.dataset.error = error;
}

function setBusy(value) {
  busy = value;
  if (value) document.body.setAttribute('aria-busy', 'true');
  else document.body.removeAttribute('aria-busy');
  accounts.querySelectorAll('fieldset').forEach((fieldset, index) => {
    fieldset.disabled = value || current.active[index];
  });
}

async function run(operation, {pending = '', success = '', nextPage = page, redraw = true} = {}) {
  if (busy) return false;
  setBusy(true);
  notice(pending);
  try {
    current = await operation();
    page = nextPage;
    if (redraw) render();
    notice(success);
    return true;
  } catch (error) {
    notice(String(error), true);
    return false;
  } finally {
    setBusy(false);
  }
}

async function saveAccount(index, card, input) {
  const {hunt, rotom, shared} = card.elements;
  const previous = current.accounts[index];
  const account = {hunt: hunt.checked, rotom: rotom.checked, shared: shared.checked};
  accountSave = run(() => invoke('save_account', {index, account}), {
    pending: account.rotom && !previous.rotom ? 'Preparando PokeSniper…' : 'Salvando opções…',
    success: 'Opções da conta salvas.',
    redraw: false,
  });
  if (!(await accountSave)) input.checked = previous[input.name];
  accountSave = undefined;
}

async function open(index) {
  if (accountSave && !(await accountSave)) return;
  return run(() => invoke('select_account', {index}), {
    pending: current.active[index] ? '' : 'Abrindo sessão…',
  });
}

function openPage(name) {
  if (busy || (current.selected === null && page === name)) return;
  if (current.selected === null) {
    page = name;
    render();
  } else {
    run(() => invoke('select_account', {index: null}), {nextPage: name});
  }
}

function syncAssistant() {
  if (assistantPanel) return Promise.resolve(assistantPanel);
  assistantModule ??= import('./market-assistant.js').then(({createAssistant}) => {
    assistantPanel = createAssistant(get, invoke, events, index => open(index));
    if (current) current.sessions.forEach((session, index) => {
      assistantPanel.updateAccount(index, session.assistant, current);
      syncAssistantHistory(index);
    });
    return assistantPanel;
  }).catch(error => {
    assistantModule = undefined;
    throw error;
  });
  return assistantModule;
}

function syncAssistantHistory(index) {
  const trainer = current.trainers[index]?.name;
  if (!trainer || !assistantPanel) return;
  for (const history of ['purchases', 'sales']) {
    assistantPanel.ingest(index, trainer, current[history][index].filter(entry => entry.trainer === trainer), history);
  }
}

function syncMarketPanel() {
  if (market.hidden || current.in_tray || document.hidden) return;
  if (marketPanel) {
    marketPanel.activate(current);
  } else if (!marketModule) {
    marketModule = import('./market.js').then(({createMarketPanel}) => {
      marketPanel = createMarketPanel(get, invoke, events, index =>
        current.purchases[index]?.filter(entry => entry.trainer === current.trainers[index]?.name) ?? [], syncAssistant);
      syncMarketPanel();
    }).catch(() => {
      marketModule = undefined;
      get('market-status').textContent = 'Não foi possível abrir o Mercado. Troque de aba e tente novamente.';
    });
  }
}

function close(index) {
  run(() => invoke('close_account', {index}), {nextPage: 'settings'});
}

async function reload(index, control) {
  if (index === null || !current.active[index] || reloadingAccounts.has(index)) return;
  reloadingAccounts.add(index);
  control.disabled = true;
  try {
    await invoke('reload_account', {index});
    if (!busy) notice('Recarga solicitada para a conta ' + (index + 1) + '.');
  } catch (error) {
    notice(String(error), true);
  } finally {
    reloadingAccounts.delete(index);
    control.disabled = false;
  }
}

function accountLabel(index) {
  return current.trainers[index]?.name || 'Conta ' + (index + 1);
}

function renderTrainer(index) {
  const trainer = current.trainers[index];
  const label = accountLabel(index);
  const tab = navigation.querySelector('[data-account="' + index + '"]');
  if (tab) {
    tab.querySelector('.tab-title').textContent = label;
    tab.querySelector('.tab-number').hidden = !trainer;
    tab.title = 'Conta ' + (index + 1) + (trainer ? ' · ' + trainer.name : '');
  }
  const element = accounts.querySelector('[data-trainer="' + index + '"]');
  if (element) {
    if (trainer) {
      const format = value => value.toLocaleString('pt-BR');
      const change = trainer.level - trainer.start_level;
      element.textContent = trainer.name + ' · Nv. inicial ' + format(trainer.start_level)
        + ' → atual ' + format(trainer.level) + ' · ' + (change >= 0 ? '+' : '−') + format(Math.abs(change)) + ' nesta sessão';
    } else {
      element.textContent = current.connections[index].offline_since != null ? 'Desconectada' : current.active[index] ? 'Aguardando login' : '';
    }
    element.hidden = !element.textContent;
  }
}

function renderSession(index) {
  const element = accounts.querySelector(`[data-slot="${index}"] .location`);
  if (!element) return;
  const {map, hunt, hunting, target, balances, active_pokemon: activePokemon} = current.sessions[index];
  const samePokemon = hunt && target && hunt.trim().toLowerCase() === target.pokemon.trim().toLowerCase();
  const level = target?.level == null ? '' : 'NV ' + target.level.toLocaleString('pt-BR');
  element.hidden = !current.active[index] || !current.trainers[index];
  element.textContent = [map ? 'Mapa ' + map : 'Mapa indisponível',
    hunt ? 'Hunt ' + hunt : 'Sem hunt', hunting && samePokemon ? level : '',
    hunting ? 'Caçando' : 'Sem caça ativa'].filter(Boolean).join(' · ');
  const wild = accounts.querySelector(`[data-slot="${index}"] .wild-target`);
  wild.hidden = element.hidden || !hunting || !target || Boolean(samePokemon);
  wild.textContent = target ? [target.pokemon, level].filter(Boolean).join(' · ') : '';
  const field = accounts.querySelector(`[data-slot="${index}"] .active-pokemon`);
  field.hidden = element.hidden || !activePokemon;
  if (!field.hidden) {
    const image = field.querySelector('img');
    const portrait = activePokemon.portrait ?? 'pokebola.png';
    if (image.getAttribute('src') !== portrait) image.src = portrait;
    field.querySelector('strong').textContent = 'Em campo · ' + activePokemon.name + (activePokemon.shiny ? ' ✨' : '');
    const score = activePokemon.score_millis == null ? '—'
      : (activePokemon.score_millis / 1000).toLocaleString('pt-BR', {minimumFractionDigits: 3});
    field.querySelector('span').textContent = 'Nv. ' + (activePokemon.level?.toLocaleString('pt-BR') ?? '—') + ' · Nota ' + score;
  }
  const wallet = accounts.querySelector(`[data-slot="${index}"] .balances`);
  wallet.hidden = element.hidden || !balances;
  wallet.textContent = balances ? [
    ['Coins', balances.coins], ['Gemas', balances.gems], ['Diamantes', balances.diamonds]
  ].map(([label, amount]) => label + ' ' + (amount?.toLocaleString('pt-BR') ?? '—')).join(' · ') : '';
}

function renderExtensionStatus() {
  const entries = [];
  current.accounts.forEach((account, index) => {
    if (!current.active[index]) return;
    const extensions = [];
    if (account.hunt) extensions.push(current.sessions[index].catch_running ? 'DexHunt em execução' : 'DexHunt habilitado');
    if (account.rotom) {
      const running = current.sessions[index].rotom_running;
      extensions.push(running === true ? 'PokeSniper em execução'
        : running === false ? 'PokeSniper em pausa'
        : current.rotom_open[index] ? 'PokeSniper com painel aberto' : 'PokeSniper habilitado');
    }
    const trainer = current.trainers[index];
    if (extensions.length) entries.push('Conta ' + (index + 1) + (trainer ? ' · ' + trainer.name : '')
      + ' — ' + extensions.join(', '));
  });
  get('extensions-status').textContent = entries.length ? entries.join(' | ') : 'Nenhuma extensão habilitada nas sessões abertas.';
}

function duration(ms) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours > 0 && hours + ' h', (hours || minutes) ? minutes + ' min' : '', seconds % 60 + ' s']
    .filter(Boolean).join(' ');
}

function renderGlobalEvent(now = Date.now()) {
  if (document.hidden || current.in_tray) return;
  const element = !settings.hidden ? get('global-event-settings')
    : !logs.hidden && !get('activity-log').hidden ? get('global-event-log') : null;
  if (!element) return;
  let latest;
  current.sessions.forEach((session, index) => {
    if (current.connections[index].connected_at != null && session.global_event_checked_at != null
      && (!latest || session.global_event_checked_at > latest.global_event_checked_at)) latest = session;
  });
  const active = latest?.global_event;
  let label = latest ? 'Nenhum evento global ativo.' : 'Conecte uma conta para consultar o evento.';
  if (active?.ends_at > now) {
    const {trainer_xp: trainer, pokemon_xp: pokemon, farm} = active;
    const pct = value => (value > 0 ? '+' : '') + value + '%';
    const bonuses = trainer && trainer === pokemon ? [pct(trainer) + ' XP'] : [
      trainer && pct(trainer) + ' XP de treinador', pokemon && pct(pokemon) + ' XP de Pokémon',
    ];
    if (farm) bonuses.push(pct(farm) + ' farm');
    label = ['Evento global ativo', ...bonuses.filter(Boolean), 'Termina em ' + duration(active.ends_at - now)].join(' · ');
  }
  if (element.textContent !== label) element.textContent = label;
}

const pokemonTypes = {
  NORMAL: 'Normal', FIRE: 'Fogo', WATER: 'Água', GRASS: 'Planta', ELECTRIC: 'Elétrico',
  ICE: 'Gelo', FIGHTING: 'Lutador', POISON: 'Veneno', GROUND: 'Terra', FLYING: 'Voador',
  PSYCHIC: 'Psíquico', BUG: 'Inseto', ROCK: 'Pedra', GHOST: 'Fantasma', DRAGON: 'Dragão',
  DARK: 'Sombrio', STEEL: 'Aço', FAIRY: 'Fada',
};

function renderSeasonalDay(now = Date.now()) {
  if (settings.hidden || document.hidden || current.in_tray) return;
  let day;
  let connected = false;
  current.sessions.forEach(({seasonal_day: candidate}, index) => {
    if (current.connections[index].connected_at == null) return;
    connected = true;
    if (candidate?.ends_at > now && Object.hasOwn(pokemonTypes, candidate.type)
      && (!day || candidate.ends_at > day.ends_at)) day = candidate;
  });
  const label = day
    ? 'Tipagem do dia · ' + pokemonTypes[day.type] + ' · 2× ataque, defesa e vida nas hunts · Muda em ' + duration(day.ends_at - now)
    : connected ? 'Tipagem do dia indisponível.' : 'Conecte uma conta para consultar a tipagem do dia.';
  const element = get('seasonal-day-settings');
  if (element.textContent !== label) element.textContent = label;
}

function updateSessionTimes() {
  const now = Date.now();
  renderGlobalEvent(now);
  renderSeasonalDay(now);
  if (!settings.hidden) {
    accounts.querySelectorAll('.session-time').forEach((element, index) => {
      const started = current.connections[index].opened_at;
      element.hidden = started == null;
      if (started != null) {
        const label = 'Tempo no Deck: ' + duration(now - started);
        if (element.textContent !== label) element.textContent = label;
      }
    });
  }
  if (!logs.hidden && !systemLog.hidden) {
    for (const row of connectionStatus.children) {
      const index = Number(row.dataset.slot);
      const {connected_at, offline_since, offline_ms, trainer} = current.connections[index];
      const offline = offline_since == null ? 0 : Math.max(0, now - offline_since);
      row.dataset.offline = offline_since != null;
      const assistant = assistantPanel?.isActive(index) ?? current.sessions[index].assistant?.trade?.enabled;
      const label = 'Conta ' + (index + 1) + (trainer ? ' · ' + trainer : '') + ' · '
        + (offline_since != null ? 'Desconectada há ' + duration(offline)
          : connected_at != null ? 'Conectada' : 'Aguardando login')
        + ' · Total desconectada nesta abertura: ' + duration(offline_ms + offline)
        + (assistant == null ? '' : assistant ? ' · Assistente ativo' : ' · Assistente pausado');
      if (row.textContent !== label) row.textContent = label;
    }
  }
}

function syncSessionClock() {
  clearInterval(clock);
  if (!current || current.in_tray || document.hidden) return;
  if (settings.hidden && logs.hidden) return;
  updateSessionTimes();
  const showActivity = !logs.hidden && !get('activity-log').hidden;
  if ((!settings.hidden || !systemLog.hidden || showActivity)
    && current.connections.some(connection => connection.opened_at != null)) {
    clock = setInterval(updateSessionTimes, 1000);
  }
}

function renderSystemLog() {
  systemClear.disabled = !current.system_log.length;
  const selected = systemFilter.value;
  const visible = index => selected === '' || Number(selected) === index;
  const active = current.connections.flatMap((connection, index) => {
    if (connection.opened_at == null || !visible(index)) return [];
    const row = document.createElement('li');
    row.dataset.slot = index;
    return [row];
  });
  connectionStatus.replaceChildren(...active);
  connectionStatus.hidden = !active.length;

  const labels = {connected: 'Conectou', disconnected: 'Perdeu a conexão', reloading: 'Recarregou o jogo',
    reconnected: 'Reconectou', closed: 'Sessão encerrada pelo Deck', app_closed: 'Aplicativo encerrado',
    assistant_started: 'Assistente ativado', assistant_paused: 'Assistente pausado'};
  const rows = current.system_log.filter(entry => visible(entry.account)).map(entry => {
    const row = document.createElement('li');
    row.dataset.slot = entry.account;
    const heading = document.createElement('div');
    heading.className = 'journal-entry';
    const label = document.createElement('strong');
    label.textContent = labels[entry.kind];
    label.dataset.offline = entry.kind === 'disconnected';
    const at = new Date(entry.timestamp);
    const when = document.createElement('time');
    when.dateTime = at.toISOString();
    when.textContent = date.format(at) + ' · ' + time.format(at);
    heading.append(label, when);
    const details = document.createElement('small');
    details.textContent = 'Conta ' + (entry.account + 1) + (entry.trainer ? ' · ' + entry.trainer : '')
      + (entry.duration_ms == null ? '' : ' · Tempo desconectada: ' + duration(entry.duration_ms));
    row.append(heading, details);
    return row;
  });
  if (!rows.length) {
    const empty = document.createElement('li');
    empty.textContent = 'Nenhum evento de sistema para a seleção.';
    rows.push(empty);
  }
  get('system-history').replaceChildren(...rows);
  updateSessionTimes();
}

function renderAccountFilter(select, hasEntries) {
  const filter = select.value;
  select.replaceChildren(new Option('Todas as contas', ''));
  current.active.forEach((open, index) => {
    if (open || hasEntries(index)) {
      const trainer = current.trainers[index];
      select.add(new Option('Conta ' + (index + 1) + (trainer ? ' · ' + trainer.name : ''), String(index)));
    }
  });
  select.value = [...select.options].some(option => option.value === filter) ? filter : '';
  select.disabled = select.options.length === 1;
}

let logFrame;

function scheduleLogRender() {
  if (logFrame != null || logs.hidden || current.in_tray || document.hidden) return;
  logFrame = requestAnimationFrame(() => {
    logFrame = undefined;
    if (logs.hidden || current.in_tray || document.hidden) return;
    if (!activityLog.hidden) {
      renderExtensionStatus();
      renderJournal();
    } else if (!systemLog.hidden) renderSystemLog();
    else for (const history of ['sales', 'purchases']) renderMarketHistory(history);
  });
}

function renderJournal() {
  if (document.hidden || current.in_tray || logs.hidden || activityLog.hidden) return;
  journalClear.disabled = !current.journal.length;
  renderAccountFilter(journalFilter, index => current.journal.some(item => item.account === index));
  const selected = journalFilter.value;
  const visible = current.journal.filter(item => selected === '' || item.account === Number(selected))
    .sort((left, right) => right.timestamp - left.timestamp);

  journal.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement('li');
    empty.textContent = 'Nenhuma atividade registrada para a seleção.';
    journal.append(empty);
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const item of visible) {
    const line = document.createElement('li');
    line.dataset.slot = item.account;
    const marker = document.createElement('strong');
    marker.textContent = {
      shiny_seen: 'Shiny avistado · captura pendente', shiny_captured: 'Shiny capturado', shiny_missed: 'Shiny não capturado',
      capture: 'Captura normal', outland_drop: 'Drop raro da Outland',
    }[item.event];
    marker.dataset.captured = ['shiny_captured', 'capture'].includes(item.event);
    marker.dataset.shiny = ['shiny_seen', 'shiny_captured', 'shiny_missed'].includes(item.event);
    const pokemon = [item.item ? item.item + (item.quantity > 1 ? ' ×' + item.quantity : '') : '',
      item.pokemon, item.level == null ? '' : 'NV ' + item.level.toLocaleString('pt-BR'),
      item.score == null ? '' : 'Nota ' + rating.format(item.score)].filter(Boolean).join(' · ');
    const meta = document.createElement('small');
    const identity = 'Conta ' + (item.account + 1) + ' · ' + item.trainer.name + ' · NV ' + item.trainer.level.toLocaleString('pt-BR');
    meta.textContent = [identity, item.map ? 'Mapa ' + item.map : 'Mapa indisponível',
      item.hunt && 'Hunt ' + item.hunt].filter(Boolean).join(' · ');
    const heading = document.createElement('div');
    heading.className = 'journal-entry';
    const encounter = document.createElement('span');
    encounter.className = 'journal-encounter';
    if (typeof item.visual === 'string') {
      const source = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(item.visual) ? item.visual
        : /^\/(?:assets|img)\//.test(item.visual) ? 'https://pokeidle.io' + item.visual : undefined;
      if (source) {
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.addEventListener('error', () => image.remove(), {once: true});
        image.src = source;
        encounter.append(image);
      }
    }
    encounter.append(marker, document.createTextNode(pokemon));
    const recordedAt = document.createElement('time');
    const when = new Date(item.timestamp);
    recordedAt.dateTime = when.toISOString();
    recordedAt.textContent = date.format(when) + ' · ' + time.format(when);
    heading.append(encounter, recordedAt);
    line.append(heading, meta);
    fragment.append(line);
  }
  journal.append(fragment);
}

const historyPortraits = new Map();
let historyPortraitRequest;
let historyPortraitSequence = 4_000_000;

function finishHistoryPortraits(task, portraits = []) {
  if (historyPortraitRequest !== task) return;
  clearTimeout(task.timeout);
  historyPortraitRequest = undefined;
  for (const id of task.ids) {
    const source = portraits.find(portrait => portrait.id === id)?.portrait;
    const icon = typeof source === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(source) ? source : undefined;
    if (historyPortraits.size >= 1024 && !historyPortraits.has(id)) {
      historyPortraits.delete(historyPortraits.keys().next().value);
    }
    historyPortraits.set(id, {icon, retryAt: Date.now() + 60_000});
  }
  renderMarketHistory('sales');
  renderMarketHistory('purchases');
}

function loadHistoryPortraits(entries) {
  if (historyPortraitRequest) return;
  const index = current.active.findIndex((active, slot) => active && current.trainers[slot]);
  if (index < 0) return;
  const ids = [...new Set(entries.map(item => item.look).filter(look => Number.isInteger(look) && look > 0))]
    .filter(id => {
      const cached = historyPortraits.get(id);
      return !cached?.icon && Date.now() >= (cached?.retryAt ?? 0);
    }).slice(0, 8);
  if (!ids.length) return;
  const task = {id: ++historyPortraitSequence, index, ids};
  historyPortraitRequest = task;
  task.timeout = setTimeout(() => finishHistoryPortraits(task), 6500);
  void invoke('request_pokemon_market', {index, requestId: task.id, cancel: false, portraitIds: ids, byLook: true})
    .catch(() => finishHistoryPortraits(task));
}

function renderMarketHistory(history) {
  if (document.hidden || current.in_tray || logs.hidden || get(`${history}-log`).hidden) return;
  const filter = get(`${history}-filter`);
  renderAccountFilter(filter, index => current[history][index].length > 0);
  const selected = filter.value;
  const matchesAccount = index => selected === '' || index === Number(selected);
  get(`${history}-refresh`).disabled = !current.trainers.some((trainer, index) => trainer && matchesAccount(index));
  const entries = current[history].flatMap((items, account) => matchesAccount(account)
    ? items.map(item => ({...item, account})) : []).sort((a, b) => b.timestamp - a.timestamp);
  const rows = entries.map(item => {
    const row = document.createElement('li');
    row.dataset.slot = item.account;
    const heading = document.createElement('div');
    heading.className = 'journal-entry';
    const title = document.createElement('strong');
    title.className = 'journal-encounter';
    const itemIcon = item.icon ?? current.sessions[item.account]?.assistant?.targets?.find(target => target.id === item.item_id)?.icon;
    const icon = historyPortraits.get(item.look)?.icon ?? (typeof itemIcon === 'string' && /^\/(?:assets|img)\//.test(itemIcon)
      ? 'https://pokeidle.io' + itemIcon : undefined);
    if (icon) {
      const image = document.createElement('img');
      image.src = icon;
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.addEventListener('error', () => image.remove(), {once: true});
      title.append(image);
    }
    const score = Number.isFinite(item.score) ? 'Nota ' + item.score.toLocaleString('pt-BR', {maximumFractionDigits: 3})
      : item.pokemon_id || item.species_id || item.look ? 'Nota —' : '';
    title.append([item.shiny && 'Shiny', item.item, item.level == null ? '' : 'NV ' + item.level.toLocaleString('pt-BR'), score]
      .filter(Boolean).join(' · '));
    const when = new Date(item.timestamp);
    const timestamp = document.createElement('time');
    timestamp.dateTime = when.toISOString();
    timestamp.textContent = date.format(when) + ' · ' + time.format(when);
    heading.append(title, timestamp);
    const details = document.createElement('small');
    details.textContent = item.price.toLocaleString('pt-BR') + (item.currency === 'gems' ? ' Gemas' : ' Coins')
      + ' · Conta ' + (item.account + 1) + ' · ' + item.trainer;
    row.append(heading, details);
    return row;
  });
  if (!rows.length) {
    const empty = document.createElement('li');
    empty.textContent = history === 'purchases' ? 'Nenhuma compra sincronizada para a seleção.'
      : 'Nenhuma venda sincronizada para a seleção.';
    rows.push(empty);
  }
  get(`${history}-history`).replaceChildren(...rows);
  loadHistoryPortraits(entries);
}

function render() {
  const {selected, active, cockpit} = current;
  renderMode();
  navigation.replaceChildren();
  actions.hidden = selected === null;
  settings.hidden = selected !== null || page !== 'settings';
  logs.hidden = selected !== null || page !== 'logs';
  const marketWasHidden = market.hidden;
  const hideMarket = selected !== null || page !== 'market';
  if (!marketWasHidden && hideMarket) marketScroll = window.scrollY;
  market.hidden = hideMarket;
  if (selected !== null) {
    get('hunt').hidden = !current.accounts[selected].hunt;
    get('rotom').hidden = !current.accounts[selected].rotom;
    get('game').setAttribute('aria-current', cockpit ? 'false' : 'page');
    get('rotom').setAttribute('aria-current', cockpit ? 'page' : 'false');
  }
  accounts.replaceChildren();
  get('shared-usage').hidden = true;
  measure.disabled = !active.some(Boolean);
  get('session-summary').textContent = active.filter(Boolean).length + ' de 4 sessões abertas';
  current.accounts.forEach((account, index) => {
    const tab = button('', () => open(index));
    tab.className = 'account-tab';
    tab.dataset.slot = tab.dataset.account = index;
    tab.dataset.active = active[index];
    tab.setAttribute('aria-current', selected === index ? 'page' : 'false');
    for (const [className, text] of [['nav-dot', ''], ['tab-number', index + 1], ['tab-title', '']]) {
      const element = document.createElement('span');
      element.className = className;
      element.textContent = text;
      if (className !== 'tab-title') element.setAttribute('aria-hidden', 'true');
      tab.append(element);
    }
    navigation.append(tab);
    if (!settings.hidden) {
      const card = get('account-template').content.firstElementChild.cloneNode(true);
      card.dataset.slot = index;
      card.querySelector('.trainer').dataset.trainer = index;
      card.querySelector('h3').textContent = 'Conta ' + (index + 1);
      const state = card.querySelector('.session-state');
      state.textContent = active[index] ? 'Em segundo plano' : 'Encerrada';
      state.dataset.active = active[index];
      card.elements.hunt.checked = account.hunt;
      card.elements.rotom.checked = account.rotom;
      card.elements.shared.checked = account.shared;
      const options = card.querySelector('fieldset');
      options.disabled = busy || active[index];
      options.addEventListener('change', event => saveAccount(index, card, event.target));
      const openButton = card.querySelector('.open');
      openButton.textContent = active[index] ? 'Mostrar conta' : 'Abrir conta';
      openButton.addEventListener('click', () => open(index));
      const reloadButton = card.querySelector('.reload');
      reloadButton.hidden = !active[index];
      reloadButton.addEventListener('click', () => reload(index, reloadButton));
      const closeButton = card.querySelector('.close');
      closeButton.hidden = !active[index];
      closeButton.addEventListener('click', () => close(index));
      accounts.append(card);
    }
    renderTrainer(index);
    renderSession(index);
  });
  for (const [key, label] of [['settings', 'Configurações'], ['market', 'Mercado'], ['logs', 'Logs']]) {
    const tab = button(label, () => openPage(key));
    tab.className = 'utility ' + key + '-tab';
    tab.setAttribute('aria-current', selected === null && page === key ? 'page' : 'false');
    navigation.append(tab);
  }
  if (!logs.hidden) logTabs.find(([, panel]) => !panel.hidden)?.[2]();
  syncMarketPanel();
  if (marketWasHidden && !hideMarket) window.scrollTo(0, marketScroll);
  syncSessionClock();
}

function renderMode() {
  const mode = get('mode');
  mode.hidden = current.selected === null;
  if (mode.hidden) return;
  const {ultra, economy, optimized} = current.sessions[current.selected];
  const modes = [ultra ? 'Ultra Economia' : economy && 'Economia', optimized && 'Otimizado'].filter(Boolean);
  mode.textContent = modes.join(' + ') || 'Modo padrão';
  mode.dataset.economy = ultra || economy || optimized;
}

measure.addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  measure.disabled = true;
  notice('Medindo o consumo das contas…');
  try {
    const {accounts: samples, shared} = await invoke('account_usage');
    const formatUsage = sample => {
      const gpu = sample.gpu_percent == null ? 'GPU indisponível' : 'GPU ' + decimal.format(sample.gpu_percent) + '%';
      const privateRam = sample.private_ram_mib == null ? ''
        : ' · RAM privada ' + sample.private_ram_mib.toLocaleString('pt-BR') + ' MiB';
      return 'CPU ' + decimal.format(sample.cpu_percent) + '% · RAM '
        + sample.ram_mib.toLocaleString('pt-BR') + ' MiB' + privateRam + ' · ' + gpu;
    };
    const total = get('shared-usage');
    total.hidden = !shared;
    if (shared) {
      const slots = current.accounts.flatMap((account, index) => account.shared && current.active[index] ? [index + 1] : []);
      total.textContent = 'WebView2 compartilhado (contas ' + slots.join(', ') + ') · ' + formatUsage(shared);
    }
    accounts.querySelectorAll('.usage').forEach((element, index) => {
      const sample = samples[index];
      element.hidden = !sample;
      if (!sample) return;
      element.textContent = formatUsage(sample);
    });
    notice('');
  } catch (error) {
    notice(String(error), true);
  } finally {
    setBusy(false);
    measure.disabled = !current.active.some(Boolean);
  }
});
get('close-active').addEventListener('click', () => {
  if (current.selected !== null) close(current.selected);
});
actions.addEventListener('click', event => {
  const control = event.target.closest('[data-tool]');
  if (!control || !current) return;
  const tool = control.dataset.tool;
  if (tool === 'reload') reload(current.selected, control);
  else run(() => invoke('account_tool', {tool}));
});
journalFilter.addEventListener('change', () => { if (current) renderJournal(); });
const logTabs = [
  [get('activity-tab'), activityLog, () => { renderExtensionStatus(); renderJournal(); }],
  ...['sales', 'purchases'].map(history => [get(`${history}-tab`), get(`${history}-log`), () => renderMarketHistory(history)]),
  [get('system-tab'), systemLog, renderSystemLog],
];
for (const [tab, , redraw] of logTabs) {
  tab.addEventListener('click', () => {
    if (!current) return;
    for (const [button, panel] of logTabs) {
      panel.hidden = button !== tab;
      button.setAttribute('aria-pressed', String(button === tab));
    }
    redraw();
    syncSessionClock();
  });
}
for (const [history, label] of [['sales', 'vendas'], ['purchases', 'compras']]) {
  const filter = get(`${history}-filter`);
  filter.addEventListener('change', () => renderMarketHistory(history));
  get(`${history}-refresh`).addEventListener('click', async () => {
    const index = filter.value === '' ? null : Number(filter.value);
    try {
      const requested = await invoke('refresh_market_history', {index, history});
      notice(requested ? `Consulta de ${label} enviada.` : `Abra uma conta conectada para consultar as ${label}.`, !requested);
    } catch (error) {
      notice(String(error), true);
    }
  });
}
systemFilter.addEventListener('change', renderSystemLog);
function confirmClearLog(command, message) {
  if (busy) return;
  clearLogCommand = command;
  logConfirmMessage.textContent = message;
  logConfirm.returnValue = '';
  logConfirm.showModal();
}
journalClear.addEventListener('click', () => {
  confirmClearLog('clear_journal', 'Apagar o histórico de atividade de todas as contas?');
});
systemClear.addEventListener('click', () => {
  confirmClearLog('clear_system_log', 'Apagar o histórico de sistema de todas as contas?');
});
logConfirm.addEventListener('close', async () => {
  if (logConfirm.returnValue !== 'clear' || busy) return;
  const command = clearLogCommand;
  if (command === 'clear_system_log') pendingSystemUpdates = [];
  await run(() => invoke(command), {success: 'Histórico apagado.'});
  if (command === 'clear_system_log') {
    const updates = pendingSystemUpdates;
    pendingSystemUpdates = undefined;
    updates.forEach(applySystemUpdate);
  }
});
events.listen('deck-trainer', ({payload: [index, trainer]}) => {
  if (!current) return;
  current.trainers[index] = trainer;
  assistantPanel?.updateAccount(index, current.sessions[index].assistant, current);
  if (!market.hidden) syncMarketPanel();
  if (current.in_tray || document.hidden) return;
  renderTrainer(index);
  renderSession(index);
  if (!logs.hidden) {
    renderExtensionStatus();
    renderJournal();
    renderMarketHistory('sales');
    renderMarketHistory('purchases');
  }
});
events.listen('deck-session', ({payload: [index, session]}) => {
  if (!current) return;
  current.sessions[index] = {...session, assistant: current.sessions[index].assistant};
  if (current.in_tray || document.hidden) return;
  renderGlobalEvent();
  renderSeasonalDay();
  renderSession(index);
  if (current.selected === index) renderMode();
  if (!logs.hidden) renderExtensionStatus();
});
events.listen('deck-log', ({payload}) => {
  if (!current) return;
  current.journal = [payload, ...current.journal].slice(0, 120);
  if (!logs.hidden) scheduleLogRender();
});
events.listen('deck-assistant-session', ({payload: [index, snapshot]}) => {
  if (!current || current.trainers[index]?.name !== snapshot?.trainer) return;
  const first = !current.sessions[index].assistant;
  current.sessions[index].assistant = snapshot;
  assistantPanel?.updateAccount(index, snapshot, current);
  if (!logs.hidden && !systemLog.hidden) scheduleLogRender();
  if (first) syncAssistantHistory(index);
});
events.listen('deck-assistant-history', ({payload: [index, history, trainer, rows]}) => {
  assistantPanel?.ingest(index, trainer, rows, history);
});
events.listen('deck-market-history', ({payload: [history, index, entries]}) => {
  if (!current) return;
  current[history][index] = entries;
  if (history === 'purchases') marketPanel?.refreshPurchases(index);
  scheduleLogRender();
});
events.listen('deck-pokemon-market', ({payload: [index, reply]}) => {
  const task = historyPortraitRequest;
  if (task?.id === reply.requestId && task.index === index) finishHistoryPortraits(task, reply.portraits);
});
function applySystemUpdate([index, connection, entry, generation]) {
  if (!current || generation !== current.system_log_generation) return;
  current.connections[index] = connection;
  assistantPanel?.updateAccount(index, current.sessions[index].assistant, current);
  renderGlobalEvent();
  renderSeasonalDay();
  if (!current.system_log.some(prior => prior.account === entry.account && prior.kind === entry.kind
      && prior.timestamp === entry.timestamp)) {
    current.system_log = [entry, ...current.system_log].slice(0, 200);
  }
  renderTrainer(index);
  if (!market.hidden) syncMarketPanel();
  if (!logs.hidden && !systemLog.hidden) renderSystemLog();
}
events.listen('deck-system', ({payload}) => {
  if (pendingSystemUpdates) pendingSystemUpdates.push(payload);
  else applySystemUpdate(payload);
});
events.listen('deck-tray', ({payload}) => {
  if (!current) return;
  current.in_tray = payload;
  if (!payload) {
    for (let index = 0; index < current.sessions.length; index++) {
      renderTrainer(index);
      renderSession(index);
    }
    renderMode();
    scheduleLogRender();
  }
  syncMarketPanel();
  syncSessionClock();
});
document.addEventListener('visibilitychange', () => {
  if (current) syncMarketPanel();
  if (current && !logs.hidden && !document.hidden) {
    renderJournal();
    renderMarketHistory('sales');
    renderMarketHistory('purchases');
  }
  syncSessionClock();
});
async function startDeck() {
  const startup = get('deck-startup');
  const startupMessage = get('deck-startup-message');
  const retry = get('deck-startup-retry');
  retry.hidden = true;
  startupMessage.textContent = 'Inicializando o Deck…';
  if (await run(() => invoke('get_deck'))) {
    startup.hidden = true;
    document.body.classList.remove('deck-starting');
    if (localStorage.getItem('idledeck.market-assistant.used')) void syncAssistant().catch(() => {});
  } else {
    startupMessage.textContent = 'Não foi possível abrir o painel. ' + status.textContent;
    retry.hidden = false;
  }
}

get('deck-startup-retry').addEventListener('click', startDeck);
void startDeck();
