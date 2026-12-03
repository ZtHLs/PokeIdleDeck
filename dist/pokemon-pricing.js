const day = 86_400_000;
const number = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 3});
const percentage = new Intl.NumberFormat('pt-BR', {style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero'});
const date = new Intl.DateTimeFormat('pt-BR', {day: '2-digit', month: '2-digit'});
const currencies = {orb: 'Gemas', gold: 'Coins'};
const findText = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

function attributeDelta(owned, sale) {
  const difference = field => Number.isFinite(owned[field]) && Number.isFinite(sale[field]) ? owned[field] - sale[field] : 0;
  const hasScores = Number.isFinite(owned.score) && Number.isFinite(sale.score);
  const birth = hasScores ? 0.24 * difference('score')
    : 0.42 * difference('quality') + 0.005 * difference('iv');
  const level = owned.level && sale.level ? Math.log((owned.level + 100) / (sale.level + 100)) : 0;
  const power = difference('power');
  const refinement = difference('refinement');
  const aoe = Number(Boolean(owned.aoe)) - Number(Boolean(sale.aoe));
  const zMove = Number(Boolean(owned.zMove)) - Number(Boolean(sale.zMove));
  return {
    shift: Math.max(-Math.log(3), Math.min(Math.log(3), birth + 0.32 * level + 0.28 * power + 0.04 * refinement + 0.20 * aoe + 0.12 * zMove)),
    distance: Math.abs(birth) + 0.45 * Math.abs(level) + 0.6 * Math.abs(power) + 0.04 * Math.abs(refinement)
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
    && sale.level && [sale.score, sale.power, sale.quality, sale.iv].some(Number.isFinite))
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
  const picker = get('pokemon-market-picker');
  const button = get('pokemon-market-price');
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

  function finish() {
    clearTimeout(request?.timeout);
    request = undefined;
    button.disabled = !picker.value;
  }

  function clearRequest() {
    if (request?.sent) {
      invoke('request_pokemon_market', {index: request.index, requestId: request.id, pokemonId: null, cancel: true}).catch(() => {});
    }
    finish();
  }

  function renderPicker() {
    const previous = picker.value;
    const query = findText(search.value.trim());
    const options = [new Option('Escolher Pokémon', '')];
    let matching = 0;
    for (const location of ['Equipe', 'Coleção']) {
      const group = document.createElement('optgroup');
      group.label = location;
      for (const entry of pokemon) {
        if (entry.location !== location || !findText(entry.name + ' ' + (entry.nickname ?? '') + ' #' + entry.id).includes(query)) continue;
        matching++;
        if (matching > 60 && String(entry.id) !== previous) continue;
        const label = [entry.name + (entry.shiny ? ' ✨' : ''), 'Nv. ' + format(entry.level), 'Nota ' + format(entry.score), entry.nickname,
          Number.isFinite(entry.power) ? 'P' + entry.power : '', '#' + entry.id].filter(Boolean).join(' · ');
        group.append(new Option(label, String(entry.id)));
      }
      if (group.children.length) options.push(group);
    }
    picker.replaceChildren(...options);
    picker.value = previous;
    if (picker.selectedIndex < 0) picker.value = '';
    picker.disabled = options.length === 1;
    button.disabled = picker.disabled || !picker.value || Boolean(request);
    if (picker.value !== previous) {
      clearRequest();
      result.hidden = true;
    }
    status.textContent = pokemon.length
      ? (picker.disabled ? 'Nenhum Pokémon corresponde à busca.' : matching > 60
        ? number.format(matching) + ' Pokémon encontrados. Use a busca para refinar a lista.'
        : 'Escolha um Pokémon da Equipe ou Coleção.')
      : 'Esta conta está sem Pokémon na Equipe ou Coleção.';
  }

  function renderSales() {
    if (!estimates) return;
    const visible = estimates[currency.value]?.rows ?? [];
    const fragment = document.createDocumentFragment();
    for (const sale of visible) {
      const row = document.createElement('tr');
      for (const value of [date.format(sale.time), format(sale.level), sale.power == null ? '—' : 'P' + sale.power,
        format(sale.score), format(sale.quality), format(sale.iv), format(sale.price), format(sale.adjusted)]) {
        row.insertCell().textContent = value;
      }
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
    get('pokemon-market-comparison-note').textContent = visible.length
      ? 'O preço ajustado considera as diferenças de atributos em relação ao seu Pokémon.'
      : 'Sem vendas comparáveis nesta moeda.';
  }

  function renderQuote(reply) {
    const {profile, sales} = reply;
    const source = pokemon.find(entry => entry.id === profile.id);
    const name = profile.name + (profile.shiny ? ' ✨' : '');
    get('pokemon-market-name').textContent = profile.nickname ? profile.nickname + ' · ' + name : name;
    get('pokemon-market-meta').textContent = [source?.location, '#' + profile.id, 'Nv. ' + format(profile.level),
      profile.power == null ? '' : 'P' + profile.power,
      profile.score == null ? '' : 'Nota ' + format(profile.score),
      profile.quality == null ? '' : 'Qual. ' + format(profile.quality),
      profile.iv == null ? '' : 'IV ' + format(profile.iv),
      profile.aoe ? 'AoE' : '', profile.zMove ? 'Z-Move' : '',
      profile.refinement > 0 ? 'Refino +' + profile.refinement : '',
    ].filter(Boolean).join(' · ');
    const image = get('pokemon-market-image');
    image.src = typeof reply.portrait === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(reply.portrait)
      ? reply.portrait : 'pokebola.png';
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
  }

  async function query(pokemonId) {
    clearRequest();
    result.hidden = true;
    if (index == null) return;
    status.textContent = pokemonId ? 'Consultando vendas em Gemas e Coins…' : 'Carregando a Equipe e a Coleção…';
    button.disabled = true;
    const task = {index, id: ++sequence};
    request = task;
    try {
      listening ??= events.listen('deck-pokemon-market', ({payload: [account, reply]}) => {
        if (!request || account !== request.index || reply?.requestId !== request.id) return;
        finish();
        if (reply.error) status.textContent = reply.error;
        else if (Array.isArray(reply.pokemon)) {
          pokemon = reply.pokemon.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || b.level - a.level);
          renderPicker();
        } else if (reply.profile && Array.isArray(reply.sales)) renderQuote(reply);
        else status.textContent = 'O Mercado do PokéIdle retornou uma resposta inválida.';
      }).then(() => true, () => false);
      const ready = await listening;
      if (request !== task) return;
      if (!ready) throw new Error('Não foi possível receber as vendas. Reabra o Deck.');
      task.timeout = setTimeout(() => {
        clearRequest();
        status.textContent = 'O Mercado demorou para responder. Tente novamente.';
      }, 14_000);
      task.sent = true;
      await invoke('request_pokemon_market', {index, requestId: task.id, pokemonId, cancel: false});
    } catch (error) {
      if (request !== task) return;
      finish();
      status.textContent = error?.message || String(error);
    }
  }

  search.addEventListener('input', renderPicker);
  picker.addEventListener('change', () => {
    clearRequest();
    result.hidden = true;
    status.textContent = picker.value ? 'Consulte as vendas para estimar o preço.' : 'Escolha um Pokémon da Equipe ou Coleção.';
  });
  button.addEventListener('click', () => { if (picker.value) void query(Number(picker.value)); });
  currency.addEventListener('change', renderSales);

  function reset() {
    clearRequest();
    index = undefined;
    pokemon = [];
    estimates = undefined;
    picker.replaceChildren(new Option('Escolher Pokémon', ''));
    picker.value = '';
    picker.disabled = button.disabled = true;
    search.value = '';
    result.hidden = true;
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
      if (index != null) void query(null);
    },
  };
}
