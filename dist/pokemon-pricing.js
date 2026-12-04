const day = 86_400_000;
const number = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 3});
const date = new Intl.DateTimeFormat('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric'});
const currencies = {orb: 'Gemas', gold: 'Coins'};
const findText = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

const attributes = [
  ['level', 10, 3.5], ['score', 0.3, 3.5], ['power', 1, 1],
  ['potential', 0.5, 0.6], ['quality', 0.15, 0.4], ['iv', 12, 0.3],
  ['refinement', 3, 0.4], ['aoe', 1, 0.4], ['zMove', 1, 0.3],
];
const primaryAttributes = ['level', 'score'];

function priceAdjustment(owned, sale, sharedFields, clearlySuperior) {
  let adjustment = 0;
  if (sharedFields.has('level')) {
    adjustment += Math.log((owned.level + 20) / (sale.level + 20));
  }
  if (sharedFields.has('score')) adjustment += Math.log(1.3) * (owned.score - sale.score) / 0.5;
  if (sharedFields.has('power')) {
    const powerAdjustment = Math.log(1.12) * (owned.power - sale.power);
    adjustment += clearlySuperior ? Math.max(-0.25 * adjustment, powerAdjustment) : powerAdjustment;
  }
  return Math.exp(Math.max(-Math.log(4), Math.min(Math.log(clearlySuperior ? 6 : 4), adjustment)));
}

function compare(owned, sale) {
  const sharedFields = new Set(attributes.filter(([field]) => Number.isFinite(owned[field])
    && Number.isFinite(sale[field])).map(([field]) => field));
  const shared = primaryAttributes.filter(field => sharedFields.has(field)).length;
  let distance = 0;
  let close = shared === primaryAttributes.length;
  let better = false;
  let worse = false;
  for (const [field, step, importance] of attributes) {
    if (!sharedFields.has(field) || (field === 'potential' && sharedFields.has('score'))) continue;
    const tolerance = field === 'level' ? Math.max(step, Math.max(owned.level, sale.level) * 0.1) : step;
    const diff = (owned[field] - sale[field]) / tolerance;
    if (primaryAttributes.includes(field) && Math.abs(diff) > 1 + 1e-9) close = false;
    distance += Math.min(4, Math.abs(diff)) * importance;
    better ||= diff >= 1;
    worse ||= diff <= -1;
  }
  const clearlySuperior = shared === primaryAttributes.length && !close
    && owned.level >= sale.level && owned.score >= sale.score;
  return {
    distance, shared, close, clearlySuperior, adjustment: priceAdjustment(owned, sale, sharedFields, clearlySuperior),
    comparison: shared < 2 ? 'Ficha incompleta' : better && worse ? 'Atributos mistos'
      : better ? 'O seu é superior' : worse ? 'O seu é inferior' : 'Semelhante',
  };
}

function weightedQuantile(rows, total, fraction) {
  let accumulated = 0;
  for (const row of rows) {
    accumulated += row.weight;
    if (accumulated >= total * fraction) return row.adjustedPrice;
  }
  return rows.at(-1)?.adjustedPrice;
}

export function estimatePokemonPrice(owned, sales, currency, now = Date.now()) {
  const rows = sales.filter(sale => sale.currency === currency && Number.isSafeInteger(sale.price)
    && sale.price > 0 && Number.isFinite(sale.time) && sale.time <= now && sale.time >= now - 90 * day)
    .map(sale => {
      const comparison = compare(owned, sale);
      const age = (now - sale.time) / day;
      const coverage = [0.05, 0.25, 1][comparison.shared];
      const weight = coverage * Math.exp(-comparison.distance / 5 - age / 14);
      const adjustedPrice = Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.round(sale.price * comparison.adjustment)));
      return {...sale, ...comparison, adjustedPrice, weight, age};
    })
    .sort((a, b) => b.time - a.time);
  const count = rows.length;
  if (!count) return {rows, count};
  const close = rows.filter(row => row.close);
  const recent = close.filter(row => row.age <= 30);
  const sample = recent.length >= 3 ? recent : close.length >= 3 ? close : rows;
  const ordered = [...sample].sort((a, b) => b.weight - a.weight).slice(0, 24)
    .sort((a, b) => a.adjustedPrice - b.adjustedPrice);
  const weight = ordered.reduce((sum, row) => sum + row.weight, 0);
  const effective = weight ** 2 / ordered.reduce((sum, row) => sum + row.weight ** 2, 0);
  const quantile = fraction => weightedQuantile(ordered, weight, fraction);
  const periodMedian = (start, end) => {
    const period = ordered.filter(row => row.close && row.age >= start && row.age < end);
    return period.length >= 3 ? weightedQuantile(period, period.reduce((sum, row) => sum + row.weight, 0), 0.5) : null;
  };
  const lastWeek = periodMedian(0, 7);
  const previousWeek = periodMedian(7, 14);
  const trend = lastWeek && previousWeek ? (lastWeek - previousWeek) / previousWeek : null;
  const extrapolated = ordered.every(row => row.clearlySuperior);
  return {
    rows, count, used: ordered.length, suggested: quantile(0.5),
    low: quantile(0.25), high: quantile(0.75), trend,
    extrapolated, limited: sample !== recent || effective < 5,
  };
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
    const cutoff = Date.now() - Number(salesPeriod.value) * day;
    const minimumScore = salesMinScore.valueAsNumber;
    const minimumLevel = salesMinLevel.valueAsNumber;
    const visible = estimates[key].rows.filter(row => row.time >= cutoff
      && (!Number.isFinite(minimumScore) || (Number.isFinite(row.score) && row.score >= minimumScore))
      && (!Number.isFinite(minimumLevel) || (Number.isFinite(row.level) && row.level >= minimumLevel)));
    const sorters = {
      score: (a, b) => (b.score ?? -1) - (a.score ?? -1),
      'price-high': (a, b) => b.price - a.price,
      'price-low': (a, b) => a.price - b.price,
    };
    const order = sorters[salesSort.value];
    if (order) visible.sort((a, b) => order(a, b) || b.time - a.time);
    const fragment = document.createDocumentFragment();
    for (const sale of visible) {
      const row = document.createElement('tr');
      for (const value of [date.format(sale.time), format(sale.price), format(sale.adjustedPrice), format(sale.score), format(sale.level),
        sale.power == null ? '—' : 'P' + sale.power, format(sale.potential), format(sale.quality), format(sale.iv), sale.comparison]) {
        row.insertCell().textContent = value;
      }
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
    get('pokemon-market-comparison-note').textContent = visible.length
      ? format(visible.length) + (visible.length === 1 ? ' venda' : ' vendas') + (incomplete.has(key) ? ' · consulta parcial' : '')
      : incomplete.has(key) ? 'Histórico incompleto para esta moeda.' : 'Nenhuma venda nos filtros selecionados.';
  }

  function renderQuote(reply, scroll = true) {
    currentReply = reply;
    const {profile, sales} = reply;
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
    for (const [key, label] of Object.entries(currencies)) {
      const gemsOnly = key === 'gold' && profile.gemsOnly;
      const estimate = estimatePokemonPrice(pricingProfile, sales, key);
      estimates[key] = estimate;
      const matchingPurchase = purchase?.currency === (key === 'gold' ? 'coins' : 'gems') ? purchase : null;
      const box = document.createElement('section');
      box.className = 'pokemon-market-price';
      text(box, 'h3', label);
      if (gemsOnly) {
        text(box, 'p', 'O jogo aceita anúncios deste Pokémon em Gemas.');
      } else if (estimate.suggested) {
        text(box, 'strong', format(estimate.suggested));
        text(box, 'p', 'Preço sugerido · ' + estimate.used + (estimate.used === 1 ? ' venda' : ' vendas') + ' na estimativa');
        if (estimate.low !== estimate.high) text(box, 'p', 'Faixa ajustada ' + format(estimate.low) + '–' + format(estimate.high));
        if (estimate.extrapolated) text(box, 'p', 'Preço extrapolado · seu Pokémon tem nível e nota superiores ou iguais aos da amostra, com diferença relevante em pelo menos um deles.');
        if (estimate.trend != null) text(box, 'p', estimate.trend >= 0.1 ? 'Vender na alta · vendas recentes acima da faixa anterior'
          : estimate.trend <= -0.1 ? 'Mercado na baixa · vale aguardar se puder'
          : 'Preços recentes estáveis na amostra');
        else text(box, 'p', 'Poucos dados para avaliar alta ou baixa.');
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
        if (estimate.limited || incomplete.has(key)) text(box, 'p', 'Estimativa indicativa · confiança baixa');
      } else if (matchingPurchase) {
        text(box, 'p', 'Referência da sua compra · ' + format(matchingPurchase.price));
      } else {
        text(box, 'p', incomplete.has(key) ? 'Consulta indisponível. Tente precificar novamente.' : 'Sem vendas comparáveis no histórico consultado.');
      }
      if (estimate.count) {
        const highest = estimate.rows.reduce((highest, row) => row.price > highest.price ? row : highest);
        text(box, 'p', 'Maior venda observada · ' + format(highest.price) + ' · ' + highest.comparison);
      }
      if (!gemsOnly && matchingPurchase && estimate.suggested) {
        const price = estimate.suggested;
        const fee = reply.goldFeePct;
        const net = key === 'gold' && Number.isFinite(fee) && fee >= 0 && fee <= 100
          ? Math.floor(price * (1 - fee / 100)) : null;
        const margin = (net ?? price) - purchase.price;
        if (net != null) text(box, 'p', margin > 0 ? 'Revenda com lucro estimado de ' + format(margin) + ' após a taxa.'
          : margin < 0 ? 'Vale aguardar para revenda · prejuízo estimado de ' + format(-margin) + ' após a taxa.'
          : 'Empata com o custo de compra após a taxa.');
        else text(box, 'p', margin > 0 ? 'Acima do custo em ' + format(margin) + ' antes da taxa do mercado.'
          : margin < 0 ? 'Vale aguardar para revenda · ' + format(-margin) + ' abaixo do custo antes da taxa.'
          : 'No custo de compra · a taxa do mercado reduz o retorno.');
      }
      if (incomplete.has(key) && estimate.count) text(box, 'p', 'Consulta parcial');
      prices.append(box);
    }
    if (scroll && !estimates[currency.value].count) currency.value = estimates.orb.count ? 'orb' : 'gold';
    salesContent.hidden = false;
    salesStatus.textContent = name;
    renderSales();
    status.textContent = 'Histórico de vendas concluídas consultado.';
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
    setQuoteStatus(pokemonId ? 'Consultando vendas em Gemas e Coins…' : 'Carregando a Equipe e a Coleção…');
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
  for (const filter of [currency, salesSort, salesPeriod]) filter.addEventListener('change', renderSales);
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
