import './market-pricing-model.js';

const has = Number.isFinite;
const day = 86_400_000;
const number = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 3});
const date = new Intl.DateTimeFormat('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric'});
const currencies = {orb: 'Gemas', gold: 'Coins'};
const findText = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

const {estimatePokemonPrice, assessPokemonMarket} = globalThis.IdleDeckMarketPricing;
export {estimatePokemonPrice};

export function pokemonMarketSignal(estimate, options) {
  return assessPokemonMarket(estimate, options).label;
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
  const reference = get('pokemon-market-reference');
  const referenceImage = get('pokemon-market-reference-image');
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
  const salesMinPrices = {gold: get('pokemon-market-min-coins'), orb: get('pokemon-market-min-gems')};
  const rows = get('pokemon-market-rows');
  let index;
  let request;
  let sequence = 0;
  let pokemon = [];
  let estimates;
  let incomplete;
  let listingsIncomplete;
  let currentReply;
  let referenceId;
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

  function renderReference(profile, portrait) {
    referenceId = profile?.id;
    reference.hidden = !profile;
    if (!profile) return;
    const name = profile.name + (profile.shiny ? ' ✨' : '');
    get('pokemon-market-reference-name').textContent = profile.nickname ? profile.nickname + ' · ' + name : name;
    get('pokemon-market-reference-level').textContent = format(profile.level);
    get('pokemon-market-reference-score').textContent = format(profile.score);
    get('pokemon-market-reference-pvp').textContent = format(profile.pvpPower);
    get('pokemon-market-reference-pve').textContent = format(profile.pvePower);
    referenceImage.src = spriteUrl(portrait) ?? portraits.get(profile.id) ?? salePortraits.get(profile.look) ?? 'pokebola.png';
    if (profile.look && !spriteUrl(portrait) && !portraits.get(profile.id) && !salePortraits.has(profile.look)) {
      if (!waitingSprites.has(profile.look)) waitingSprites.set(profile.look, new Set());
      waitingSprites.get(profile.look).add(referenceImage);
      referenceImage.dataset.look = String(profile.look);
      loadSaleSprites();
    } else delete referenceImage.dataset.look;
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
        for (const img of waitingSprites.get(id) ?? []) {
          if (src && img.isConnected && Number(img.dataset.look) === id) img.src = src;
        }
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
        if (source && referenceId === id && !spriteUrl(currentReply?.portrait)) referenceImage.src = source;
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
      'Nota', 'IV', 'Nível', 'Poder PvP', 'Poder PvE', 'Atributos', 'Comparação'];
    const heading = get('pokemon-market-columns');
    heading.replaceChildren();
    for (const name of headers) {
      const cell = text(heading, 'th', name);
      cell.scope = 'col';
    }
    const cutoff = Date.now() - Number(salesPeriod.value) * day;
    const minimumScore = salesMinScore.valueAsNumber;
    const minimumLevel = salesMinLevel.valueAsNumber;
    const minimumPrice = salesMinPrices[key].valueAsNumber;
    const visible = estimate.rows.filter(row => (row.active || row.time >= cutoff)
      && (salesSource.value !== 'active' || row.active)
      && (salesSource.value !== 'sold' || !row.active)
      && (salesSpecies.value !== 'other' || !row.sameSpecies)
      && (salesSpecies.value !== 'same' || row.sameSpecies)
      && (!Number.isFinite(minimumPrice) || row.price >= minimumPrice)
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
    const comparedFields = new Map([['Nota', 'score'], ['IV', 'iv'], ['Nível', 'level'], ['Poder PvP', 'pvpPower'], ['Poder PvE', 'pvePower']]);
    for (const sale of visible) {
      const row = document.createElement('tr');
      const origin = sale.active ? 'Anúncio ativo' : 'Venda concluída';
      const price = format(sale.price);
      const upgrades = [sale.refinement > 0 ? '+' + sale.refinement : '', sale.aoe ? 'AoE' : '',
        sale.zMove ? 'Z-Move' : ''].filter(Boolean).join(' · ');
      const attributes = [sale.power == null ? '' : 'P' + sale.power,
        has(sale.potential) ? 'Pot. ' + format(sale.potential) : '',
        has(sale.quality) ? 'Qual. ' + format(sale.quality) : '',
        upgrades].filter(Boolean).join(' · ');
      const values = [origin, (sale.name || (sale.sameSpecies && estimate.profile.name) || ('Espécie #' + (sale.speciesId ?? '?'))) + (sale.shiny ? ' ✨' : ''),
        ...(showListings ? [sale.active ? price : '—',
          sale.active && has(sale.listedAt) ? date.format(sale.listedAt) : '—'] : []),
        ...(showSales ? [sale.active ? '—' : price, sale.active ? '—' : date.format(sale.time)] : []),
        format(sale.score), format(sale.iv), format(sale.level),
        format(sale.pvpPower), format(sale.pvePower), attributes || '—',
        sale.comparison + (estimate.sample.has(sale) ? ' · Usado na estimativa' : '')];
      values.forEach((value, index) => {
        const cell = row.insertCell();
        cell.dataset.label = headers[index];
        cell.textContent = value;
        const field = comparedFields.get(headers[index]);
        const measured = sale[field];
        const target = estimate.profile[field];
        if (field && has(measured) && has(target) && measured !== target) {
          const above = measured > target;
          cell.classList.add(above ? 'comparable-above' : 'comparable-below');
          cell.title = above ? 'Acima do Pokémon selecionado' : 'Abaixo do Pokémon selecionado';
        }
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
    const pricingProfile = {...profile, level: profile.level ?? source?.level, score: profile.score ?? source?.score,
      pvpPower: profile.pvpPower ?? source?.pvpPower, pvePower: profile.pvePower ?? source?.pvePower};
    renderReference(pricingProfile, reply.portrait);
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
    salesStatus.textContent = '';
    renderSales();
    status.textContent = 'Anúncios e histórico de vendas consultados.';
    if (scroll && !comparables.open) result.scrollIntoView({block: 'nearest'});
  }

  async function queryPrice(pokemonId = null) {
    clearRequest();
    result.hidden = true;
    currentReply = undefined;
    estimates = undefined;
    renderReference(pokemon.find(entry => entry.id === pokemonId));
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
  for (const filter of [salesMinScore, salesMinLevel, ...Object.values(salesMinPrices)]) filter.addEventListener('input', renderSales);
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
    renderReference();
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
