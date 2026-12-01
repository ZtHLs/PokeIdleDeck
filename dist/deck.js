'use strict';

const {core: {invoke}, event: events} = window.__TAURI__;
const get = id => document.getElementById(id);
const navigation = get('navigation');
const actions = get('actions');
const settings = get('settings');
const logs = get('logs');
const accounts = get('accounts');
const status = get('status');
const journal = get('journal');
const journalFilter = get('journal-filter');
const measure = get('measure');
const decimal = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 1});
const date = new Intl.DateTimeFormat('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric'});
const time = new Intl.DateTimeFormat('pt-BR', {hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'});
let current;
let page = 'settings';
let busy = false;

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

async function run(command, args = {}, {pending = '', success = '', nextPage = page} = {}) {
  if (busy) return;
  busy = true;
  document.body.setAttribute('aria-busy', 'true');
  notice(pending);
  try {
    current = await invoke(command, args);
    page = nextPage;
    render();
    notice(success);
  } catch (error) {
    notice(String(error), true);
  } finally {
    document.body.removeAttribute('aria-busy');
    busy = false;
  }
}

function open(index) {
  return run('select_account', {index}, {pending: current.active[index] ? '' : 'Abrindo sessão…'});
}

function openPage(name) {
  if (busy || (current.selected === null && page === name)) return;
  if (current.selected === null) {
    page = name;
    render();
  } else {
    run('select_account', {index: null}, {nextPage: name});
  }
}

function close(index) {
  run('close_account', {index}, {nextPage: 'settings'});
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
    element.textContent = trainer ? trainer.name + ' → NV: ' + trainer.level.toLocaleString('pt-BR')
      : current.active[index] ? 'Aguardando login' : '';
    element.hidden = !element.textContent;
  }
}

function renderJournal() {
  const filter = journalFilter.value;
  journalFilter.replaceChildren(new Option('Todas as contas ativas', ''));
  current.active.forEach((open, index) => {
    if (open) journalFilter.add(new Option(accountLabel(index), String(index)));
  });
  journalFilter.value = [...journalFilter.options].some(option => option.value === filter) ? filter : '';
  journalFilter.disabled = !current.active.some(Boolean);
  const selected = journalFilter.value;
  const visible = current.shinies.filter(item => current.active[item.account]
    && current.trainers[item.account]?.name === item.trainer.name
    && (selected === '' || item.account === Number(selected)));

  journal.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement('li');
    empty.textContent = current.active.some(Boolean) ? 'Nenhum shiny registrado nas contas selecionadas.' : 'Nenhuma sessão aberta.';
    journal.append(empty);
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const item of visible) {
    const line = document.createElement('li');
    line.dataset.slot = item.account;
    const marker = document.createElement('strong');
    marker.textContent = item.captured ? 'Capturado' : 'Avistado';
    marker.dataset.captured = item.captured;
    const pokemon = item.pokemon + (item.level == null ? '' : ' · NV ' + item.level.toLocaleString('pt-BR'));
    const meta = document.createElement('small');
    const identity = 'Conta ' + (item.account + 1) + ' · ' + item.trainer.name + ' · NV ' + item.trainer.level.toLocaleString('pt-BR');
    meta.textContent = [identity, item.hunt].filter(Boolean).join(' · ');
    const heading = document.createElement('div');
    heading.className = 'journal-entry';
    const encounter = document.createElement('span');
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

function renderResume() {
  const resume = current.resume;
  get('resume').hidden = !resume;
  if (resume) get('resume-identity').textContent = resume.name + ' · Conta ' + (resume.account + 1);
}

function render() {
  const {selected, active, cockpit, economy} = current;
  const mode = get('mode');
  mode.textContent = economy ? 'Economia automática' : 'Modo balanceado';
  mode.dataset.economy = economy;
  navigation.replaceChildren();
  actions.hidden = selected === null;
  settings.hidden = selected !== null || page !== 'settings';
  logs.hidden = selected !== null || page !== 'logs';
  if (selected !== null) {
    get('hunt').hidden = !current.accounts[selected].hunt;
    get('rotom').hidden = !current.accounts[selected].rotom;
    get('game').setAttribute('aria-current', cockpit ? 'false' : 'page');
    get('rotom').setAttribute('aria-current', cockpit ? 'page' : 'false');
  }
  accounts.replaceChildren();
  measure.disabled = !active.some(Boolean);
  renderResume();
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
      card.querySelector('fieldset').disabled = active[index];
      card.querySelector('[type=submit]').hidden = active[index];
      const openButton = card.querySelector('.open');
      openButton.textContent = active[index] ? 'Mostrar conta' : 'Abrir conta';
      openButton.addEventListener('click', () => open(index));
      const closeButton = card.querySelector('.close');
      closeButton.hidden = !active[index];
      closeButton.addEventListener('click', () => close(index));
      card.addEventListener('submit', event => {
        event.preventDefault();
        const {hunt, rotom} = card.elements;
        run('save_account', {index, account: {hunt: hunt.checked, rotom: rotom.checked}}, {
          pending: rotom.checked && !account.rotom ? 'Preparando Rotom Sniper…' : '',
          success: 'Extensões salvas.',
        });
      });
      accounts.append(card);
    }
    renderTrainer(index);
  });
  for (const [key, label] of [['settings', 'Configurações'], ['logs', 'Logs']]) {
    const tab = button(label, () => openPage(key));
    tab.className = 'utility ' + key + '-tab';
    tab.setAttribute('aria-current', selected === null && page === key ? 'page' : 'false');
    navigation.append(tab);
  }
  if (!logs.hidden) renderJournal();
}

measure.addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  measure.disabled = true;
  notice('Medindo o consumo das contas…');
  try {
    const samples = await invoke('account_usage');
    accounts.querySelectorAll('.usage').forEach((element, index) => {
      const sample = samples[index];
      element.hidden = !sample;
      if (!sample) return;
      const gpu = sample.gpu_percent == null ? 'GPU indisponível' : 'GPU ' + decimal.format(sample.gpu_percent) + '%';
      element.textContent = 'CPU ' + decimal.format(sample.cpu_percent) + '% · RAM '
        + sample.ram_mib.toLocaleString('pt-BR') + ' MiB · ' + gpu;
    });
    notice('');
  } catch (error) {
    notice(String(error), true);
  } finally {
    busy = false;
    measure.disabled = !current.active.some(Boolean);
  }
});
get('resume-action').addEventListener('click', () => {
  if (current?.resume) open(current.resume.account);
});
get('close-active').addEventListener('click', () => {
  if (current.selected !== null) close(current.selected);
});
actions.addEventListener('click', event => {
  const tool = event.target.closest('[data-tool]')?.dataset.tool;
  if (tool) run('account_tool', {tool});
});
journalFilter.addEventListener('change', () => { if (current) renderJournal(); });
events.listen('deck-trainer', ({payload: [index, trainer]}) => {
  if (!current) return;
  current.trainers[index] = trainer;
  renderTrainer(index);
  if (!logs.hidden) renderJournal();
});
events.listen('deck-resume', ({payload}) => {
  if (!current) return;
  current.resume = payload;
  renderResume();
});
events.listen('deck-shiny', ({payload}) => {
  if (!current) return;
  current.shinies = [payload, ...current.shinies].slice(0, 60);
  if (!logs.hidden) renderJournal();
});
run('get_deck');
