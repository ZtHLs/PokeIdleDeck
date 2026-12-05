const day = 86_400_000;
const number = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 3});
const date = new Intl.DateTimeFormat('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric'});
const currencies = {orb: 'Gemas', gold: 'Coins'};
const findText = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const has = Number.isFinite;
const delta = (a, b, field) => has(a[field]) && has(b[field]) ? a[field] - b[field] : undefined;
const combatDelta = (a, b, field) => a[field] > 0 && b[field] > 0
  ? Math.log(a[field] / b[field]) : undefined;
const levelDelta = (a, b) => a.level > 0 && b.level > 0
  ? Math.log1p(a.level / 200) - Math.log1p(b.level / 200) : undefined;

function quantile(rows, fraction) {
  const sorted = [...rows].sort((a, b) => a.value - b.value);
  const target = fraction * sorted.reduce((sum, row) => sum + row.weight, 0);
  let offset = 0;
  let previous;
  for (const row of sorted) {
    const center = offset + row.weight / 2;
    if (center >= target) {
      if (!previous) return row.value;
      const portion = (target - previous.center) / (center - previous.center);
      return previous.value + portion * (row.value - previous.value);
    }
    previous = {center, value: row.value};
    offset += row.weight;
  }
  return previous?.value;
}

function marketSlopes(sold, now) {
  const close = sold.filter(row => row.sameSpecies && row.compatible && has(row.score) && has(row.level)).slice(0, 48);
  const scorePairs = [];
  const levelPairs = [];
  for (const [index, first] of close.entries()) {
    for (const second of close.slice(index + 1)) {
      if (first.power !== second.power || first.aoe !== second.aoe || first.zMove !== second.zMove
        || Math.abs(delta(first, second, 'refinement') ?? 0) > 2) continue;
      const score = first.score - second.score;
      const level = levelDelta(first, second);
      const price = first.logPrice - second.logPrice;
      const weight = Math.exp(-(now - second.time) / (45 * day) - (first.time - second.time) / (21 * day));
      if (Math.abs(level) <= 0.12 && Math.abs(score) >= 0.2) scorePairs.push({value: price / score, weight});
      if (Math.abs(score) <= 0.12 && Math.abs(level) >= 0.15) levelPairs.push({value: price / level, weight});
    }
  }
  const blend = (pairs, initial, maximum) => {
    if (pairs.length < 3 || close.length < 5) return initial;
    const share = Math.min(0.8, (close.length - 3) / (close.length + 4));
    return initial * (1 - share) + clamp(quantile(pairs, 0.5), 0, maximum) * share;
  };
  return {score: blend(scorePairs, 0.42, 1.2), level: blend(levelPairs, 0.38, 1.25)};
}

function compare(owned, row, slopes) {
  const score = delta(owned, row, 'score');
  const level = levelDelta(owned, row);
  const power = delta(owned, row, 'power');
  const potential = delta(owned, row, 'potential');
  const quality = delta(owned, row, 'quality');
  const iv = delta(owned, row, 'iv');
  const refinement = delta(owned, row, 'refinement');
  const aoe = delta(owned, row, 'aoe');
  const zMove = delta(owned, row, 'zMove');
  const pvp = combatDelta(owned, row, 'pvpPower');
  const pve = combatDelta(owned, row, 'pvePower');

  const scoreImpact = clamp((score ?? 0) * slopes.score, -1.5, 1.5);
  const levelImpact = clamp((level ?? 0) * slopes.level, -1.4, 1.4);
  const traits = has(score) ? (power ?? 0) * 0.07 : (power ?? 0) * 0.15
    + (quality ?? 0) * 0.42 + (iv ?? 0) * 0.003;
  const potentialImpact = clamp(((potential ?? score ?? 0) - (score ?? 0)) * 0.12, -0.28, 0.28);
  const investment = clamp((refinement ?? 0) * 0.018, -0.3, 0.3) + (aoe ?? 0) * 0.13 + (zMove ?? 0) * 0.12;
  const pvpImpact = clamp((pvp ?? 0) * 0.18, -0.3, 0.3);
  const pveImpact = clamp((pve ?? 0) * 0.16, -0.3, 0.3);
  const adjustment = clamp(scoreImpact + levelImpact + traits + potentialImpact + investment + pvpImpact + pveImpact, -2.1, 2.1);
  const distance = Math.abs(score ?? 0.65) * 2.8 + Math.abs(level ?? 0.55) * 2.8 + Math.abs(power ?? 0.4) * 0.55
    + Math.abs(quality ?? 0) * 0.4 + Math.abs(iv ?? 0) / 125 + Math.abs(investment)
    + Math.min(2, Math.abs(pvp ?? 0)) * 0.55 + Math.min(2, Math.abs(pve ?? 0)) * 0.48;
  const impacts = [scoreImpact, levelImpact, traits, potentialImpact, investment, pvpImpact, pveImpact];
  const comparison = !has(score) || !has(level) ? 'Ficha incompleta'
    : impacts.some(impact => impact > 0.08) && impacts.some(impact => impact < -0.08) ? 'Atributos mistos'
    : adjustment > 0.08 ? 'Seu Pokémon é superior' : adjustment < -0.08 ? 'Seu Pokémon é inferior' : 'Semelhante';
  return {distance, comparison, adjustment, impacts};
}

export function estimatePokemonPrice(owned, sales, currency, {listings = [], bounds = {}, now = Date.now(), minimum} = {}) {
  const validPrice = row => row.currency === currency && Number.isSafeInteger(row.price) && row.price > 0;
  const inRange = (value, min, max) => min != null && has(value) && value >= min && value <= max;
  const sameSpecies = row => row.sameSpecies ?? (owned.speciesId != null && row.speciesId != null
    ? owned.speciesId === row.speciesId : !row.name || findText(owned.name) === findText(row.name));
  const classify = row => ({...row, sameSpecies: sameSpecies(row), logPrice: Math.log(row.price),
    compatible: Boolean(owned.shiny) === Boolean(row.shiny) && (owned.power == null || row.power == null || (owned.power === 5) === (row.power === 5))
      && (!owned.rarity || !row.rarity || owned.rarity === row.rarity)});
  const sold = sales.filter(row => validPrice(row) && has(row.time) && row.time <= now && row.time >= now - 90 * day)
    .map(classify).sort((a, b) => b.time - a.time);
  const active = listings.filter(validPrice).map(row => classify({...row, active: true})).filter(row => row.sameSpecies
    || inRange(row.score, bounds.notaMin, bounds.notaMax) || inRange(row.level, bounds.nivelMin, bounds.nivelMax));
  const slopes = marketSlopes(sold, now);
  const rows = [...active, ...sold].map(row => {
    const {distance, comparison, adjustment, impacts} = compare(owned, row, slopes);
    const time = row.active ? row.listedAt : row.time;
    const age = has(time) ? Math.max(0, now - time) / day : 0;
    const weight = Math.exp(-distance - age / 42) * (row.active ? 0.4 : 1);
    return {...row, comparison, weight, distance, impacts, adjusted: row.logPrice + adjustment};
  });
  const matching = rows.filter(row => row.sameSpecies && row.compatible);
  const indirect = !matching.length;
  const candidates = indirect ? rows.filter(row => row.active && row.compatible && has(row.score) && has(row.level)) : matching;
  const sample = candidates.sort((a, b) => b.weight - a.weight).slice(0, 36);
  const soldCount = sample.filter(row => !row.active).length;
  const activeCount = sample.length - soldCount;
  const result = {rows, soldCount, activeCount, indirect, sample: new Set(sample)};
  if (!sample.length) return result;
  const distribution = field => sample.map(row => ({value: row[field], weight: row.weight}));
  const prices = distribution('adjusted');
  const center = quantile(prices, 0.5);
  const base = quantile(distribution('logPrice'), 0.5);
  const sumWeight = sample.reduce((sum, row) => sum + row.weight, 0);
  const effective = sumWeight ** 2 / sample.reduce((sum, row) => sum + row.weight ** 2, 0);
  const averageDistance = sample.reduce((sum, row) => sum + row.weight * row.distance, 0) / sumWeight;
  const spread = Math.max(0.09, (quantile(prices, 0.8) - quantile(prices, 0.2)) / 2,
    (indirect ? 0.32 : 0.16) / Math.sqrt(effective) + (soldCount ? 0 : 0.13) + Math.min(0.25, averageDistance * 0.04));
  const amount = value => Math.max(minimum ?? 1, Math.min(Number.MAX_SAFE_INTEGER, Math.round(Math.exp(value))));
  const confidence = indirect || soldCount < 2 || effective < 2 || spread > 0.4 || averageDistance > 2.5 ? 'Baixa'
    : soldCount >= 4 && effective >= 4 && spread <= 0.23 && averageDistance <= 1.25 ? 'Alta' : 'Moderada';
  const factors = ['Nota', 'Nível', 'Potência, qualidade e IV', 'Potencial', 'Refino e golpes', 'Poder PvP', 'Poder PvE']
    .map((name, i) => ({name, impact: sample.reduce((sum, row) => sum + row.weight * row.impacts[i], 0) / sumWeight}))
    .filter(({impact}) => Math.abs(impact) >= 0.015)
    .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
  return {...result, suggested: amount(center), base: amount(base), lower: amount(center - spread),
    upper: amount(center + spread), confidence, factors};
}


export function pokemonMarketSignal(estimate, {now = Date.now(), partial = false} = {}) {
  if (!estimate.suggested) return 'Sem referências comparáveis nesta moeda';
  const rows = [...estimate.sample];
  const recent = rows.filter(row => !row.active && row.time >= now - 21 * day);
  const active = rows.filter(row => row.active && row.sameSpecies);
  if (estimate.indirect) return 'Momento incerto · referência de outras espécies';
  if (recent.length < 2) return 'Aguardar · poucas vendas comparáveis em 21 dias';
  if (!active.length) return partial ? 'Vendas recentes · consulta da vitrine incompleta'
    : 'Vendas recentes · nenhum anúncio comparável encontrado';
  if (partial || estimate.confidence === 'Baixa') return 'Momento incerto · amostra limitada ou consulta parcial';
  const sold = quantile(recent.map(row => ({value: row.adjusted, weight: row.weight})), 0.5);
  const asking = quantile(active.map(row => ({value: row.adjusted, weight: row.weight})), 0.25);
  if (asking < sold + Math.log(0.9)) return 'Aguardar · concorrência abaixo das vendas recentes';
  return 'Boa hora para vender · vendas recentes e preços competitivos';
}

export function listingAssessment(price, estimate) {
  if (!estimate.suggested || estimate.confidence === 'Baixa') return 'Dados insuficientes para validar o preço';
  if (price < estimate.lower) return 'Abaixo da faixa estimada';
  if (price > estimate.upper) return 'Acima da faixa estimada';
  return 'Dentro da faixa estimada';
}

function text(parent, tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  parent.append(element);
  return element;
}

function format(value) {
  return Number.isFinite(value) ? number.format(value) : '—';
}

export function createPokemonPricing(get, invoke, events, purchases) {
  const search = get('pokemon-market-search');
  const location = get('pokemon-market-location');
  const sort = get('pokemon-market-sort');
  const minScore = get('pokemon-market-min-score');
  const minLevel = get('pokemon-market-min-level');
  const filters = [search, location, sort, minScore, minLevel];
  const list = get('pokemon-market-list');
  const count = get('pokemon-market-count');
  const more = get('pokemon-market-more');
  const status = get('pokemon-market-status');
  const result = get('pokemon-market-result');
  const prices = get('pokemon-market-prices');
  const comparables = get('pokemon-market-comparables');
  const openComparables = get('pokemon-market-open-comparables');
  const picker = get('pokemon-market-picker');
  const pickerHome = get('pokemon-market-picker-home');
  const salesTab = get('pokemon-market-sales-tab');
  const rosterTab = get('pokemon-market-roster-tab');
  const salesPanel = get('pokemon-market-sales-panel');
  const rosterPanel = get('pokemon-market-roster-panel');
  const salesStatus = get('pokemon-market-sales-status');
  const salesContent = get('pokemon-market-sales-content');
  const currency = get('pokemon-market-currency');
  const salesSort = get('pokemon-market-sales-sort');
  const salesSource = get('pokemon-market-sales-source');
  const salesSpecies = get('pokemon-market-sales-species');
  const salesPeriod = get('pokemon-market-sales-period');
  const salesMinScore = get('pokemon-market-sales-min-score');
  const salesMinLevel = get('pokemon-market-sales-min-level');
  const rows = get('pokemon-market-rows');
  let index;
  let request;
  let sequence = 0;
  let pokemon = [];
  let estimates;
  let incomplete;
  let listingsIncomplete;
  let currentReply;
  let listening;
  let selectionId;
  let selected;
  const pageSize = 30;
  let limit = pageSize;
  const portraits = new Map();
  const portraitRequests = new Map();
  let images = new Map();

  function showSalesTab(showSales, focus = false) {
    salesPanel.hidden = !showSales;
    rosterPanel.hidden = showSales;
    for (const [tab, active] of [[salesTab, showSales], [rosterTab, !showSales]]) {
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && focus) tab.focus();
    }
  }

  function setQuoteStatus(message) {
    status.textContent = message;
    salesStatus.textContent = message;
  }

  function finish() {
    clearTimeout(request?.timeout);
    request = undefined;
  }

  function clearRequest() {
    if (request?.sent) {
      invoke('request_pokemon_market', {index: request.index, requestId: request.id, pokemonId: null, cancel: true}).catch(() => {});
    }
    finish();
  }

  function spriteUrl(portrait) {
    if (typeof portrait === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(portrait)) return portrait;
  }

  const salePortraits = new Map();
  const waitingSprites = new Map();
  let spriteBatch;
  const spriteObserver = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      spriteObserver.unobserve(target);
      const look = Number(target.dataset.look);
      if (salePortraits.has(look)) {
        if (salePortraits.get(look)) target.src = salePortraits.get(look);
      } else {
        if (!waitingSprites.has(look)) waitingSprites.set(look, new Set());
        waitingSprites.get(look).add(target);
      }
    }
    loadSaleSprites();
  });

  function loadSaleSprites() {
    if (spriteBatch || index == null || !waitingSprites.size) return;
    const ids = [...waitingSprites.keys()].slice(0, 8);
    const requestId = ++sequence;
    spriteBatch = requestId;
    const complete = (replies = []) => {
      if (spriteBatch !== requestId) return;
      clearTimeout(portraitRequests.get(requestId)?.timeout);
      portraitRequests.delete(requestId);
      spriteBatch = undefined;
      for (const id of ids) {
        const src = spriteUrl(replies.find(reply => reply.id === id)?.portrait);
        salePortraits.set(id, src);
        if (salePortraits.size > 128) salePortraits.delete(salePortraits.keys().next().value);
        for (const img of waitingSprites.get(id) ?? []) if (src && img.isConnected) img.src = src;
        waitingSprites.delete(id);
      }
      loadSaleSprites();
      requestPortraits();
    };
    portraitRequests.set(requestId, {complete, timeout: setTimeout(complete, 6500)});
    invoke('request_pokemon_market', {index, requestId, pokemonId: null, cancel: false, portraitIds: ids, byLook: true})
      .catch(() => complete());
  }

  function requestPortraits() {
    if (index == null || portraitRequests.size) return;
    const ids = [...images.keys()].filter(id => !portraits.has(id)).slice(0, 8);
    if (!ids.length) return;
    const requestId = ++sequence;
    const complete = (replies = []) => {
      const pending = portraitRequests.get(requestId);
      if (!pending) return;
      clearTimeout(pending.timeout);
      portraitRequests.delete(requestId);
      const received = new Map(replies.map(({id, portrait}) => [id, spriteUrl(portrait)]));
      for (const id of ids) {
        const source = received.get(id);
        portraits.set(id, source);
        if (source && images.has(id)) images.get(id).src = source;
      }
      requestPortraits();
    };
    portraitRequests.set(requestId, {complete, timeout: setTimeout(complete, 6500)});
    invoke('request_pokemon_market', {index, requestId, pokemonId: null, cancel: false, portraitIds: ids})
      .catch(() => complete());
  }

  function renderList() {
    const terms = findText(search.value.trim()).split(/\s+/).filter(Boolean);
    const minimumScore = minScore.valueAsNumber;
    const minimumLevel = minLevel.valueAsNumber;
    const matches = pokemon.filter(entry => {
      const origin = entry.location === 'Em campo' ? 'Equipe' : entry.location;
      return (location.value === 'all' || origin === location.value)
        && (!Number.isFinite(minimumScore) || entry.score >= minimumScore)
        && (!Number.isFinite(minimumLevel) || entry.level >= minimumLevel)
        && terms.every(term => entry.search.includes(term));
    });
    matches.sort((a, b) => {
      const name = () => a.name.localeCompare(b.name, 'pt-BR');
      const score = (b.score ?? -1) - (a.score ?? -1);
      const level = (b.level ?? 0) - (a.level ?? 0);
      if (sort.value === 'name') return name() || score || level;
      if (sort.value === 'level') return level || score || name();
      return score || level || name();
    });
    const fragment = document.createDocumentFragment();
    images = new Map();
    let group;
    for (const [position, entry] of matches.slice(0, limit).entries()) {
      if (position % pageSize === 0) {
        group = document.createElement('div');
        group.className = 'pokemon-market-grid';
        group.style.setProperty('--pokemon-rows', Math.min(6, matches.length - position));
        fragment.append(group);
      }
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'pokemon-market-card pokemon-market-entry';
      card.setAttribute('aria-pressed', String(entry.id === selected));
      const image = document.createElement('img');
      image.alt = '';
      image.width = image.height = 48;
      image.src = portraits.get(entry.id) ?? 'pokebola.png';
      images.set(entry.id, image);
      card.append(image);
      const details = text(card, 'span', '');
      text(details, 'strong', entry.name + (entry.shiny ? ' ✨' : ''));
      if (entry.nickname) text(details, 'span', entry.nickname);
      text(details, 'span', 'Nv. ' + format(entry.level) + ' · Nota ' + format(entry.score));
      const label = text(details, 'span', entry.location);
      if (entry.location === 'Em campo') label.className = 'pokemon-market-field';
      card.addEventListener('click', () => {
        list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
        card.setAttribute('aria-pressed', 'true');
        selected = entry.id;
        void queryPrice(entry.id);
      });
      group.append(card);
    }
    list.replaceChildren(fragment);
    list.hidden = !matches.length;
    more.hidden = matches.length <= limit;
    count.textContent = pokemon.length ? matches.length
      ? number.format(matches.length) + (matches.length === 1 ? ' Pokémon encontrado' : ' Pokémon encontrados')
      : 'Nenhum Pokémon corresponde aos filtros.' : 'Esta conta está sem Pokémon na Equipe ou Coleção.';
    requestPortraits();
  }

  function renderSales() {
    if (!estimates) return;
    const key = currency.value;
    const estimate = estimates[key];
    const source = salesSource.value;
    const showListings = source !== 'sold';
    const showSales = source !== 'active';
    salesPeriod.hidden = !showSales;
    salesSort.options[0].text = source === 'all' ? 'Anúncios e vendas recentes'
      : showListings ? 'Anúncios recentes' : 'Vendas recentes';
    spriteObserver.disconnect();
    const headers = ['Origem', 'Pokémon',
      ...(showListings ? ['Preço atual', 'Data do anúncio'] : []),
      ...(showSales ? ['Preço de venda', 'Data da venda'] : []),
      'Nota (Δ)', 'Nível (Δ)', 'Poder PvP', 'Poder PvE', 'Atributos', 'Comparação'];
    const heading = get('pokemon-market-columns');
    heading.replaceChildren();
    for (const name of headers) {
      const cell = text(heading, 'th', name);
      cell.scope = 'col';
    }
    const cutoff = Date.now() - Number(salesPeriod.value) * day;
    const minimumScore = salesMinScore.valueAsNumber;
    const minimumLevel = salesMinLevel.valueAsNumber;
    const visible = estimate.rows.filter(row => (row.active || row.time >= cutoff)
      && (salesSource.value !== 'active' || row.active)
      && (salesSource.value !== 'sold' || !row.active)
      && (salesSpecies.value !== 'other' || !row.sameSpecies)
      && (salesSpecies.value !== 'same' || row.sameSpecies)
      && (!Number.isFinite(minimumScore) || (Number.isFinite(row.score) && row.score >= minimumScore))
      && (!Number.isFinite(minimumLevel) || (Number.isFinite(row.level) && row.level >= minimumLevel)));
    const sorters = {
      similar: (a, b) => b.weight - a.weight,
      score: (a, b) => (b.score ?? -1) - (a.score ?? -1),
      'price-high': (a, b) => b.price - a.price,
      'price-low': (a, b) => a.price - b.price,
    };
    const recent = (a, b) => (b.time ?? b.listedAt ?? 0) - (a.time ?? a.listedAt ?? 0);
    const order = sorters[salesSort.value];
    visible.sort(order ? (a, b) => order(a, b) || recent(a, b) : recent);
    const fragment = document.createDocumentFragment();
    const difference = (value, target) => {
      if (!has(value) || !has(target)) return format(value);
      const change = Math.round((value - target) * 1000) / 1000;
      return format(value) + ' (' + (change > 0 ? '+' : '') + format(change) + ')';
    };
    for (const sale of visible) {
      const row = document.createElement('tr');
      const origin = sale.active ? 'Anúncio ativo' : 'Venda concluída';
      const price = format(sale.price);
      const upgrades = [sale.refinement > 0 ? '+' + sale.refinement : '', sale.aoe ? 'AoE' : '',
        sale.zMove ? 'Z-Move' : ''].filter(Boolean).join(' · ');
      const comparison = sale.compatible ? sale.comparison : 'Raridade diferente';
      const attributes = [sale.power == null ? '' : 'P' + sale.power,
        has(sale.potential) ? 'Pot. ' + format(sale.potential) : '',
        has(sale.quality) ? 'Qual. ' + format(sale.quality) : '',
        has(sale.iv) ? 'IV ' + format(sale.iv) : '', upgrades].filter(Boolean).join(' · ');
      const values = [origin, (sale.name || (sale.sameSpecies && estimate.profile.name) || ('Espécie #' + (sale.speciesId ?? '?'))) + (sale.shiny ? ' ✨' : ''),
        ...(showListings ? [sale.active ? price : '—',
          sale.active && has(sale.listedAt) ? date.format(sale.listedAt) : '—'] : []),
        ...(showSales ? [sale.active ? '—' : price, sale.active ? '—' : date.format(sale.time)] : []),
        difference(sale.score, estimate.profile.score), difference(sale.level, estimate.profile.level),
        format(sale.pvpPower), format(sale.pvePower), attributes || '—',
        comparison + (estimate.sample.has(sale) ? ' · Usado na estimativa' : '')];
      values.forEach((value, index) => {
        const cell = row.insertCell();
        cell.dataset.label = headers[index];
        cell.textContent = value;
        if (index === 1 && (sale.look || (sale.sameSpecies && currentReply?.portrait))) {
          const img = document.createElement('img');
          img.width = img.height = 28;
          img.alt = '';
          img.decoding = 'async';
          img.className = 'comparable-sprite';
          const known = salePortraits.get(sale.look) || (sale.sameSpecies && sale.shiny === estimate.profile.shiny && spriteUrl(currentReply?.portrait));
          if (known) img.src = known;
          else if (sale.look) {
            img.dataset.look = String(sale.look);
            spriteObserver.observe(img);
          }
          cell.prepend(img);
        }
      });
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
    const partial = (salesSource.value !== 'active' && incomplete.has(key))
      || (salesSource.value !== 'sold' && listingsIncomplete);
    get('pokemon-market-comparison-note').textContent = (visible.length
      ? format(visible.length) + (visible.length === 1 ? ' registro' : ' registros')
      : 'Nenhum registro nos filtros selecionados.') + (partial ? ' · consulta parcial' : '');
  }

  function renderQuote(reply, scroll = true) {
    currentReply = reply;
    const {profile, sales, listings, bounds, rules, ownListing} = reply;
    const source = pokemon.find(entry => entry.id === profile.id);
    const pricingProfile = {...profile, level: profile.level ?? source?.level, score: profile.score ?? source?.score};
    const purchase = purchases().find(entry => entry.pokemon_id === profile.id);
    get('pokemon-market-purchase').textContent = purchase
      ? 'Comprado por ' + format(purchase.price) + ' ' + (purchase.currency === 'coins' ? 'Coins' : 'Gemas')
        + ' em ' + date.format(purchase.timestamp)
      : 'Compra sem registro por ID no histórico sincronizado.';
    const name = profile.name + (profile.shiny ? ' ✨' : '');
    get('pokemon-market-name').textContent = profile.nickname ? profile.nickname + ' · ' + name : name;
    get('pokemon-market-meta').textContent = [profile.location ?? source?.location, 'Nv. ' + format(pricingProfile.level),
      profile.power == null ? '' : 'P' + profile.power,
      has(profile.pvpPower) ? 'PvP ' + format(profile.pvpPower) : '',
      has(profile.pvePower) ? 'PvE ' + format(profile.pvePower) : '',
      pricingProfile.score == null ? '' : 'Nota ' + format(pricingProfile.score),
      profile.potential == null ? '' : 'Potencial ' + format(profile.potential),
      profile.quality == null ? '' : 'Qual. ' + format(profile.quality),
      profile.iv == null ? '' : 'IV ' + format(profile.iv),
      profile.aoe ? 'AoE' : '', profile.zMove ? 'Z-Move' : '',
      profile.refinement > 0 ? 'Refino +' + profile.refinement : '',
    ].filter(Boolean).join(' · ');
    const image = get('pokemon-market-image');
    image.src = spriteUrl(reply.portrait) ?? portraits.get(profile.id) ?? 'pokebola.png';
    result.hidden = false;
    prices.replaceChildren();
    estimates = {};
    incomplete = new Set(reply.incomplete ?? []);
    listingsIncomplete = reply.listingsIncomplete;
    const range = [];
    if (bounds?.notaMin != null) range.push('Nota ' + format(bounds.notaMin) + '–' + format(bounds.notaMax));
    if (bounds?.nivelMin != null) range.push('Nv. ' + format(bounds.nivelMin) + '–' + format(bounds.nivelMax));
    const rangeLabel = get('pokemon-market-range');
    rangeLabel.textContent = range.length ? 'Outras espécies com ' + range.join(' ou ') : '';
    rangeLabel.hidden = !range.length;
    for (const [key, label] of Object.entries(currencies)) {
      const gemsOnly = key === 'gold' && profile.gemsOnly;
      const minimum = key === 'gold' ? rules?.goldMinimum : rules?.orbMinimum;
      const estimate = estimatePokemonPrice(pricingProfile, sales, key, {listings, bounds, minimum});
      estimate.profile = pricingProfile;
      estimates[key] = estimate;
      const box = document.createElement('section');
      box.className = 'pokemon-market-price';
      text(box, 'h3', label);
      if (gemsOnly) {
        text(box, 'p', 'O jogo aceita anúncios deste Pokémon em Gemas.');
      } else if (estimate.suggested) {
        text(box, 'strong', format(estimate.suggested));
        text(box, 'p', 'Preço sugerido para anunciar · Confiança ' + ((incomplete.has(key) || listingsIncomplete)
          && estimate.confidence === 'Alta' ? 'moderada' : estimate.confidence.toLowerCase()));
        text(box, 'p', 'Faixa estimada ' + format(estimate.lower) + '–' + format(estimate.upper));
        text(box, 'p', pokemonMarketSignal(estimate, {partial: incomplete.has(key) || listingsIncomplete}));
        if (ownListing?.currency === key && ownListing.price != null) {
          text(box, 'p', 'Seu anúncio · ' + format(ownListing.price) + ' ' + label + ' · '
            + listingAssessment(ownListing.price, estimate));
        }
        const change = Math.round(100 * (estimate.suggested / estimate.base - 1));
        text(box, 'p', 'Referência do mercado ' + format(estimate.base)
          + (change ? ' · Ajuste ' + (change > 0 ? '+' : '') + format(change) + '%' : ' · Próximo à referência'));
        if (estimate.factors.length) text(box, 'p', 'Maiores efeitos · ' + estimate.factors.slice(0, 3)
          .map(({name, impact}) => name + (impact > 0 ? ' ↑' : ' ↓')).join(' · '));
        if (estimate.indirect) text(box, 'p', 'Estimativa por anúncios de outras espécies.');
        if (rules?.dailyFee) text(box, 'p', 'Publicação · ' + format(rules.dailyFee) + ' Coins por dia, além da comissão.');
        const copy = text(box, 'button', 'Copiar preço');
        copy.type = 'button';
        copy.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(String(estimate.suggested));
            status.textContent = 'Preço copiado em ' + label + '.';
          } catch {
            status.textContent = 'Preço para o anúncio em ' + label + ' — ' + format(estimate.suggested) + '.';
          }
        });
        text(box, 'p', format(estimate.activeCount) + (estimate.activeCount === 1 ? ' anúncio ativo' : ' anúncios ativos')
          + ' · ' + format(estimate.soldCount) + (estimate.soldCount === 1 ? ' venda concluída' : ' vendas concluídas'));
      } else {
        text(box, 'p', 'Sem referências compatíveis para sugerir um preço.');
      }
      if (!gemsOnly && (incomplete.has(key) || listingsIncomplete)) text(box, 'p', 'Consulta parcial');
      prices.append(box);
    }
    if (scroll && !estimates[currency.value].rows.length) currency.value = estimates.orb.rows.length ? 'orb' : 'gold';
    salesContent.hidden = false;
    salesStatus.textContent = name;
    renderSales();
    status.textContent = 'Anúncios e histórico de vendas consultados.';
    if (scroll && !comparables.open) result.scrollIntoView({block: 'nearest'});
  }

  async function queryPrice(pokemonId = null) {
    clearRequest();
    result.hidden = true;
    currentReply = undefined;
    estimates = undefined;
    salesContent.hidden = true;
    if (index == null) return;
    if (comparables.open) showSalesTab(true, true);
    setQuoteStatus(pokemonId ? 'Consultando anúncios e vendas em Gemas e Coins…' : 'Carregando Pokémon da conta e anúncios…');
    const task = {index, id: ++sequence};
    request = task;
    task.timeout = setTimeout(() => {
      clearRequest();
      setQuoteStatus('O Mercado demorou para responder. Tente novamente.');
    }, pokemonId == null ? 7000 : 14_000);
    try {
      listening ??= events.listen('deck-pokemon-market', ({payload: [account, reply]}) => {
        if (account !== index || !reply) return;
        const portraitRequest = portraitRequests.get(reply.requestId);
        if (portraitRequest) return portraitRequest.complete(reply.portraits);
        if (reply.requestId === selectionId && Array.isArray(reply.scores)) {
          const scores = new Map(reply.scores.map(({id, score}) => [id, score]));
          for (const entry of pokemon) if (scores.has(entry.id)) entry.score = scores.get(entry.id);
          renderList();
          return;
        }
        if (!request || reply.requestId !== request.id) return;
        finish();
        if (reply.error) setQuoteStatus(reply.error);
        else if (Array.isArray(reply.pokemon)) {
          selectionId = reply.requestId;
          pokemon = reply.pokemon.filter(entry => typeof entry?.name === 'string' && Number.isSafeInteger(entry.id))
            .map(entry => ({...entry, search: findText(entry.name + ' ' + (entry.nickname ?? ''))}));
          filters.forEach(filter => { filter.disabled = false; });
          status.textContent = pokemon.length ? 'Selecione um Pokémon para precificar.' : '';
          renderList();
        } else if (reply.profile && Array.isArray(reply.sales)) renderQuote(reply);
        else setQuoteStatus('O Mercado do PokéIdle retornou uma resposta inválida.');
      }).then(() => true, () => false);
      const ready = await listening;
      if (request !== task) return;
      if (!ready) throw new Error('Não foi possível receber as vendas. Reabra o Deck.');
      task.sent = true;
      await invoke('request_pokemon_market', {index, requestId: task.id, pokemonId, cancel: false});
    } catch (error) {
      if (request !== task) return;
      finish();
      setQuoteStatus(error?.message || String(error));
    }
  }

  filters.forEach(filter => filter.addEventListener('input', () => {
    limit = pageSize;
    renderList();
  }));
  more.addEventListener('click', () => {
    limit += pageSize;
    renderList();
  });
  for (const filter of [currency, salesSort, salesPeriod, salesSource, salesSpecies]) filter.addEventListener('change', renderSales);
  for (const filter of [salesMinScore, salesMinLevel]) filter.addEventListener('input', renderSales);
  openComparables.addEventListener('click', () => {
    showSalesTab(true);
    rosterPanel.append(picker);
    comparables.showModal();
  });
  get('pokemon-market-close-comparables').addEventListener('click', () => comparables.close());
  comparables.addEventListener('close', () => {
    if (comparables.open) return;
    pickerHome.append(picker);
    if (result.hidden) list.querySelector('[aria-pressed="true"]')?.focus();
  });
  salesTab.addEventListener('click', () => showSalesTab(true));
  rosterTab.addEventListener('click', () => showSalesTab(false));
  for (const tab of [salesTab, rosterTab]) tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    showSalesTab(event.key === 'Home' || (event.key !== 'End' && tab === rosterTab), true);
  });

  function reset() {
    clearRequest();
    comparables.close();
    pickerHome.append(picker);
    salesContent.hidden = true;
    index = undefined;
    pokemon = [];
    estimates = currentReply = undefined;
    selectionId = selected = undefined;
    limit = pageSize;
    filters.forEach(filter => { filter.disabled = true; });
    for (const {timeout} of portraitRequests.values()) clearTimeout(timeout);
    portraitRequests.clear();
    spriteObserver.disconnect();
    spriteBatch = undefined;
    waitingSprites.clear();
    salePortraits.clear();
    portraits.clear();
    images.clear();
    search.value = '';
    count.textContent = '';
    result.hidden = true;
    list.hidden = more.hidden = true;
    list.replaceChildren();
    rows.replaceChildren();
    prices.replaceChildren();
    get('pokemon-market-image').src = 'pokebola.png';
    status.textContent = 'Selecione uma conta conectada.';
  }

  return {
    reset,
    refreshPurchases() {
      if (currentReply && !result.hidden) renderQuote(currentReply, false);
    },
    load(nextIndex) {
      reset();
      index = nextIndex;
      if (index != null) void queryPrice();
    },
  };
}
