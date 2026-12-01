(() => {
  'use strict';
  if (typeof globalThis.idleDeckCatchRequest !== 'function') return;
  const root = document.documentElement;
  let host;
  let syncPolling;

  function show(visible) {
    host.hidden = !visible;
    if (host.hasAttribute('popover')) {
      if (visible && !host.matches(':popover-open')) host.showPopover();
      if (!visible && host.matches(':popover-open')) host.hidePopover();
    }
    syncPolling?.();
  }

  function syncPanel() {
    const visible = root.hasAttribute('data-idledeck-pokecatch');
    if (host) { show(visible); return; }
    if (!visible) return;
    host = document.createElement('aside');
    host.style.cssText = 'position:fixed;inset:12px 12px auto auto;margin:0;padding:0;border:0;background:transparent;z-index:2147483000;';
    if (typeof host.showPopover === 'function') host.setAttribute('popover', 'manual');
    const shadow = host.attachShadow({mode: 'closed'});
    const style = document.createElement('style');
    style.textContent = ".catch-panel {\n  color-scheme: dark;\n  font: 15px/1.5 system-ui, sans-serif;\n  background: #171820;\n  color: #eef2f8;\n}\nbody { margin: 0; }\nbody.popup { width: 340px; }\nmain { padding: 20px; max-width: 680px; margin: auto; }\n.identity { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }\nh1 { margin: 0; font-size: 1.4rem; }\n.capture-mark { flex: none; }\nh2 { margin: 20px 0 10px; font-size: 1.1rem; }\np { margin: 8px 0 14px; }\n.muted, small { color: #b2bece; }\n#progress { white-space: pre-line; }\n#region-progress { width: 100%; height: 10px; accent-color: #ffc776; }\n#session-details:not([hidden]) {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  gap: 8px;\n  margin: 12px 0;\n}\n#session-details > div { background: #252633; border-radius: 8px; padding: 8px 10px; }\n#session-details dt { color: #b2bece; font-size: .78rem; }\n#session-details dd { margin: 1px 0 0; font-weight: 650; font-variant-numeric: tabular-nums; }\n#session-details .session-row:not([hidden]) { display: flex; align-items: baseline; gap: 6px; }\n#trainer-identity { overflow-wrap: anywhere; }\n#trainer-level-detail { flex: none; }\n#session-details .session-clock { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }\n.status {\n  background: #252633;\n  border: 1px solid #464759;\n  border-radius: 8px;\n  padding: 12px;\n  min-height: 45px;\n  overflow-wrap: anywhere;\n}\n.status p { margin: 0; }\n#hunt-context { margin-top: 6px; white-space: pre-line; }\n.status[data-state=\"complete\"] { border-color: #6ba786; }\n.controls { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }\n.controls .primary { grid-column: 1 / -1; }\nbutton {\n  font: inherit;\n  border-radius: 6px;\n  border: 1px solid #5e6175;\n  background: #303242;\n  color: inherit;\n  min-height: 44px;\n  padding: 7px 10px;\n  cursor: pointer;\n}\nbutton.primary { background: #ffc776; color: #302114; border-color: #ffc776; font-weight: 650; }\nbutton:disabled { opacity: .5; cursor: default; }\n\n:focus-visible { outline: 2px solid #ff9b95; outline-offset: 3px; }\n\n:host { all: initial; } :host([hidden]) { display: none !important; } .catch-panel { width: min(330px, 90vw); max-height: 80vh; overflow: auto; border: 1px solid #464759; border-radius: 12px; box-shadow: 0 4px 12px #0007; } .identity h1 { font-size: 1.1rem; }";
    const panel = document.createElement('main');
    panel.className = 'catch-panel';
    panel.innerHTML = "\n    <header class=\"identity\">\n      \n      <h1>PokeCatch [SEMANAL]</h1>\n    </header>\n    <p id=\"progress\" class=\"muted\" hidden></p>\n    <progress id=\"region-progress\" aria-label=\"Espécies confirmadas na região da fila\" hidden></progress>\n    <dl id=\"session-details\" hidden>\n      <div id=\"session-trainer\" class=\"session-row\" hidden>\n        <dt id=\"trainer-identity\" hidden><span id=\"trainer-name\"></span> <span id=\"trainer-arrow\" aria-hidden=\"true\" hidden>→</span></dt>\n        <dd id=\"trainer-level-detail\" hidden>NV: <span id=\"trainer-level\"></span></dd>\n      </div>\n      <div class=\"session-row\">\n        <dt>Capturas na sessão:</dt>\n        <dd id=\"session-captures\">0</dd>\n      </div>\n      <div class=\"session-clock\"><dt>Tempo de sessão</dt><dd id=\"session-time\">00:00:00</dd></div>\n    </dl>\n    <div id=\"status\" class=\"status\" role=\"status\">\n      <p id=\"status-message\"></p>\n      <p id=\"hunt-context\" class=\"muted\" hidden></p>\n    </div>\n    <div class=\"controls\">\n      <button id=\"start\" class=\"primary\" type=\"button\" disabled>Começar progresso</button>\n      <button id=\"stop\" type=\"button\" disabled>Parar progresso</button>\n      <button id=\"refresh\" type=\"button\" disabled>Recarregar sessão</button>\n    </div>\n  ";
    const goalLabel = document.createElement('label');
    goalLabel.textContent = 'Meta semanal desta sessão ';
    const goalInput = document.createElement('input');
    goalInput.type = 'number';
    goalInput.min = '1';
    goalInput.step = '1';
    goalInput.placeholder = 'Sem limite';
    goalInput.style.width = '8em';
    const goalHint = document.createElement('small');
    goalHint.id = 'weekly-goal-range';
    goalHint.style.display = 'block';
    goalInput.setAttribute('aria-describedby', goalHint.id);
    goalLabel.append(goalInput, goalHint);
    panel.querySelector('.controls').before(goalLabel);
    shadow.append(style, panel);
    root.append(host);
    show(true);
    (function setupPanel() {
'use strict';

const el = id => shadow.getElementById(id);

function sessionDuration(startedAt, endedAt) {
  const seconds = Number.isFinite(startedAt) ? Math.max(0, Math.floor(((endedAt ?? Date.now()) - startedAt) / 1000)) : 0;
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

async function initialize() {
  const show = message => { el('status-message').textContent = message; };
  let reading = false;
  let commandPending = false;
  let commandVersion = 0;
  let previousTrainer;
  let wasRunning = false;
  function render(response) {
    const message = response?.error ?? response?.message ?? 'Recarregue a aba para conectar a extensão.';
    if (el('status-message').textContent !== message) show(message);
    el('status').dataset.state = response?.completed ? 'complete' : '';
    let huntContext = '';
    if (response?.hunt) {
      huntContext = `Hunt atual: ${response.hunt}`;
      if (Number.isSafeInteger(response.pokemonLevel)) {
        huntContext += ` · Nv. ${response.pokemonLevel.toLocaleString('pt-BR')}`;
      } else if (Number.isSafeInteger(response.huntLevel)) {
        huntContext += ` · Nv. da hunt ${response.huntLevel.toLocaleString('pt-BR')}`;
      }
      if (response.huntRegion) huntContext += `\nMapa: ${response.huntRegion}`;
    }
    const hunt = el('hunt-context');
    if (hunt.textContent !== huntContext) hunt.textContent = huntContext;
    hunt.hidden = !huntContext;
    el('session-details').hidden = !response;
    const trainerName = response?.trainerName;
    const trainerLevel = response?.trainerLevel;
    const hasTrainerLevel = Number.isSafeInteger(trainerLevel);
    el('session-trainer').hidden = !trainerName && !hasTrainerLevel;
    el('trainer-identity').hidden = !trainerName;
    el('trainer-name').textContent = trainerName ?? '';
    el('trainer-arrow').hidden = !hasTrainerLevel;
    el('trainer-level-detail').hidden = !hasTrainerLevel;
    el('trainer-level').textContent = hasTrainerLevel ? trainerLevel.toLocaleString('pt-BR') : '';
    el('session-captures').textContent = (response?.sessionCaptures ?? 0).toLocaleString('pt-BR');
    el('session-time').textContent = sessionDuration(response?.sessionStartedAt, response?.sessionEndedAt);
    if (response && ((previousTrainer && response.trainerName !== previousTrainer) ||
        (wasRunning && !response.running && !response.checking))) goalInput.value = '';
    if (response) {
      wasRunning = Boolean(response.running);
      previousTrainer = response.trainerName;
    }
    const known = Number.isSafeInteger(response?.caught) && Number.isSafeInteger(response?.pending);
    goalInput.disabled = !known || response.pending === 0 || Boolean(response.checking);
    if (known) {
      goalInput.min = String(response.caught + 1);
      goalInput.max = String(response.caught + response.pending);
    }
    goalHint.textContent = !known ? 'Aguardando o Top Catch.' : response.pending
      ? `Meta disponível: ${goalInput.min} a ${goalInput.max} espécies.`
      : 'Todas as espécies liberadas já estão confirmadas.';
    const stopping = Boolean(response?.stopping);
    const busy = response?.checking || response?.running;
    el('start').disabled = !response?.ready || busy;
    el('stop').disabled = !busy || stopping;
    el('refresh').disabled = !response || Boolean(response.checking) || stopping;
    el('stop').textContent = stopping ? 'Parando…' : 'Parar progresso';
    const details = [];
    if (response?.week) details.push(`${response.week} · ${response.caught} no Top Catch`);
    const bar = el('region-progress');
    bar.hidden = !response?.region || !response.regionTotal;
    if (!bar.hidden) {
      const remaining = response.regionRemaining;
      details.push(`${response.region} · ${remaining} de ${response.regionTotal} espécies ainda pendentes`);
      bar.max = response.regionTotal;
      bar.value = response.regionTotal - remaining;
    }
    if (response?.regions != null) details.push(`${response.regions} regiões liberadas · ${response.pending} espécies pendentes`);
    const progress = details.join('\n');
    if (el('progress').textContent !== progress) el('progress').textContent = progress;
    el('progress').hidden = !progress;
  }
  async function send(action) {
    if (['start', 'goal'].includes(action) && !goalInput.reportValidity()) return;
    const goal = goalInput.value === '' ? null : goalInput.valueAsNumber;
    const poll = action === 'status';
    if (commandPending || (poll && reading)) return;
    if (poll) {
      reading = true;
    } else {
      commandPending = true;
      commandVersion++;
      el('start').disabled = true;
      el('stop').disabled = true;
      el('refresh').disabled = true;
    }
    const version = commandVersion;
    try {
      const response = await new Promise(resolve => globalThis.idleDeckCatchRequest({action, goal}, resolve));
      if (version === commandVersion) render(response);
    } catch {
      if (version === commandVersion) render(null);
    } finally {
      if (poll) reading = false;
      else commandPending = false;
    }
  }

  goalInput.addEventListener('change', () => {
    if (wasRunning && goalInput.reportValidity()) {
      const goal = goalInput.value === '' ? null : goalInput.valueAsNumber;
      globalThis.idleDeckCatchRequest({action: 'goal', goal}, response => {
        if (response.error) show(response.error);
        else render(response);
      });
    }
  });
  for (const action of ['start', 'stop', 'refresh']) el(action).addEventListener('click', () => send(action));
  await send('inspect');
  let pollTimer;
  syncPolling = () => {
    if (host.hidden || document.hidden) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    } else if (pollTimer == null) {
      send('status');
      pollTimer = setInterval(() => send('status'), 1000);
    }
  };
  document.addEventListener('visibilitychange', syncPolling);
  syncPolling();
}

initialize().catch(error => { el('status-message').textContent = error.message; });

    })();
  }

  const observer = new MutationObserver(syncPanel);
  observer.observe(root, {attributes: true, attributeFilter: ['data-idledeck-pokecatch']});
  syncPanel();
})();
