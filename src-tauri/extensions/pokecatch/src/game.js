'use strict';

(() => {
  if (!/^\/app\/?$/.test(location.pathname)) return;
  const {clean, key, number, planMap} = WeeklyCatch;
  const openPokedex = 'button[data-modal="pokedex"]';
  const catchBadge = `${openPokedex} .tc-selo`;
  const catchPing = '#tc-ping:not(.hidden) .tc-ping-txt small';
  const modal = '#modal:not(.hidden)';
  const pokedexPanel = '#dex-painel';
  const weeklyPanel = '#tc';
  const mapPanel = '#mapa-principal';
  const faintedRows = '#caidos-lista > .caido';
  const huntLabel = '#eco-painel[aria-hidden="false"] #eco-onde, #hud-hunt[data-poke-id]';
  const captureLog = /^(?:✨\s*shiny\s+)?(?:capturado|caught): (.+?) (?:nv|lv)\.?\s*([\d., ]+) \(q/;
  const listRows = '#ml-corpo .ml-linha[data-slug]';
  const regionTabs = '#f-regiao [data-regiao]';
  const availableRegions = `${regionTabs}:not(.mapa-area-travada):not(:disabled):not([aria-disabled="true"])`;
  const mapCacheMs = 120000;
  const fallbackCheckMs = 30000;
  const matchupsAttribute = 'data-idledeck-matchups';
  let matchupSnapshot;
  let matchupRanks;
  let job = null;
  let lastSession;
  let refreshQueued = false;
  let lastInspection = 0;
  let weekDeadline = 0;
  let sessionClock;
  let trainerSample;
  let sceneObserver;
  let wildLevelSample;
  const previousFaintedRows = new WeakSet();
  let status = {message: 'Verificando o jogo ao abrir o painel.', running: false};

  function ultraMode() {
    return document.documentElement.classList.contains('modo-ultra');
  }

  function visible(element) {
    return Boolean(element?.getClientRects().length && getComputedStyle(element).visibility === 'visible');
  }

  function nodes(spec, root = document) {
    const matches = [...root.querySelectorAll(spec)];
    return ultraMode() ? matches.filter(element => !element.closest('[hidden], .hidden')) : matches.filter(visible);
  }

  function one(spec, label, root) {
    const result = nodes(spec, root);
    if (result.length !== 1) throw new Error(`Esperava um elemento visível para ${label}; encontrei ${result.length}.`);
    return result[0];
  }

  function click(element) {
    if (element.closest('[aria-disabled="true"], [inert], :disabled')) {
      throw new Error('O controle do jogo está desativado.');
    }
    element.click();
  }

  function sleep(ms, signal) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, {once: true});
    });
  }

  class GameTimeout extends Error {}

  async function waitFor(read, signal, message, timeout = 6000, watchIds = []) {
    const deadline = Date.now() + timeout;
    const observer = watchIds.length ? watchGame(signal, watchIds) : null;
    let lastError;
    try {
      while (true) {
        signal.throwIfAborted();
        try {
          const value = read();
          if (value) return value;
        } catch (error) {
          lastError = error;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new GameTimeout(message, {cause: lastError});
        const delay = Math.min(250, remaining);
        if (observer) await observer.wait(delay);
        else await sleep(delay, signal);
      }
    } finally {
      observer?.close();
    }
  }

  async function clickWhenReady(selector, label, signal) {
    const element = await waitFor(() => {
      if (ultraMode() && selector.startsWith('button[data-modal=')) {
        return document.querySelector(`.menu-topo ${selector}`) ?? document.querySelector(selector);
      }
      return one(selector, label);
    }, signal, `O jogo não disponibilizou o controle para ${label}.`, 9000, ['modal-corpo']);
    signal.throwIfAborted();
    click(element);
  }

  function trainerLevel() {
    if (ultraMode()) return Number.MAX_SAFE_INTEGER;
    const value = number(document.querySelector('#tr-level')?.textContent);
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('Nível do treinador não identificado.');
    return value;
  }

  function liveAccount() {
    const account = clean(document.documentElement.getAttribute('data-idledeck-trainer')
      ?? document.querySelector('#tr-nick')?.textContent);
    return account && account !== '—' ? account : null;
  }

  function currentAccount() {
    const account = liveAccount();
    if (!account) throw new Error('Entre no jogo para consultar o Top Catch.');
    return account;
  }

  function rememberTrainerLevel(account, value, name) {
    if (!account || !Number.isSafeInteger(value) || value < 1) return;
    const previousName = trainerSample?.account === account ? trainerSample.name : undefined;
    trainerSample = {account, value, name: name || previousName};
  }

  function huntScope(account, {hunt, huntSlug}) {
    if (!account || !hunt) return null;
    const name = key(hunt);
    return {name, identity: JSON.stringify([account, huntSlug ?? name])};
  }

  function readWildLevel(node, huntName, fromLog) {
    if (node.nodeType !== Node.ELEMENT_NODE) return undefined;
    if (fromLog) {
      const text = key(node.textContent);
      const entry = text.match(captureLog)
        ?? text.match(/^(.+?)(?: (?:lutava no|fought at|peleaba en el))? (?:nv|lv)\.?\s*([\d., ]+) (?:e entrou na equipe|and joined your team|y entro al equipo|escapou e sumiu|broke free and fled|escapo y desaparecio)\b/);
      if (entry?.[1] === huntName) return number(entry[2]);
      return undefined;
    }
    if (previousFaintedRows.has(node)) return undefined;
    const label = node.querySelector('.caido-quem');
    const level = clean(label?.querySelector('b')?.textContent);
    if (!level || key(clean(label.textContent).slice(0, -level.length)) !== huntName) return undefined;
    return number(level.match(/^(?:nv|lv)\.?\s*([\d., ]+)$/i)?.[1]);
  }

  function rememberWildLevel(scope, level) {
    if (Number.isSafeInteger(level) && level > 0) wildLevelSample = {identity: scope.identity, level};
  }

  function observeScene() {
    if (sceneObserver) return;
    const log = document.getElementById('hud-log');
    const fainted = document.getElementById('caidos-lista');
    if (!log && !fainted) return;
    sceneObserver = new MutationObserver(records => {
      const account = liveAccount();
      const scope = huntScope(account, huntForPanel(account));
      const trainer = ultraMode() && trainerSample?.account === account ? trainerSample : null;
      const clock = sessionClock?.account === account && sessionClock.endedAt == null ? sessionClock : null;
      for (const record of records) {
        for (const node of record.addedNodes) {
          const fromLog = record.target === log;
          if (fromLog) {
            const text = key(node.textContent);
            if (clock && captureLog.test(text)) clock.captures++;
            const levelUp = trainer && text.match(/^voce subiu para o nivel (\d+)$/);
            if (levelUp) trainer.value = Number(levelUp[1]);
          }
          if (scope) rememberWildLevel(scope, readWildLevel(node, scope.name, fromLog));
        }
      }
    });
    if (log) sceneObserver.observe(log, {childList: true});
    if (fainted) sceneObserver.observe(fainted, {childList: true});
  }

  function wildLevelForPanel(account, hunt) {
    const scope = huntScope(account, hunt);
    if (!scope) return undefined;
    if (wildLevelSample?.identity !== scope.identity) {
      if (!ultraMode()) {
        for (const row of document.querySelectorAll(`#caidos:not(.hidden) ${faintedRows}`)) {
          rememberWildLevel(scope, readWildLevel(row, scope.name, false));
        }
      }
      if (wildLevelSample?.identity !== scope.identity) {
        let recentLevel;
        for (const row of document.getElementById('hud-log')?.children ?? []) {
          const arrival = key(row.textContent).match(/^(?:cacando em|hunting at|cazando en) (.+)$/);
          if (arrival) {
            if (arrival[1] === scope.name) rememberWildLevel(scope, recentLevel);
            break;
          }
          recentLevel ??= readWildLevel(row, scope.name, true);
        }
      }
    }
    return wildLevelSample?.identity === scope.identity ? wildLevelSample.level : undefined;
  }

  function levelForPanel(account) {
    if (!account) return undefined;
    if (!ultraMode()) rememberTrainerLevel(account, number(document.querySelector('#tr-level')?.textContent));
    return trainerSample?.account === account ? trainerSample.value : undefined;
  }

  async function readUltraLevel(account, signal, force) {
    if (!ultraMode() || (!force && trainerSample?.account === account)) return;
    const portrait = document.getElementById('tr-retrato');
    if (!portrait) return;
    await waitForPanel(signal);
    try {
      click(portrait);
      if (panelOpen('#pf-avatar')) {
        const nickname = document.querySelector(`${modal} .pf-nick`);
        const name = clean(Array.from(nickname?.childNodes ?? [])
          .filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join(''));
        rememberTrainerLevel(account, number(document.querySelector(`${modal} .pf-nivel b`)?.textContent), name);
      }
    } finally {
      closePanel('#pf-avatar');
    }
  }

  function sameAccount(account) {
    if (currentAccount() !== account) throw new Error('A conta ativa mudou.');
  }

  function panelOpen(selector) {
    return Boolean(document.querySelector(`${modal} ${selector}`));
  }

  function closePanel(selector) {
    if (panelOpen(selector)) click(one('#modal-fechar', 'fechar painel'));
  }

  function canOpenPanel(...panels) {
    if (document.querySelector('#confirmar:not(.hidden)')) return false;
    return ultraMode() || !document.querySelector(modal) || panels.some(panelOpen);
  }

  async function waitForPanel(signal, ...panels) {
    if (!canOpenPanel(...panels)) {
      const observer = watchGame(signal);
      try {
        status = {...status, message: 'Aguardando o painel do jogo ficar livre.'};
        while (!canOpenPanel(...panels)) await observer.wait(3000);
      } finally {
        observer.close();
      }
    }
    signal.throwIfAborted();
  }

  function nativeSnapshot(panel) {
    const all = panel.querySelector('#tc-gers [data-ger="0"]:not(.on)');
    const onlyNew = panel.querySelector('#tc-so-semana:checked');
    if (onlyNew || all) {
      click(onlyNew ?? all);
      return null;
    }
    if (panel.querySelector('.tc-heroi.apurando, #tc-msg .tc-carregando')) return null;
    const week = clean(panel.querySelector('.tc-datas > span')?.textContent);
    const count = number(panel.querySelector('#tc-n')?.dataset.n);
    const listCount = number(panel.querySelector('#tc-esp-conta')?.textContent ?? count);
    const cards = [...panel.querySelectorAll('#tc-grade:not([hidden]) .tc-card[data-chave]')];
    const entries = new Set(cards.map(card => card.dataset.chave));
    const caught = new Set(cards.map(card => key(card.querySelector('.dx-nome')?.textContent)));
    if (!week || !Number.isSafeInteger(count) || entries.has('') ||
        entries.size !== listCount || cards.length !== listCount || caught.has('')) {
      throw new Error('A lista semanal ainda não corresponde ao total da Pokédex.');
    }
    const caughtIds = new Set(cards.map(card => card.dataset.poke).filter(Boolean));
    return {week, count, caught, caughtIds, entries};
  }

  async function weekly(signal, previousWeek) {
    await waitForPanel(signal, pokedexPanel);
    const opened = !panelOpen(pokedexPanel);
    let fingerprint;
    try {
      if (!panelOpen(weeklyPanel)) {
        if (opened) await clickWhenReady(openPokedex, 'abrir Pokédex', signal);
        await clickWhenReady('#dex-abas [data-painel="topcatch"]', 'abrir Top Catch', signal);
      }
      return await waitFor(() => {
        const panel = one(weeklyPanel, 'painel semanal');
        const next = nativeSnapshot(panel);
        if (!next || next.week === previousWeek) {
          fingerprint = undefined;
          return null;
        }
        const current = JSON.stringify([next.week, next.count, ...next.entries]);
        if (current !== fingerprint) {
          fingerprint = current;
          return null;
        }
        return next;
      }, signal, previousWeek ? 'O Top Catch ainda não mostrou a nova semana.'
        : 'A lista semanal do Top Catch não terminou de carregar.', previousWeek ? 30000 : 15000, ['modal-corpo']);
    } finally {
      if (opened) closePanel(pokedexPanel);
    }
  }

  async function mapList(signal) {
    await waitForPanel(signal, mapPanel);
    if (!panelOpen(mapPanel)) await clickWhenReady('button[data-modal="mapa"]', 'abrir mapa', signal);
    const list = await waitFor(() => one('#mapa-modo [data-modo="lista"]', 'modo lista do mapa'), signal,
      'O Mapa não terminou de carregar o modo lista.', 9000, ['modal-corpo']);
    const unlocked = document.querySelector('#f-liberadas:not(:checked)');
    if (unlocked) click(unlocked);
    for (const id of ['#f-mapa', '#f-nivel-min', '#f-nivel-max']) {
      const input = document.querySelector(id);
      if (input?.value) {
        input.value = '';
        input.dispatchEvent(new Event('input', {bubbles: true}));
      }
    }
    for (const selector of ['#f-tipos button[data-elem=""]', '#f-captura button[data-captura=""]']) {
      const filter = document.querySelector(selector);
      if (filter?.getAttribute('aria-pressed') === 'false') click(filter);
    }
    const current = list.isConnected ? list : one('#mapa-modo [data-modo="lista"]', 'modo lista do mapa');
    if (current.getAttribute('aria-checked') !== 'true') click(current);
  }

  async function regionList(id, signal, label = id) {
    const selector = `${availableRegions}[data-regiao="${CSS.escape(id)}"]`;
    const tab = await waitFor(() => one(selector, 'região liberada'), signal,
      `O Mapa ainda não disponibilizou a região ${label}.`, 9000, ['modal-corpo']);
    if (tab.getAttribute('aria-selected') !== 'true') click(tab);
    return waitFor(() => {
      if (!panelOpen(mapPanel) || !document.querySelector(`${selector}[aria-selected="true"]`) || !document.querySelector('#ml-corpo')) return null;
      const rows = [...document.querySelectorAll(listRows)];
      const footer = document.querySelector('#mapa-rodape-txt')?.textContent;
      const count = Number(clean(footer).match(/^\d+/)?.[0]);
      return count === rows.length && (rows.length || document.querySelector('#ml-vazio:not([hidden])')) ? rows : null;
    }, signal, `A lista de hunts de ${label} não terminou de carregar.`, 10000, ['modal-corpo']);
  }

  async function discoverMap(signal) {
    try {
      await mapList(signal);
      const tabs = nodes(regionTabs);
      if (!tabs.length) throw new Error('Nenhuma região encontrada no mapa do jogo.');
      const regions = nodes(availableRegions).map(tab => ({
        id: tab.dataset.regiao,
        name: clean(tab.querySelector('.mapa-reg-nome')?.textContent).replace(/^✓\s*/, '')
      }));
      const hunts = [];
      let activeHunt;
      for (const region of regions) {
        signal.throwIfAborted();
        const rows = await regionList(region.id, signal, region.name);
        for (const row of rows) {
          const active = row.classList.contains('on');
          const unlocked = row.getAttribute('aria-disabled') === 'false' && !row.disabled && !row.classList.contains('travada');
          if (!active && !unlocked) continue;
          const name = clean(row.querySelector('.ml-nome')?.textContent);
          const minLevel = number(clean(row.querySelector('.ml-nv')?.textContent).match(/\d[\d., ]*$/)?.[0]);
          if (active) activeHunt = {name, minLevel, region: region.name, regionId: region.id, slug: row.dataset.slug};
          if (!unlocked) continue;
          if (!name || !Number.isSafeInteger(minLevel) || minLevel < 1) {
            throw new Error('Uma hunt liberada não apresentou nome e nível no mapa.');
          }
          const others = row.querySelector('.ml-outras')?.textContent.split(':').slice(1).join(':') ?? '';
          hunts.push({name, minLevel, region: region.name, regionId: region.id, slug: row.dataset.slug,
            species: [...new Set([name, ...others.split(',').map(clean).filter(Boolean)])]});
        }
        if (globalThis.scheduler?.yield) await scheduler.yield();
        else await sleep(30, signal);
      }
      return {hunts, regions: regions.length, activeHunt};
    } finally {
      closePanel(mapPanel);
    }
  }

  function currentHunt() {
    const hunt = document.querySelector(huntLabel);
    return clean(hunt?.textContent.split(' · ')[0]);
  }

  function huntForPanel(account) {
    if (!account) return {};
    const session = lastSession?.account === account ? lastSession : undefined;
    const [sceneName, ...details] = clean(document.querySelector(huntLabel)?.textContent).split(' · ');
    const ultra = ultraMode();
    const confirmedByMap = session?.huntSource === 'map';
    const hunt = ultra || (confirmedByMap && (status.running || !sceneName)) ? session?.hunt : sceneName;
    if (!hunt) return {};

    const name = key(hunt);
    const sameHunt = name === key(session?.hunt);
    const slug = sameHunt ? session?.huntSlug : undefined;
    const sameScene = name === key(sceneName);
    const inOutland = sameScene && details.some(detail => /^outland\b/.test(key(detail)));
    const map = session?.map;
    const matches = map?.hunts.filter(entry => key(entry.name) === name && (!inOutland || entry.regionId === 'outland'));
    const active = map?.activeHunt;
    const mapped = (slug && matches?.find(entry => entry.slug === slug))
      || (matches?.length === 1 ? matches[0] : undefined)
      || (name === key(active?.name) && (!inOutland || active.regionId === 'outland') ? active : undefined);
    const sceneLevel = sameScene ? details
      .map(detail => number(key(detail).match(/^(?:nivel|level|nv\.?|lv\.?)\s*([\d., ]+)$/)?.[1]))
      .find(level => Number.isSafeInteger(level) && level > 0) : undefined;
    const mapLevel = mapped?.minLevel;
    return {hunt, huntSlug: mapped?.slug ?? slug, huntRegion: mapped?.region ?? (sameHunt ? session?.huntRegion : undefined),
      huntLevel: sceneLevel ?? (Number.isSafeInteger(mapLevel) && mapLevel > 0 ? mapLevel : undefined)};
  }

  function inTarget(target) {
    return key(currentHunt()) === key(target.name);
  }

  function exitControl() {
    return document.querySelector('#eco-painel[aria-hidden="false"] #eco-ir-centro:not(.hidden), #hunt-saida:not(.hidden) #ir-centro');
  }

  async function waitForDeparture(session, retryAt, signal) {
    let clearSince;
    let combatUntil;
    while (true) {
      signal.throwIfAborted();
      const now = Date.now();
      if (now >= session.boundary) return false;
      const exit = exitControl();
      let message;
      if (exit?.disabled) {
        clearSince = undefined;
        const countdown = clean(exit.querySelector('#ir-centro-conta, #eco-ir-centro-conta')?.textContent).match(/^(\d+(?:[.,]\d+)?)\s*s$/i);
        combatUntil = countdown ? now + Math.ceil(Number(countdown[1].replace(',', '.')) * 1000) + 50 : undefined;
        message = countdown ? `Em combate · saída em ${countdown[1]} s.` : 'Aguardando o fim do combate.';
      } else {
        clearSince ??= now;
        const outOfCombatAt = exit || (ultraMode() && session.hunt) ? combatUntil ?? clearSince + 3000 : now;
        const remaining = Math.max(outOfCombatAt, retryAt) - now;
        if (remaining <= 0) return true;
        const seconds = Math.ceil(remaining / 1000);
        message = retryAt > outOfCombatAt
          ? `Aguardando liberação do jogo · nova tentativa em ${seconds} s.`
          : `Aguardando ${seconds} s fora de combate.`;
      }
      if (status.message !== message) status = {...status, message};
      const waitingOnRetry = retryAt - now > 3000;
      if (waitingOnRetry) clearSince = undefined;
      await sleep(waitingOnRetry ? 500 : 80, signal);
    }
  }

  function departureNotice(toast, previousText) {
    if (!toast || toast.firstChild === previousText || toast.classList.contains('hidden')) return null;
    const message = clean(toast.textContent);
    const match = key(message).match(/^(?:em combate|in combat|en combate|voce entrou numa area ha pouco|you just entered an area|acabas de entrar a un area)\s*[—-]\s*(?:espere|wait|espera)\s+(\d+(?:[.,]\d+)?)\s*s\b/);
    return match ? {retryAt: Date.now() + Math.ceil(Number(match[1].replace(',', '.')) * 1000)} : null;
  }

  async function tryTravel(session, target, signal) {
    try {
      await mapList(signal);
      const rows = await regionList(target.regionId, signal, target.region);
      const row = rows.find(entry => entry.dataset.slug === target.slug && entry.getAttribute('aria-disabled') === 'false');
      if (!row || target.minLevel > trainerLevel()) {
        throw new Error('A hunt saiu da lista de opções liberadas. Recarregue a sessão.');
      }
      const verifyByMap = ultraMode() || inTarget(target);
      if (row.classList.contains('on')) return {source: ultraMode() || !inTarget(target) ? 'map' : 'hud'};

      signal.throwIfAborted();
      sameAccount(session.account);
      if (Date.now() >= session.boundary || !row.isConnected || exitControl()?.disabled) return null;
      const toast = document.querySelector('#toast');
      const previousNotice = toast?.firstChild;
      for (const fainted of document.querySelectorAll(faintedRows)) previousFaintedRows.add(fainted);
      click(row);
      const mobile = nodes('#hunt-analyser .ha-cacar')[0];
      if (mobile) click(mobile);
      const result = await waitFor(() => {
        if (document.querySelector('#confirmar:not(.hidden)')) return {confirmation: true};
        if (!verifyByMap && !ultraMode() && inTarget(target)) return {source: 'hud'};
        if (panelOpen(mapPanel) && document.querySelector(`${listRows}.on[data-slug="${CSS.escape(target.slug)}"]`)) return {source: 'map'};
        if (!panelOpen(mapPanel)) return {accepted: true};
        return departureNotice(toast, previousNotice);
      }, signal, `O jogo ainda não confirmou o pedido de entrada em ${target.name}.`, 10000,
      ['modal-corpo', 'hud-hunt', 'eco-onde', 'toast']).catch(error => {
        if (!(error instanceof GameTimeout)) throw error;
        return null;
      });
      if (result?.confirmation) throw new Error('O jogo pediu confirmação para trocar de hunt.');
      if (result?.source || result?.retryAt) return result;
      if (result?.accepted && !verifyByMap && !ultraMode()) {
        try {
          await waitFor(() => inTarget(target) || ultraMode(), signal, 'O indicador da hunt ainda não atualizou.', 1800, ['hud-hunt', 'eco-onde']);
          if (!ultraMode()) return {source: 'hud'};
        } catch (error) {
          if (!(error instanceof GameTimeout)) throw error;
        }
      }
      status = {...status, message: `Conferindo no mapa a chegada em ${target.name}…`};
      closePanel(mapPanel);
      for (let check = 0; check < 3 && Date.now() < session.boundary; check++) {
        if (check) await sleep(1000, signal);
        await mapList(signal);
        const activeRows = await regionList(target.regionId, signal, target.region);
        if (activeRows.some(entry => entry.dataset.slug === target.slug && entry.classList.contains('on'))) return {source: 'map'};
        closePanel(mapPanel);
      }
      return null;
    } finally {
      if (!document.querySelector('#confirmar:not(.hidden)')) closePanel(mapPanel);
    }
  }

  async function travel(session, target, signal) {
    let retryAt = 0;
    let retryDelay = 3000;
    while (await waitForDeparture(session, retryAt, signal)) {
      sameAccount(session.account);
      let result;
      try {
        result = await tryTravel(session, target, signal);
      } catch (error) {
        if (!(error instanceof GameTimeout)) throw error;
      }
      if (result?.source) return result.source;
      retryAt = Math.max(result?.retryAt ?? 0, Date.now() + retryDelay);
      retryDelay = Math.min(retryDelay * 2, 60000);
    }
    return false;
  }

  function nextRollover(now = new Date()) {
    const sunday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - now.getUTCDay(), 3);
    return sunday > now.getTime() ? sunday : sunday + 7 * 86_400_000;
  }

  function queueFor(session) {
    const {caught, caughtIds} = session.progress;
    const snapshot = document.documentElement.getAttribute(matchupsAttribute);
    if (snapshot !== matchupSnapshot) {
      matchupSnapshot = snapshot;
      try { matchupRanks = JSON.parse(snapshot)?.ranks; }
      catch { matchupRanks = undefined; }
    }
    return planMap(session.map.hunts, session.currentLevel, caught, caughtIds, matchupRanks);
  }

  function updateStatus(session, queue, {running = false, message} = {}) {
    const {progress, map} = session;
    const {target} = queue;
    const completed = !running && !target;
    if (sessionClock) {
      if (sessionClock.account !== session.account || (sessionClock.week && sessionClock.week !== progress.week)) {
        sessionClock = undefined;
      } else {
        sessionClock.week = progress.week;
      }
    }
    status = {
      running,
      ready: !running && Boolean(target),
      completed,
      week: progress.week,
      caught: progress.count,
      regions: map.regions,
      region: target?.region,
      regionRemaining: queue.regionRemaining,
      regionTotal: queue.regionTotal,
      pending: queue.pending,
      message: message ?? (target
        ? `Próxima hunt: ${target.name} · Nv ${target.minLevel.toLocaleString('pt-BR')}.`
        : 'Hunts liberadas concluídas. Aguarde a próxima semana ou recarregue a sessão.')
    };
  }

  async function inspect(signal, {progress, force = false, account = currentAccount()} = {}) {
    sameAccount(account);
    const currentLevel = trainerLevel();
    const now = Date.now();
    const cached = !force && lastSession?.account === account ? lastSession : null;
    if (!progress && cached && now < cached.boundary && now - cached.checkedAt < 8000 &&
        !document.querySelector(catchBadge) && !panelOpen(weeklyPanel)) {
      progress = cached.progress;
    }
    progress ??= await weekly(signal);
    const checkedAt = progress === cached?.progress ? cached.checkedAt : Date.now();
    const boundary = nextRollover();
    const reusableMap = cached?.mapLevel === currentLevel && now - cached.mapAt < mapCacheMs;
    const map = reusableMap ? cached.map : await discoverMap(signal);
    await readUltraLevel(account, signal, force);
    if (document.documentElement.getAttribute(matchupsAttribute) === 'pending') {
      await waitFor(() => document.documentElement.getAttribute(matchupsAttribute) !== 'pending',
        signal, 'A classificação das hunts ainda não carregou.', 5000).catch(error => {
        if (!(error instanceof GameTimeout)) throw error;
      });
    }
    sameAccount(account);
    return {progress, map, boundary, account, currentLevel: trainerLevel(), checkedAt, mapLevel: currentLevel,
      hunt: reusableMap ? cached.hunt : map.activeHunt?.name,
      huntRegion: reusableMap ? cached.huntRegion : map.activeHunt?.region,
      huntSlug: reusableMap ? cached.huntSlug : map.activeHunt?.slug,
      huntSource: reusableMap ? cached.huntSource : undefined,
      mapAt: reusableMap ? cached.mapAt : Date.now(),
      mapCount: reusableMap ? cached.mapCount : progress.count};
  }

  function readCatchPing() {
    const element = document.querySelector(catchPing);
    const [name, total] = clean(element?.textContent).split(' · ');
    const count = number(total?.match(/^([\d., ]+)\s+(?:na semana|this week|en la semana)$/i)?.[1]);
    return element && {element, name: key(name), count};
  }

  function watchGame(signal, watchIds = []) {
    let resume;
    let observedPing;
    const observer = new MutationObserver(records => {
      if (records.every(record => record.target === document.body)) {
        if (!records.some(record => [...record.addedNodes].some(node => node.id === 'tc-ping'))) return;
        observePing();
      }
      resume?.();
    });
    function observePing() {
      const ping = document.getElementById('tc-ping');
      if (ping && ping !== observedPing) {
        observedPing = ping;
        observer.observe(ping, {childList: true});
      }
    }
    const dex = document.querySelector(openPokedex);
    if (dex) observer.observe(dex, {childList: true, characterData: true, subtree: true});
    for (const id of ['modal', 'confirmar']) {
      const panel = document.getElementById(id);
      if (panel) observer.observe(panel, {attributes: true, attributeFilter: ['class']});
    }
    for (const id of watchIds) {
      const element = document.getElementById(id);
      if (element) observer.observe(element, {subtree: true, childList: true, characterData: true,
        attributes: true, attributeFilter: ['hidden', 'aria-selected', 'data-n']});
    }
    observer.observe(document.body, {childList: true});
    observer.observe(document.documentElement, {attributes: true, attributeFilter: [matchupsAttribute]});
    observePing();
    return {
      wait(ms) {
        signal.throwIfAborted();
        return new Promise((resolve, reject) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', aborted);
            resume = undefined;
          };
          const aborted = () => { finish(); reject(signal.reason); };
          resume = () => { finish(); resolve(); };
          const timer = setTimeout(resume, ms);
          signal.addEventListener('abort', aborted, {once: true});
        });
      },
      close() { observer.disconnect(); }
    };
  }

  async function run(session, signal) {
    let weeklyRetryAt = 0;
    const check = () => {
      signal.throwIfAborted();
      sameAccount(session.account);
    };

    async function refresh(rollover) {
      const previous = session.progress;
      let next;
      try {
        next = await weekly(signal, rollover ? previous.week : undefined);
      } catch (error) {
        if (rollover || !(error instanceof GameTimeout)) throw error;
        check();
        weeklyRetryAt = Date.now() + 12000;
        return true;
      }
      check();
      weeklyRetryAt = 0;
      if (next.week !== previous.week) {
        const fresh = await inspect(signal, {progress: next});
        sameAccount(session.account);
        lastSession = fresh;
        weekDeadline = fresh.boundary;
        const queue = queueFor(fresh);
        updateStatus(fresh, queue, {message: queue.target ? 'Nova semana detectada. Fila recalculada.' : undefined});
        return false;
      }
      if (next.count >= previous.count) {
        session.progress = {...next, caught: new Set([...previous.caught, ...next.caught]),
          caughtIds: new Set([...previous.caughtIds, ...next.caughtIds])};
      }
      session.checkedAt = Date.now();
      return true;
    }

    const observer = watchGame(signal);
    const seenPings = new WeakSet();
    let pendingCount = 0;
    let activeSlug;
    try {
      while (true) {
        check();
        if (Date.now() >= session.boundary) {
          await refresh(true);
          return;
        }
        if (stopAtGoal(session)) return;
        session.currentLevel = trainerLevel();
        let queue = queueFor(session);
        if (!queue.target && (session.currentLevel !== session.mapLevel ||
            (ultraMode() && (session.mapCount !== session.progress.count || Date.now() - session.mapAt >= 10000)))) {
          session.map = await discoverMap(signal);
          check();
          session.mapLevel = session.currentLevel;
          session.mapAt = Date.now();
          session.mapCount = session.progress.count;
          queue = queueFor(session);
        }
        if (sessionClock?.goal > session.progress.count + queue.pending) {
          updateStatus(session, queue, {message: 'A meta ultrapassa as espécies liberadas. Escolha outra meta.'});
          return;
        }
        const target = queue.target;
        const selectedMatchups = matchupSnapshot;
        if (!target) {
          updateStatus(session, queue);
          return;
        }
        if (activeSlug !== target.slug || (session.huntSource === 'hud' && !ultraMode() && !inTarget(target))) {
          updateStatus(session, queue, {running: true, message: `Indo para ${target.name} · Nv ${target.minLevel.toLocaleString('pt-BR')}…`});
          const source = await travel(session, target, signal);
          if (!source) continue;
          check();
          activeSlug = target.slug;
          session.hunt = target.name;
          session.huntRegion = target.region;
          session.huntSlug = target.slug;
          session.huntSource = source;
        }
        const hunt = session.map.hunts.find(entry => entry.slug === target.slug && entry.regionId === target.regionId);
        if (!ultraMode() && inTarget(target)) hunt.primaryId = document.querySelector('#hud-hunt[data-poke-id]')?.dataset.pokeId;
        const confirmed = () => target.missing.some(name => session.progress.caught.has(name) ||
          (name === key(target.name) && session.progress.caughtIds.has(hunt.primaryId)));
        const waiting = 'Aguardando uma nova espécie no Top Catch.';
        while (!confirmed()) {
          check();
          if (stopAtGoal(session)) return;
          if (document.documentElement.getAttribute(matchupsAttribute) !== selectedMatchups) break;
          const now = Date.now();
          if (now >= session.boundary) {
            await refresh(true);
            return;
          }
          if (!ultraMode()) {
            if (inTarget(target)) session.huntSource = 'hud';
            else if (session.huntSource === 'hud') throw new Error('A hunt ativa mudou. Recarregue a sessão.');
          }
          const ping = readCatchPing();
          if (ping && !seenPings.has(ping.element)) {
            seenPings.add(ping.element);
            if (Number.isSafeInteger(ping.count)) pendingCount = Math.max(pendingCount, ping.count);
            if (ping.name && ping.count === session.progress.count + 1 && !session.progress.caught.has(ping.name)) {
              session.progress.caught.add(ping.name);
              session.progress.count = ping.count;
              if (stopAtGoal(session)) return;
              session.checkedAt = now;
              queue = queueFor(session);
              if (confirmed()) break;
            }
          }
          const free = canOpenPanel(pokedexPanel);
          const hinted = pendingCount > session.progress.count || Boolean(document.querySelector(catchBadge));
          const refreshAt = Math.max(weeklyRetryAt, session.checkedAt + (hinted ? 3000 : fallbackCheckMs));
          if (free && now >= refreshAt) {
            if (!await refresh(false)) return;
            queue = queueFor(session);
            continue;
          }
          const message = !free ? 'Aguardando o painel do jogo ficar livre.'
            : weeklyRetryAt ? 'O Top Catch demorou a carregar. A consulta será repetida automaticamente.' : waiting;
          updateStatus(session, queue, {running: true, message});
          await observer.wait(Math.max(250, Math.min(free ? refreshAt - now : 5000, session.boundary - now)));
        }
      }
    } finally {
      observer.close();
    }
  }

  function goalError(goal, caught, pending) {
    if (goal == null) return '';
    if (!Number.isSafeInteger(caught) || !Number.isSafeInteger(pending)) return 'Aguarde a leitura do Top Catch e das hunts.';
    if (!pending) return 'Todas as espécies liberadas já estão confirmadas.';
    const maximum = caught + pending;
    if (!Number.isSafeInteger(goal) || goal <= caught || goal > maximum) {
      return `Escolha uma meta entre ${caught + 1} e ${maximum} espécies.`;
    }
    return '';
  }

  function goalReached(session) {
    return sessionClock?.goal != null && sessionClock.account === session.account &&
      session.progress.count >= sessionClock.goal;
  }

  function stopAtGoal(session) {
    if (!goalReached(session)) return false;
    updateStatus(session, queueFor(session), {message: `Meta atingida: ${session.progress.count} espécies no Top Catch.`});
    return true;
  }

  function startJob(action, goal = null) {
    const previousStatus = status;
    const starting = action === 'start';
    const account = liveAccount();
    const clock = starting && account ? {account, startedAt: Date.now(), captures: 0, goal} : null;
    if (clock) sessionClock = clock;
    job = new AbortController();
    const {signal} = job;
    status = {...status, ready: false, running: starting, checking: true,
      message: action === 'refresh' ? 'Recalculando a sessão…' : 'Conferindo mapa e Top Catch…'};
    if (starting) document.documentElement.setAttribute('data-idledeck-catching', '');
    (async () => {
      if (!account) currentAccount();
      if (!navigator.locks) throw new Error('O navegador não disponibilizou o bloqueio de abas.');
      await navigator.locks.request(`weekly-catch-session:${account.toLowerCase()}`, {ifAvailable: true}, async lock => {
        signal.throwIfAborted();
        if (!lock) throw new Error('Já existe uma sessão de captura semanal para este treinador em outra aba.');
        const session = await inspect(signal, {account, force: action === 'refresh' || (starting && goal !== null)});
        lastSession = session;
        weekDeadline = session.boundary;
        const queue = queueFor(session);
        const newWeek = Boolean(previousStatus.week && previousStatus.week !== session.progress.week);
        updateStatus(session, queue, {message: newWeek && queue.target ? 'Nova semana detectada. Fila recalculada.' : undefined});
        if (starting) {
          const error = goalError(clock.goal, session.progress.count, queue.pending);
          if (error) {
            status.message = error;
            return;
          }
        }
        if (starting && queue.target) {
          status = {...status, running: true, ready: false};
          await run(session, signal);
        }
      });
    })().catch(error => {
      const stopped = signal.aborted && error === signal.reason;
      status = {...status, running: false, checking: false, stopping: false,
        ready: stopped && status.pending > 0, message: error.message};
    }).finally(() => {
      if (starting) document.documentElement.removeAttribute('data-idledeck-catching');
      if (clock) clock.endedAt ??= Date.now();
      lastInspection = Date.now();
      job = null;
      if (refreshQueued) {
        refreshQueued = false;
        startJob('refresh');
      }
    });
  }

  globalThis.idleDeckCatchRequest = (request, respond) => {
    const respondStatus = () => {
      observeScene();
      const account = liveAccount();
      const clock = sessionClock?.account === account ? sessionClock : undefined;
      const hunt = huntForPanel(account);
      respond({...status, ...hunt, trainerName: account, trainerLevel: levelForPanel(account), pokemonLevel: wildLevelForPanel(account, hunt),
        sessionCaptures: clock?.captures ?? 0, sessionStartedAt: clock?.startedAt, sessionEndedAt: clock?.endedAt});
    };
    const goal = request.goal ?? null;
    if ((request.action === 'goal' || request.action === 'start') && goal !== null) {
      const session = lastSession?.account === liveAccount() ? lastSession : null;
      const error = goalError(goal, session?.progress.count, session ? queueFor(session).pending : undefined);
      if (error) {
        respond({...status, error});
        return;
      }
    }
    if (request.action === 'goal') {
      if (job && sessionClock && sessionClock.endedAt == null && sessionClock.account === liveAccount()) {
        sessionClock.goal = goal;

      }
      respondStatus();
      return;
    }
    if (request.action === 'status') {
      if (!job && weekDeadline && Date.now() >= weekDeadline && Date.now() - lastInspection >= 30000) startJob('refresh');
      respondStatus();
      return;
    }
    if (request.action === 'stop') {
      if (job && (status.running || status.checking) && !job.signal.aborted) {
        if (sessionClock) sessionClock.endedAt ??= Date.now();
        status = {...status, stopping: true, message: 'Parando o progresso semanal…'};
        job.abort(new Error('Progresso semanal parado por você.'));
      }
      respondStatus();
      return;
    }
    if (!['start', 'inspect', 'refresh'].includes(request.action)) return;
    if (request.action === 'refresh' && job && status.running && !job.signal.aborted) {
      if (sessionClock) sessionClock.endedAt ??= Date.now();
      refreshQueued = true;
      status = {...status, running: false, checking: true, message: 'Recalculando a sessão…'};
      job.abort(new Error(status.message));
    }
    const sameSession = lastSession?.account === liveAccount();
    const waitingForWeek = sameSession && status.completed && Date.now() < weekDeadline;
    if (!job && (request.action === 'refresh' || (!waitingForWeek &&
        (request.action !== 'inspect' || !sameSession || Date.now() - lastInspection >= 30000)))) {
      startJob(request.action, goal);
    }
    respondStatus();
  };
})();
