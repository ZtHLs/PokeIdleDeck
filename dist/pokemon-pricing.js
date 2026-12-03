const day = 86_400_000;
const number = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 3});
const percentage = new Intl.NumberFormat('pt-BR', {style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero'});
const date = new Intl.DateTimeFormat('pt-BR', {day: '2-digit', month: '2-digit'});
const currencies = {orb: 'Gemas', gold: 'Coins'};
const findText = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

function attributeDelta(owned, sale) {
  const difference = field => Number.isFinite(owned[field]) && Number.isFinite(sale[field]) ? owned[field] - sale[field] : 0;
  const hasPotential = Number.isFinite(owned.potential) && Number.isFinite(sale.potential);
  const hasQuality = Number.isFinite(owned.quality) && Number.isFinite(sale.quality);
  const hasIV = Number.isFinite(owned.iv) && Number.isFinite(sale.iv);
  const potential = hasPotential ? 0.12 * difference('potential')
    : !hasQuality && !hasIV ? 0.24 * difference('score') : 0;
  const quality = 0.42 * difference('quality');
  const iv = 0.005 * difference('iv');
  const level = owned.level && sale.level ? Math.log((owned.level + 25) / (sale.level + 25)) : 0;
  const power = difference('power');
  const refinement = difference('refinement');
  const aoe = Number(Boolean(owned.aoe)) - Number(Boolean(sale.aoe));
  const zMove = Number(Boolean(owned.zMove)) - Number(Boolean(sale.zMove));
  return {
    shift: Math.max(-Math.log(3), Math.min(Math.log(3), potential + quality + iv + 0.32 * level + 0.28 * power + 0.04 * refinement + 0.20 * aoe + 0.12 * zMove)),
    distance: Math.abs(potential) + Math.abs(quality) + Math.abs(iv) + 0.45 * Math.abs(level) + 0.6 * Math.abs(power) + 0.04 * Math.abs(refinement)
      + 0.35 * Math.abs(aoe) + 0.25 * Math.abs(zMove),
  };
}

function weightedQuantile(rows, weight, fraction) {
  let accumulated = 0;
  for (const row of rows) {
    accumulated += row.weight;
    if (accumulated >= weight * fraction) return row.adjusted;
  }
  return rows.at(-1).adjusted;
}

export function estimatePokemonPrice(owned, sales, currency, now = Date.now()) {
  const rows = sales.filter(sale => sale.currency === currency && Number.isSafeInteger(sale.price)
    && sale.price > 0 && sale.time <= now && sale.time >= now - 30 * day
    && sale.level && [sale.score, sale.potential, sale.power, sale.quality, sale.iv].some(Number.isFinite))
    .map(sale => {
      const {shift, distance} = attributeDelta(owned, sale);
      return {
        ...sale, shift, distance,
        weight: Math.exp(-2 * distance - (now - sale.time) / (10 * day)),
        adjusted: Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.round(sale.price * Math.exp(shift)))),
      };
    })
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 30);
  const count = rows.length;
  const weight = rows.reduce((sum, row) => sum + row.weight, 0);
  const effective = weight ** 2 / rows.reduce((sum, row) => sum + row.weight ** 2, 0);
  if (count < 3 || effective < 2 || rows[0].distance > 2) return {rows, count};
  const ordered = [...rows].sort((a, b) => a.adjusted - b.adjusted);
  const quantile = fraction => weightedQuantile(ordered, weight, fraction);
  const factor = Math.exp(rows.reduce((sum, row) => sum + row.shift * row.weight, 0) / weight);
  return {rows, count, low: quantile(0.25), suggested: quantile(0.5), high: quantile(0.75),
    factor, limited: effective < 5 || rows[0].distance > 0.8};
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

export function createPokemonPricing(get, invoke, events) {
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
  let listening;
  let selectionId;
  let selected;
  const pageSize = 32;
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
      const name = a.name.localeCompare(b.name, 'pt-BR');
      const score = (b.score ?? -1) - (a.score ?? -1);
      const level = (b.level ?? 0) - (a.level ?? 0);
      if (sort.value === 'name') return name || score || level;
      if (sort.value === 'level') return level || score || name;
      return score || level || name;
    });
    const fragment = document.createDocumentFragment();
    images = new Map();
    for (const entry of matches.slice(0, limit)) {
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
      fragment.append(card);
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
        format(sale.score), format(sale.potential), format(sale.quality), format(sale.iv), format(sale.price), format(sale.adjusted)]) {
        row.insertCell().textContent = value;
      }
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
    get('pokemon-market-comparison-note').textContent = visible.length
      ? 'O ajuste compara nível, IVs, potencial, qualidade e outros atributos disponíveis.'
      : 'Sem vendas comparáveis nesta moeda.';
  }

  function renderQuote(reply) {
    const {profile, sales} = reply;
    const source = pokemon.find(entry => entry.id === profile.id);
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
        text(box, 'p', 'Preço sugerido · Faixa ' + format(estimate.low) + '–' + format(estimate.high));
        const adjustment = estimate.factor - 1;
        text(box, 'p', (Math.abs(adjustment) < 0.025 ? 'Atributos próximos aos das vendas' :
          'Ajuste pelos atributos ' + percentage.format(adjustment)) + ' · ' + estimate.count + ' vendas');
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
      if (incomplete.has(key) && estimate.count) text(box, 'p', 'Consulta parcial');
      prices.append(box);
    }
    comparables.hidden = !estimates.orb.count && !estimates.gold.count;
    comparables.open = false;
    currency.value = estimates.orb.count ? 'orb' : 'gold';
    renderSales();
    status.textContent = 'Vendas concluídas no PokéIdle nos últimos 30 dias.';
    result.scrollIntoView({block: 'nearest'});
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
    estimates = undefined;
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
    load(nextIndex) {
      reset();
      index = nextIndex;
      if (index != null) void queryPrice();
    },
  };
}
