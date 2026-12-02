(() => {
  if (location.origin !== 'https://pokeidle.io' || !/^\/app\/?$/.test(location.pathname)) return;
  const bridge = window.chrome?.webview;
  if (!bridge) return;

  let firstLoad = false;
  let preferences;
  // The game's own startup reads the Economy preference before rendering.
  try {
    if (!sessionStorage.getItem('idledeck-performance-initialized')) {
      firstLoad = true;
      localStorage.setItem('cfg-economia', '1');
      localStorage.setItem('cfg-otimizado', '1');
      sessionStorage.setItem('idledeck-performance-initialized', '1');
    }
  } catch {}

  const regions = [
    [75000, 'Paldea'], [40000, 'Galar'], [25000, 'Alola'], [10000, 'Kalos'],
    [5000, 'Unova'], [1000, 'Sinnoh'], [500, 'Hoenn'], [200, 'Johto'], [1, 'Kanto'],
  ];
  const outlandItems = new Map([
    [70000, 'Bronze Boss Token'], [70011, 'Fragmento de Chave'],
    [70012, 'Fragmento de Pedra Brilhante'], [70013, 'Fragmento de Bicicleta'],
  ]);
  const customDrop = /^(?:sacrifice bone|osso (?:de|do) sacrif[ií]cio|shiny egg fragment|fragmento de ovo shiny)$/i;
  const huntFields = ['huntSlug', 'noCentro', 'casa', 'boss', 'safari', 'mistico'];
  const sightings = new Map();
  const pendingScores = new Map();
  let hunts = new Map();
  let position = {};
  let trainer;
  let gameSocket;
  let lastCombat = 0;
  let combatTimer;
  let contextSignature;
  let encounter;
  let ultraRequested = false;
  let scoreCatalog;
  let retryCatalogAfter = 0;
  let wallet;
  let matchupCatalog;
  let matchupRequest;
  let matchupSignature;
  let activeId;
  const team = new Map();
  const matchupsAttribute = 'data-idledeck-matchups';
  const trainerAttribute = 'data-idledeck-trainer';

  const report = (kind, data) => bridge.postMessage('idledeck:' + JSON.stringify({kind, ...data}));
  const clean = value => typeof value === 'string' ? value.trim().slice(0, 96) || undefined : undefined;
  function number(value) {
    const text = String(value ?? '').trim();
    if (!/^\d+$|^\d{1,3}(?:[.,\s]\d{3})+$/.test(text)) return;
    const parsed = Number(text.replace(/\D/g, ''));
    if (parsed > 0 && parsed <= 0xFFFFFFFF) return parsed;
  }
  function scoreOf(pokemon) {
    const value = pokemon?.nota;
    if (typeof value !== 'number' && !/^\d(?:[.,]\d{1,3})?$|^10(?:[.,]0+)?$/.test(value ?? '')) return;
    const score = Number(String(value).replace(',', '.'));
    if (Number.isFinite(score) && score >= 0 && score <= 10) return score;
  }

  async function loadScoreCatalog() {
    const sources = ['creatures', 'creatures-novos', 'creatures-outland-novos', 'creatures-formas',
      'creatures-audit-overrides'];
    const data = Promise.all(sources.map(async (name, index) => {
      try {
        const response = await fetch('/assets/' + name + '.json', {credentials: 'omit'});
        if (!response.ok) throw new Error('Catálogo indisponível');
        return await response.json();
      } catch (error) {
        if (!index) throw error;
        return {};
      }
    }));
    const [note, lineage, outland, inherited, evolution, branches, mega, catalogs] = await Promise.all([
      import('/shared/nota-pokemon.mjs'), import('/shared/linhagem-nota.mjs'),
      import('/shared/outland.mjs'), import('/shared/herdar-base-outland.mjs'),
      import('/shared/evolucoes-cruzadas.mjs'), import('/shared/evolucoes-ramificadas.mjs'),
      import('/shared/megas.mjs'), data,
    ]);
    const species = catalogs.slice(0, -1).flatMap(catalog => catalog.creatures ?? []);
    const baseStats = ['baseHp', 'baseAtk', 'baseDef', 'baseSpAtk', 'baseSpDef', 'baseSpeed'];
    outland.aplicarRemapOutlandLista(species);
    const full = new Map(species.map(entry => [entry.pokeId, entry]));
    const overrides = catalogs.at(-1).overrides ?? [];
    for (const override of overrides) {
      const entry = full.get(override.pokeId);
      if (!entry) continue;
      for (const stat of baseStats) {
        if (typeof override[stat] === 'number') entry[stat] = override[stat];
      }
    }
    inherited.herdarBaseOutland(species);
    evolution.aplicarCadeiasTruncadas(species);
    evolution.normalizarEvolveLevel600(species);
    for (const entry of species) {
      if (outland.isEspelhoFantasmaPokeId(entry.pokeId)) full.delete(entry.pokeId);
      if (outland.isOutlandPokeId(entry.pokeId)) {
        entry.evolvesToId = 0;
        entry.evolveLevel = 0;
      }
    }
    evolution.aplicarEvolucoesEntreGeracoes(species);
    branches.alinharNivelPadraoRamificado(species);
    evolution.corrigirNiveisDeEvolucao(species);
    for (const entry of mega.criarEspeciesMega(species)) {
      species.push(entry);
      full.set(entry.pokeId, entry);
    }
    lineage.anotarLinhagemDaNota(species, id => full.get(id), mega.elosMegaDaNota(species));
    // Retain scoring fields only. Sprite, attack and loot catalogs stay with the game.
    const scoring = new Map();
    for (const [id, entry] of full) {
      scoring.set(Number(id), {
        pokeId: entry.pokeId, name: entry.name, notaAncestrais: entry.notaAncestrais,
        type1: entry.type1, type2: entry.type2,
        ...Object.fromEntries(baseStats.map(stat => [stat, entry[stat]])),
      });
    }
    return {scoring, notaDePokemon: note.notaDePokemon};
  }

  function getScoreCatalog() {
    if (!scoreCatalog && Date.now() >= retryCatalogAfter) {
      scoreCatalog = loadScoreCatalog().catch(() => {
        scoreCatalog = undefined;
        retryCatalogAfter = Date.now() + 30_000;
      });
    }
    return scoreCatalog;
  }

  function calculateScore(pokemon) {
    if (!pokemon?.ivs || !Number.isFinite(Number(pokemon.speciesId))) return;
    return getScoreCatalog()?.then(catalog => {
      const species = catalog?.scoring.get(Number(pokemon.speciesId));
      if (!species) return;
      return scoreOf({nota: catalog.notaDePokemon(pokemon, species)});
    }).catch(() => undefined);
  }

  function publishBalances(state, initial = false) {
    if (!trainer || !state) return;
    const next = {...(initial ? {coins: null, gems: 0, diamonds: 0} : wallet)};
    for (const [source, field] of [['gold', 'coins'], ['orbs', 'gems'], ['diamonds', 'diamonds']]) {
      const value = state[source];
      if (Number.isSafeInteger(value) && value >= 0) next[field] = value;
    }
    if (next.coins === undefined || (wallet && Object.keys(next).every(key => next[key] === wallet[key]))) return;
    wallet = next;
    report('balances', {balances: wallet});
  }

  function publishMatchups() {
    const root = document.documentElement;
    if (!matchupCatalog || !root || (!root.hasAttribute(matchupsAttribute)
        && !root.hasAttribute('data-idledeck-pokecatch') && !root.hasAttribute('data-idledeck-catching'))) return;
    const pokemon = team.get(activeId);
    const signature = pokemon && JSON.stringify([activeId, pokemon.speciesId, pokemon.tipos]);
    if (signature === matchupSignature) return;
    matchupSignature = signature;
    const request = {catalog: matchupCatalog, signature};
    matchupRequest = request;
    if (!pokemon) {
      root.removeAttribute(matchupsAttribute);
      return;
    }
    root.setAttribute(matchupsAttribute, 'pending');
    Promise.all([getScoreCatalog(), import('/hunt-analyser.mjs')]).then(([catalog, analyser]) => {
      if (matchupRequest !== request) return;
      if (!catalog) {
        matchupSignature = undefined;
        root.removeAttribute(matchupsAttribute);
        return;
      }
      const species = catalog.scoring.get(Number(pokemon.speciesId));
      const types = pokemon.tipos?.length ? pokemon.tipos : [species?.type1, species?.type2].filter(Boolean);
      if (!types.length) {
        root.removeAttribute(matchupsAttribute);
        return;
      }
      const ranks = Object.create(null);
      for (const [slug, ids] of request.catalog.hunts) {
        let rank = 2;
        for (const id of ids) {
          const wild = catalog.scoring.get(id);
          if (!wild?.type1) continue;
          const multiplier = analyser.melhorEfetividadeContra(types, wild.type1, wild.type2, request.catalog.chart);
          if (multiplier >= 4) { rank = 0; break; }
          if (multiplier >= 2) rank = 1;
          else if (multiplier <= 0.5 && rank === 2) rank = 3;
        }
        if (rank !== 2) ranks[slug] = rank;
      }
      root.setAttribute(matchupsAttribute, JSON.stringify({active: signature, ranks}));
    }).catch(() => {
      if (matchupRequest !== request) return;
      matchupSignature = undefined;
      root.removeAttribute(matchupsAttribute);
    });
  }

  function updateTeam(state) {
    if (!state) return;
    if (Object.hasOwn(state, 'activeId')) activeId = state.activeId;
    if (state.cheio || state.pokemons) team.clear();
    for (const pokemon of state.pokemons ?? state.pkMud ?? []) {
      if (pokemon.slot == null && pokemon.id !== activeId) team.delete(pokemon.id);
      else team.set(pokemon.id, {speciesId: pokemon.speciesId, tipos: pokemon.tipos});
    }
    for (const id of state.pkFora ?? []) team.delete(id);
    publishMatchups();
  }

  function identify(name, level) {
    name = clean(name);
    level = number(level);
    if (!name || name === '—' || !level || (name === trainer?.name && level === trainer?.level)) return;
    if (name !== trainer?.name) wallet = undefined;
    trainer = {name, level};
    document.documentElement?.setAttribute(trainerAttribute, name);
    report('trainer', trainer);
  }

  function huntMap(entry) {
    if (entry.area === 'outland' || entry.regiao === 'outland') return 'Outland';
    const region = clean(entry.regiao);
    return region ? region[0].toUpperCase() + region.slice(1)
      : regions.find(([minimum]) => entry.nivel >= minimum)?.[1];
  }

  function place() {
    if (position.boss?.arena) return {map: 'Arena de Boss', hunt: clean(position.boss.arena.nome ?? position.boss.arena.key)};
    if (position.mistico) return {map: 'Arena Mística', hunt: clean(position.mistico.nome)};
    if (position.safari?.dentro) return {map: 'Safari'};
    if (position.casa?.dentro) return {map: 'Casa'};
    if (position.noCentro) return {map: 'Cerulean'};
    const current = hunts.get(position.huntSlug);
    return {hunt: current?.nome ?? clean(position.huntSlug)?.replaceAll('-', ' '), map: current?.map};
  }

  function publishContext() {
    const location = place();
    const hunting = Boolean(trainer && (location.hunt || position.safari?.dentro)
      && Date.now() - lastCombat < 30000);
    const root = document.documentElement;
    if (!root) return;
    const ultra = root.classList.contains('modo-ultra');
    const economy = root.classList.contains('modo-economia');
    const optimized = preferences?.otimizadoLigado() ?? firstLoad;
    const target = hunting && encounter?.pokemon ? {pokemon: encounter.pokemon, level: encounter.level} : undefined;
    const signature = JSON.stringify([location.hunt, location.map, hunting, ultra, economy, optimized, target]);
    if (contextSignature === signature) return;
    contextSignature = signature;
    report('context', {...location, hunting, ultra, economy, optimized, target});
  }

  function markCombat() {
    lastCombat = Date.now();
    if (combatTimer != null) return;
    publishContext();
    function check() {
      const remaining = 30000 - (Date.now() - lastCombat);
      if (remaining > 0) combatTimer = setTimeout(check, remaining);
      else {
        combatTimer = undefined;
        publishContext();
      }
    }
    combatTimer = setTimeout(check, 30000);
  }

  function updatePosition(state) {
    if (!state || typeof state !== 'object') return;
    const original = place();
    for (const field of huntFields) {
      if (!Object.hasOwn(state, field)) continue;
      const value = state[field];
      if (field === 'casa' || field === 'safari') position[field] = value?.dentro ? {dentro: true} : null;
      else if (field === 'boss') position.boss = value?.arena
        ? {arena: {nome: clean(value.arena.nome ?? value.arena.key)}} : null;
      else if (field === 'mistico') position.mistico = value ? {nome: clean(value.nome)} : null;
      else position[field] = value;
    }
    const next = place();
    if (next.map !== original.map || next.hunt !== original.hunt) {
      sightings.clear();
      encounter = undefined;
      publishContext();
    }
  }

  function log(event, data, where = place()) {
    if (trainer) report('event', {event, ...where, ...data});
  }

  function trackEncounter(pokemon, level, slot) {
    pokemon = clean(pokemon);
    if (!trainer || position.noCentro || (!pokemon && slot == null)) return;
    const sameSlot = slot == null || encounter?.slot == null || String(slot) === String(encounter.slot);
    const previous = sameSlot && (!pokemon || !encounter?.pokemon || encounter.pokemon === pokemon)
      ? encounter : undefined;
    encounter = {pokemon: pokemon ?? previous?.pokemon, level: number(level) ?? previous?.level,
      slot: slot ?? previous?.slot};
    publishContext();
  }

  function seen(slot, name, level) {
    name = clean(name);
    if (!name || !trainer || position.noCentro) return;
    const identity = name + '|' + level;
    if (slot != null && sightings.get(slot) === identity) return;
    if (slot != null) {
      if (sightings.size >= 128) sightings.delete(sightings.keys().next().value);
      sightings.set(slot, identity);
    }
    log('shiny_seen', {pokemon: name, level: number(level)});
  }

  function finishCapture(pending, score) {
    if (pending.shiny || score > 3.5) {
      log(pending.shiny ? 'shiny_captured' : 'capture', {...pending.details, score, timestamp: pending.at}, pending.where);
    }
  }

  function capture(item) {
    const pokemon = item.pokemon;
    const name = clean(pokemon?.nome);
    if (!name || !trainer) return;
    const details = {pokemon: name, level: number(pokemon.level ?? item.levelSelvagem)};
    const pending = {details, where: place(), shiny: Boolean(pokemon.shiny), at: Date.now()};
    const score = scoreOf(pokemon) ?? scoreOf(item);
    if (score != null) {
      finishCapture(pending, score);
      return;
    }
    const key = pokemon.id == null ? undefined : String(pokemon.id);
    const calculation = calculateScore(pokemon);
    if (key != null && (!pending.shiny || calculation)) {
      if (pendingScores.size >= 24) pendingScores.delete(pendingScores.keys().next().value);
      pendingScores.set(key, pending);
    }
    if (!calculation) {
      if (pending.shiny) finishCapture(pending);
      return;
    }
    const player = trainer.name;
    calculation.then(fallback => {
      if (trainer?.name !== player || (key != null && pendingScores.get(key) !== pending)) return;
      if (key != null && (fallback != null || pending.shiny)) pendingScores.delete(key);
      if (fallback != null || pending.shiny) finishCapture(pending, fallback);
    });
  }

  function resolveScores(state) {
    if (!pendingScores.size || !Array.isArray(state?.pokemons)) return;
    for (const pokemon of state.pokemons) {
      const key = String(pokemon.id);
      const pending = pendingScores.get(key);
      const score = scoreOf(pokemon);
      if (!pending || score == null) continue;
      pendingScores.delete(key);
      if (Date.now() - pending.at < 60000) finishCapture(pending, score);
    }
  }

  function rareDrops(item) {
    if (item.quem !== 'selvagem' || place().map !== 'Outland' || !Array.isArray(item.drops)) return;
    for (const drop of item.drops) {
      const name = clean(drop.nome);
      const known = outlandItems.get(Number(drop.itemId));
      if (!known && !customDrop.test(name ?? '') && !/^(?:raro|lend[aá]ri[oa]|m[ií]tic[oa]|rare|legendary|mythical)$/i.test(drop.raridade ?? '')) continue;
      const pokemon = clean(item.nome);
      const matched = pokemon && encounter?.pokemon === pokemon;
      log('outland_drop', {item: name ?? known, quantity: number(drop.qtd), pokemon,
        level: number(item.level ?? item.nivel ?? item.nv) ?? (matched ? encounter.level : undefined)});
    }
  }

  function activateUltra() {
    if (!ultraRequested || !trainer) return;
    if (document.documentElement.classList.contains('modo-ultra')) {
      ultraRequested = false;
      return;
    }
    const settings = document.getElementById('btn-config');
    if (!settings) return;
    const alreadyOpen = Boolean(document.getElementById('cfg-corpo'));
    if (!alreadyOpen) settings.click();
    document.querySelector('#cfg-corpo [data-cfg-cat="desempenho"]')?.click();
    const toggle = document.getElementById('cfg-ultra');
    if (toggle && toggle.getAttribute('aria-checked') !== 'true') toggle.click();
    if (!toggle || toggle.getAttribute('aria-checked') === 'true') {
      if (!alreadyOpen) document.getElementById('modal-fechar')?.click();
    }
    if (toggle) ultraRequested = false;
  }

  function receive(event) {
    const text = event.data;
    if (typeof text !== 'string' || text.length > 6_000_000) return;
    const kind = /^\{\s*"t"\s*:\s*"(batalha|campo(?:\.init)?|estado|welcome)"/.exec(text)?.[1];
    if (!kind) return;
    if (kind === 'batalha') {
      markCombat();
      if (!/"(?:hunt|levelup|capturado|spawn|bola|morte|fugiu)"/.test(text)) return;
    }
    const needsEncounterDetails = encounter?.slot != null && (!encounter.pokemon || encounter.level == null);
    if (kind === 'campo' && !needsEncounterDetails
      && !/"(?:sh|centro)"\s*:\s*(?:true|1)(?!\d)|"fora"\s*:\s*\[[^\]]/.test(text)) return;
    if (kind === 'estado' && !/"(?:huntSlug|noCentro|casa|boss|safari|mistico|activeId|pkMud|pkFora|pokemons|gold|orbs|diamonds|nick)"\s*:/.test(text)
      && (!pendingScores.size || !text.includes('"pokemons"'))) return;
    let packet;
    try { packet = JSON.parse(text); } catch { return; }
    if (kind === 'welcome') {
      const state = packet.estado;
      identify(state?.nick, state?.level);
      publishBalances(state, true);
      activeId = undefined;
      team.clear();
      matchupSignature = undefined;
      matchupRequest = undefined;
      document.documentElement?.removeAttribute(matchupsAttribute);
      matchupCatalog = packet.tabelaTipos && {
        chart: packet.tabelaTipos,
        hunts: (packet.hunts ?? []).map(hunt => [hunt.slug, (hunt.especies ?? []).map(entry => Number(entry.pokeId))]),
      };
      updateTeam(state);
      hunts = new Map((packet.hunts ?? []).map(entry => [entry.slug, {nome: clean(entry.nome), map: huntMap(entry)}]));
      for (const [id, title] of [
        [packet.casas?.fragmento?.itemId, 'Fragmento de Chave'],
        [packet.shinyStone?.fragmentoId, 'Fragmento de Pedra Brilhante'],
        [packet.bicicletas?.fragmento?.itemId, 'Fragmento de Bicicleta'],
      ]) {
        if (Number.isInteger(id)) outlandItems.set(id, title);
      }
      position = {};
      sightings.clear();
      pendingScores.clear();
      updatePosition(state);
      publishContext();
      report('catch', {running: document.documentElement.hasAttribute('data-idledeck-catching')});
      if (ultraRequested) setTimeout(activateUltra, 0);
    } else if (kind === 'estado') {
      identify(packet.estado?.nick ?? trainer?.name, packet.estado?.level ?? trainer?.level);
      publishBalances(packet.estado);
      updateTeam(packet.estado);
      updatePosition(packet.estado);
      resolveScores(packet.estado);
    } else if (kind === 'campo' || kind === 'campo.init') {
      if (packet.centro || (kind === 'campo.init' && packet.casa)) {
        updatePosition({noCentro: Boolean(packet.centro), casa: packet.casa ? {dentro: true} : null,
          boss: null, safari: null, mistico: null});
        return;
      }
      for (const slot of packet.fora ?? []) sightings.delete(slot);
      for (const mob of packet.mobs ?? []) {
        if (!mob.n || !mob.nv || mob.tr || mob.dn || mob.bn || mob.ti != null) continue;
        if (needsEncounterDetails && String(mob.s) === String(encounter.slot)
          && (!encounter.pokemon || clean(mob.n) === encounter.pokemon)) {
          trackEncounter(mob.n, mob.nv, mob.s);
        }
        if (mob.sh) seen(mob.s, mob.n, mob.nv);
      }
    } else {
      for (const item of packet.ev ?? []) {
        if (item.k === 'hunt') {
          const slug = item.slug ?? item.huntSlug;
          const byName = [...hunts].filter(([, hunt]) => hunt.nome === item.nome);
          const next = slug ?? (byName.length === 1 ? byName[0][0] : undefined);
          if (next) updatePosition({huntSlug: next, noCentro: false, casa: null, boss: null, safari: null, mistico: null});
        } else if (item.k === 'levelup' && item.quem === 'treinador') {
          identify(trainer?.name, item.level);
        } else if (item.k === 'capturado') {
          if (item.levelSelvagem) trackEncounter(item.pokemon?.nome, item.levelSelvagem, item.slot);
          capture(item);
        } else if (item.k === 'morte') {
          if (item.quem === 'selvagem') trackEncounter(item.nome, item.level ?? item.nivel ?? item.nv, item.slot);
          rareDrops(item);
        } else if (item.k === 'fugiu') {
          trackEncounter(item.nome, item.level ?? item.nivel ?? item.nv, item.slot);
        } else if (item.k === 'spawn' || item.k === 'bola') {
          if (item.quem === 'jogador' || item.quem === 'treinador') continue;
          const level = item.level ?? item.nivel ?? item.nv;
          trackEncounter(item.nome, level, item.slot);
          if (item.shiny) seen(item.slot, item.nome, level);
        }
      }
    }
  }

  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args, type) {
      const socket = Reflect.construct(target, args, type);
      if (socket.url === 'wss://pokeidle.io/') {
        gameSocket = socket;
        socket.addEventListener('message', event => { if (gameSocket === socket) receive(event); });
        socket.addEventListener('close', () => {
          if (gameSocket !== socket || !trainer) return;
          trainer = encounter = undefined;
          wallet = matchupCatalog = matchupRequest = matchupSignature = activeId = undefined;
          team.clear();
          document.documentElement?.setAttribute(trainerAttribute, '');
          document.documentElement?.removeAttribute(matchupsAttribute);
          position = {};
          contextSignature = undefined;
          lastCombat = 0;
          clearTimeout(combatTimer);
          combatTimer = undefined;
          sightings.clear();
          pendingScores.clear();
          report('disconnected', {});
        });
      }
      return socket;
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement;
    root.setAttribute(trainerAttribute, trainer?.name ?? '');
    const style = document.createElement('style');
    style.textContent = '.idledeck-background #cena { visibility: hidden !important; }';
    document.head.append(style);
    const updateScene = () => root.classList.toggle('idledeck-background', document.hidden);
    document.addEventListener('visibilitychange', updateScene);
    updateScene();

    const observer = new MutationObserver(records => {
      if (records.some(record => record.attributeName === 'data-idledeck-pokecatch')) {
        ultraRequested = root.hasAttribute('data-idledeck-pokecatch');
        if (ultraRequested) publishMatchups();
        activateUltra();
      }
      if (records.some(record => record.attributeName === 'data-idledeck-catching')) {
        report('catch', {running: root.hasAttribute('data-idledeck-catching')});
      }
      if (records.some(record => record.attributeName === 'class')) publishContext();
      if (records.some(record => record.target !== root)
        && gameSocket?.readyState === WebSocket.OPEN) {
        identify(document.getElementById('tr-nick')?.textContent, document.getElementById('tr-level')?.textContent);
      }
    });
    observer.observe(root, {attributes: true, attributeFilter: ['class', 'data-idledeck-pokecatch', 'data-idledeck-catching']});
    document.addEventListener('click', event => {
      if (event.target?.closest?.('#cfg-otimizado')) setTimeout(publishContext, 0);
    }, true);
    for (const id of ['tr-nick', 'tr-level']) {
      const element = document.getElementById(id);
      if (element) observer.observe(element, {childList: true, characterData: true, subtree: true});
    }
    const fainted = document.getElementById('caidos-lista');
    if (fainted) {
      new MutationObserver(records => {
        if (!encounter?.pokemon || encounter.level != null || Date.now() - lastCombat >= 30000) return;
        for (const record of records) {
          for (const row of record.addedNodes) {
            const label = row.querySelector?.('.caido-quem');
            const level = label?.querySelector('b')?.textContent;
            if (!level || clean(label.textContent.slice(0, -level.length)) !== encounter.pokemon) continue;
            if (encounter.slot != null && String(encounter.slot) !== row.dataset.slot) continue;
            trackEncounter(encounter.pokemon, level.replace(/^\s*(?:nv|lv)\.?\s*/i, ''), encounter.slot);
          }
        }
      }).observe(fainted, {childList: true});
    }
    ultraRequested = root.hasAttribute('data-idledeck-pokecatch');
    if (ultraRequested) publishMatchups();
    activateUltra();
    publishContext();
  }, {once: true});

  import('/preferencias.mjs').then(prefs => {
    preferences = prefs;
    if (firstLoad && !prefs.otimizadoLigado()) prefs.definirOtimizado(true);
    publishContext();
  }).catch(() => {});
})();
