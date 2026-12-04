const day = 86_400_000;
const number = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 3});
const date = new Intl.DateTimeFormat('pt-BR', {day: '2-digit', month: '2-digit'});
const currencies = {orb: 'Gemas', gold: 'Coins'};
const findText = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

const attributes = [
  ['power', 1, 2], ['level', 20, 0.8], ['potential', 0.35, 1.4],
  ['quality', 0.15, 1.2], ['iv', 12, 1], ['refinement', 3, 0.5],
  ['aoe', 1, 0.6], ['zMove', 1, 0.4],
];

function compare(owned, sale) {
  const fields = attributes.filter(([field]) => Number.isFinite(Number(owned[field]))
    && Number.isFinite(Number(sale[field])) && owned[field] != null && sale[field] != null);
  if (owned.score != null && sale.score != null && !fields.some(([field]) => ['potential', 'quality', 'iv'].includes(field))) {
    fields.push(['score', 0.35, 1.5]);
  }
  let distance = 0;
  let better = false;
  let worse = false;
  for (const [field, step, importance] of fields) {
    const tolerance = field === 'level' ? Math.max(step, sale.level * 0.1) : step;
    const diff = (owned[field] - sale[field]) / tolerance;
    distance += Math.min(4, Math.abs(diff)) * importance;
    better ||= diff >= 1;
    worse ||= diff <= -1;
  }
  const reliable = fields.some(([field]) => ['power', 'potential', 'quality', 'iv', 'score'].includes(field));
  return {distance, reliable, comparison: !reliable ? '—' : better && worse ? 'Atributos mistos'
    : better ? 'O seu é superior' : worse ? 'O seu é inferior' : 'Semelhante'};
}

function weightedQuantile(rows, total, fraction) {
  let accumulated = 0;
  for (const row of rows) {
    accumulated += row.weight;
    if (accumulated >= total * fraction) return row.price;
  }
  return rows.at(-1)?.price;
}

export function estimatePokemonPrice(owned, sales, currency, now = Date.now()) {
  const sample = sales.filter(sale => sale.currency === currency && Number.isSafeInteger(sale.price)
    && sale.price > 0 && sale.time <= now && sale.time >= now - 30 * day)
    .map(sale => {
      const comparison = compare(owned, sale);
      return {...sale, ...comparison, weight: Math.exp(-comparison.distance / 3 - (now - sale.time) / (14 * day))};
    })
    .sort((a, b) => b.price - a.price || b.time - a.time);
  const mostExpensive = sample[0];
  const rows = sample.slice(0, 30);
  const similar = sample.filter(row => row.reliable && row.distance <= 7)
    .sort((a, b) => b.weight - a.weight).slice(0, 24);
  const count = sample.length;
  const weight = similar.reduce((sum, row) => sum + row.weight, 0);
  const effective = weight ** 2 / similar.reduce((sum, row) => sum + row.weight ** 2, 0);
  if (similar.length < 3 || effective < 2) return {rows, count, mostExpensive};
  const ordered = [...similar].sort((a, b) => a.price - b.price);
  const quantile = fraction => weightedQuantile(ordered, weight, fraction);
  const low = quantile(0.25);
  const median = quantile(0.5);
  const high = quantile(0.75);
  const premium = mostExpensive.comparison === 'O seu é superior' && mostExpensive.distance <= 7
    && similar.filter(row => row.comparison === 'O seu é superior').length > similar.length / 2;
  const trial = premium ? Math.ceil(mostExpensive.price * 1.05) : null;
  const suggested = trial && Number.isSafeInteger(trial) ? trial : median;
  const periodMedian = recent => {
    const period = ordered.filter(row => (row.time >= now - 7 * day) === recent);
    return period.length >= 3 ? weightedQuantile(period, period.reduce((sum, row) => sum + row.weight, 0), 0.5) : null;
  };
  const recent = periodMedian(true);
  const previous = periodMedian(false);
  const trend = recent && previous ? (recent - previous) / previous : null;
  return {rows, count, mostExpensive, low, suggested, high, trend, premium: suggested > mostExpensive.price,
    limited: effective < 5};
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
  const currency = get('pokemon-market-currency');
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
        && terms.every(term => term.startsWith('#') ? '#' + entry.id === term
          : entry.search.includes(term) || String(entry.id).includes(term));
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
      const label = text(details, 'span', entry.location + ' · #' + entry.id);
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
    const visible = estimates[currency.value]?.rows ?? [];
    const fragment = document.createDocumentFragment();
    for (const sale of visible) {
      const row = document.createElement('tr');
      for (const value of [date.format(sale.time), format(sale.level), sale.power == null ? '—' : 'P' + sale.power,
        format(sale.score), format(sale.potential), format(sale.quality), format(sale.iv), format(sale.price), sale.comparison]) {
        row.insertCell().textContent = value;
      }
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
    get('pokemon-market-comparison-note').textContent = visible.length
      ? 'Preço bruto do anúncio na compra. A comparação usa os atributos disponíveis na ficha.'
      : 'Sem vendas comparáveis nesta moeda.';
  }

  function renderQuote(reply, scroll = true) {
    currentReply = reply;
    const {profile, sales} = reply;
    const source = pokemon.find(entry => entry.id === profile.id);
    const purchase = purchases().find(entry => entry.pokemon_id === profile.id);
    get('pokemon-market-purchase').textContent = purchase
      ? 'Comprado por ' + format(purchase.price) + ' ' + (purchase.currency === 'coins' ? 'Coins' : 'Gemas')
        + ' em ' + date.format(purchase.timestamp)
      : 'Compra sem registro por ID no hist?rico sincronizado.';
    const name = profile.name + (profile.shiny ? ' ✨' : '');
    get('pokemon-market-name').textContent = profile.nickname ? profile.nickname + ' · ' + name : name;
    get('pokemon-market-meta').textContent = [profile.location ?? source?.location, '#' + profile.id, 'Nv. ' + format(profile.level),
      profile.power == null ? '' : 'P' + profile.power,
      profile.score == null ? '' : 'Nota ' + format(profile.score),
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
      const estimate = gemsOnly ? {count: 0, rows: []} : estimatePokemonPrice(profile, sales, key);
      estimates[key] = estimate;
      const box = document.createElement('section');
      box.className = 'pokemon-market-price';
      text(box, 'h3', label);
      if (gemsOnly) {
        text(box, 'p', 'O jogo aceita anúncios deste Pokémon em Gemas.');
      } else if (estimate.suggested) {
        text(box, 'strong', format(estimate.suggested));
        text(box, 'p', estimate.premium ? 'Teste acima do maior anúncio comprado'
          : 'Preço sugerido pela mediana das vendas semelhantes');
        text(box, 'p', 'Faixa central observada ' + format(estimate.low) + '–' + format(estimate.high));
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
        if (estimate.limited) text(box, 'p', 'Amostra limitada');
      } else {
        text(box, 'p', estimate.count ? 'Poucas vendas semelhantes para sugerir um preço.' :
          incomplete.has(key) ? 'Consulta indisponível. Tente precificar novamente.' : 'Sem vendas comparáveis nos últimos 30 dias.');
      }
      if (estimate.mostExpensive) {
        text(box, 'p', 'Maior anúncio comprado na amostra: ' + format(estimate.mostExpensive.price)
          + ' · ' + estimate.mostExpensive.comparison + ' · ' + estimate.count + ' vendas');
      }
      if (purchase && estimate.suggested && purchase.currency === (key === 'gold' ? 'coins' : 'gems')) {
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
    comparables.hidden = !estimates.orb.count && !estimates.gold.count;
    if (scroll) comparables.open = false;
    if (scroll) currency.value = estimates.orb.count ? 'orb' : 'gold';
    renderSales();
    status.textContent = 'Vendas concluídas no PokéIdle nos últimos 30 dias.';
    if (scroll) result.scrollIntoView({block: 'nearest'});
  }

  async function queryPrice(pokemonId = null) {
    clearRequest();
    result.hidden = true;
    if (index == null) return;
    status.textContent = pokemonId ? 'Consultando vendas em Gemas e Coins…' : 'Carregando a Equipe e a Coleção…';
    const task = {index, id: ++sequence};
    request = task;
    task.timeout = setTimeout(() => {
      clearRequest();
      status.textContent = 'O Mercado demorou para responder. Tente novamente.';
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
        if (reply.error) status.textContent = reply.error;
        else if (Array.isArray(reply.pokemon)) {
          selectionId = reply.requestId;
          pokemon = reply.pokemon.filter(entry => typeof entry?.name === 'string' && Number.isSafeInteger(entry.id))
            .map(entry => ({...entry, search: findText(entry.name + ' ' + (entry.nickname ?? ''))}));
          filters.forEach(filter => { filter.disabled = false; });
          status.textContent = pokemon.length ? 'Selecione um Pokémon para precificar.' : '';
          renderList();
        } else if (reply.profile && Array.isArray(reply.sales)) renderQuote(reply);
        else status.textContent = 'O Mercado do PokéIdle retornou uma resposta inválida.';
      }).then(() => true, () => false);
      const ready = await listening;
      if (request !== task) return;
      if (!ready) throw new Error('Não foi possível receber as vendas. Reabra o Deck.');
      task.sent = true;
      await invoke('request_pokemon_market', {index, requestId: task.id, pokemonId, cancel: false});
    } catch (error) {
      if (request !== task) return;
      finish();
      status.textContent = error?.message || String(error);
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
  currency.addEventListener('change', renderSales);

  function reset() {
    clearRequest();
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
