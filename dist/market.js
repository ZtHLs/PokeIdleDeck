import {createPokemonPricing} from './pokemon-pricing.js';

const maxQuoteAgeMs = 60 * 60_000;
const number = new Intl.NumberFormat('pt-BR');
const shortNumber = new Intl.NumberFormat('pt-BR', {notation: 'compact', maximumFractionDigits: 2});
const date = new Intl.DateTimeFormat('pt-BR', {day: '2-digit', month: '2-digit'});
const percent = new Intl.NumberFormat('pt-BR', {style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero'});
const clock = new Intl.DateTimeFormat('pt-BR', {dateStyle: 'short', timeStyle: 'short'});
const searchKey = value => value.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');

export function assessSale(quote, updated, now = Date.now(), sales) {
  const neutral = {tone: 'neutral', target: null};
  if (!quote && !sales?.length) return {...neutral, label: 'Sem cotação'};
  if (!updated || now - updated > maxQuoteAgeMs) return {...neutral, label: 'Cotação antiga'};
  const {lowest, average, volume} = quote ?? {};
  const prices = sales?.map(sale => sale.unitPrice).filter(price => Number.isSafeInteger(price) && price > 0)
    .sort((a, b) => a - b);
  const sufficient = prices?.length >= 3;
  const quantile = fraction => prices[Math.round((prices.length - 1) * fraction)];
  const reference = sufficient ? quantile(0.5) : average;
  if (!reference || (!sufficient && (volume ?? 0) < 7)) return {...neutral, label: 'Poucas vendas'};
  const target = lowest ?? reference;
  if (!lowest) return {...neutral, target, label: 'Sem anúncios ativos'};
  const difference = (target - reference) / reference;
  if (difference >= 0.1) return {tone: 'sell', target, difference, label: 'Mercado na alta'};
  if (difference <= -0.1) return {tone: 'wait', target, difference, label: 'Mercado na baixa'};
  return {...neutral, target, difference, label: 'Dentro da faixa habitual'};
}

export function createMarketPanel(get, invoke, events, purchasesForAccount, loadAssistant) {
  const account = get('market-account');
  const currency = get('market-currency');
  const itemsMode = get('market-items-mode');
  const pokemonMode = get('market-pokemon-mode');
  const assistantMode = get('market-assistant-mode');
  const assistantView = get('market-assistant');
  const refresh = get('market-refresh');
  const search = get('market-search');
  const status = get('market-status');
  const table = get('market-table');
  const rows = get('market-rows');
  const itemDetails = get('market-item-details');
  const itemHistory = get('market-item-history');
  const itemResult = get('market-item-result');
  const pokemon = createPokemonPricing(get, invoke, events, () => purchasesForAccount(Number(account.value)));
  const pokemonView = get('market-pokemon');
  let pricing = false;
  let assisting = false;
  let trainerName = null;
  let accountNames = new Map();
  let sequence = 0;
  let request;
  let owned;
  let updated;
  let quoteError;
  let goldFeePct;
  let itemRequest;
  let selection;
  let itemReply;
  let ranked;
  const listening = events.listen('deck-market-quotes', ({payload: [index, reply]}) => {
    if (!request || request.index !== index || request.requestId !== reply?.requestId) return;
    if (!reply.pending) finishRequest();
    if (reply.error || !Array.isArray(reply.items) || (reply.updated != null && !Number.isSafeInteger(reply.updated))) {
      showError(reply.error || 'O Mercado do PokéIdle retornou uma resposta inválida.');
      return;
    }
    owned = reply.items.filter(item => typeof item?.name === 'string' && Number.isSafeInteger(item.quantity))
      .map(item => ({...item, search: searchKey(item.name + ' ' + (item.note ?? ''))}));
    updated = reply.updated;
    goldFeePct = reply.goldFeePct;
    ranked = undefined;
    render();
    renderItemDetails();
  }).then(() => true, () => false);

  const itemListening = events.listen('deck-pokemon-market', ({payload: [index, reply]}) => {
    if (!itemRequest || itemRequest.id !== reply?.requestId || itemRequest.index !== index) return;
    clearTimeout(itemRequest.timeout);
    itemRequest = undefined;
    itemReply = reply;
    renderItemDetails();
  }).then(() => true, () => false);

  function clearItem() {
    if (itemRequest) {
      const {id, index, timeout} = itemRequest;
      clearTimeout(timeout);
      invoke('request_pokemon_market', {index, requestId: id, cancel: true}).catch(() => {});
    }
    itemRequest = selection = itemReply = undefined;
    itemDetails.hidden = true;
    itemHistory.replaceChildren();
  }

  async function inspectItem(item) {
    clearItem();
    selection = item;
    const task = {id: ++sequence + 1_000_000, index: Number(account.value)};
    itemRequest = task;
    renderItemDetails();
    itemDetails.scrollIntoView({block: 'nearest'});
    const fail = message => {
      if (itemRequest !== task) return;
      clearTimeout(task.timeout);
      itemRequest = undefined;
      itemReply = {error: message};
      renderItemDetails();
    };
    task.timeout = setTimeout(() => fail('O histórico demorou para responder.'), 12_000);
    try {
      const ready = await itemListening;
      if (itemRequest !== task) return;
      if (!ready) throw new Error('Não foi possível receber o histórico. Reabra o Deck.');
      await invoke('request_pokemon_market', {index: task.index, requestId: task.id, itemId: item.id, cancel: false});
    } catch (error) {
      fail(error?.message || String(error));
    }
  }

  function renderItemDetails() {
    if (!selection || pricing) return;
    const mode = currency.value;
    const coin = mode === 'gold' ? 'Coins' : 'Gemas';
    const item = owned?.find(entry => entry.id === selection.id && entry.instanceId === selection.instanceId) ?? selection;
    get('market-item-title').textContent = item.name + ' · ' + coin;
    itemDetails.hidden = false;
    const purchases = purchasesForAccount(Number(account.value));
    const purchased = purchases.find(entry => item.instanceId != null
      ? entry.instance_id === item.instanceId && (entry.item_id === item.id || entry.item === item.name)
      : entry.item_id === item.id || (entry.item_id == null && searchKey(entry.item) === searchKey(item.name)));
    const paid = value => number.format(value) + ' ' + (purchased.currency === 'coins' ? 'Coins' : 'Gemas');
    get('market-item-purchase').textContent = purchased
      ? (item.instanceId == null ? 'Última compra deste item · ' : 'Comprado em ') + date.format(purchased.timestamp)
        + ' · ' + paid(purchased.price) + (purchased.quantity > 1 ? ' por ' + purchased.quantity + ' unidades' : '')
        + (purchased.quantity > 1 && purchased.unit_price ? ' · ' + paid(purchased.unit_price) + ' por unidade' : '')
      : 'Compra sem registro vinculável no histórico sincronizado.';
    const sales = itemReply?.sales?.filter(sale => sale.currency === mode) ?? [];
    const assessment = assessSale(item[mode], updated, Date.now(), sales);
    const maximum = sales.reduce((max, sale) => Math.max(max, sale.unitPrice ?? 0), 0);
    const highestGross = sales.reduce((max, sale) => Math.max(max, sale.price), 0);
    const sameCurrency = purchased?.currency === (mode === 'gold' ? 'coins' : 'gems');
    const cost = sameCurrency ? purchased.unit_price ?? (item.instanceId != null ? purchased.price : undefined) : undefined;
    const target = assessment.target;
    const fee = mode === 'gold' ? goldFeePct : 15;
    const net = target && Number.isFinite(fee) && fee >= 0 && fee <= 100 ? Math.floor(target * (1 - fee / 100)) : null;
    const diff = cost && target ? (net ?? target) - cost : null;
    const notes = [];
    if (target) notes.push(assessment.label + ' · ' + number.format(target) + ' por unidade, antes da taxa');
    if (maximum) notes.push('Maior anúncio comprado por unidade: ' + number.format(maximum));
    if (highestGross) notes.push('Maior total bruto na amostra: ' + number.format(highestGross));
    if (diff != null) {
      const basis = net == null ? ' antes da taxa' : ' após a taxa estimada';
      notes.push(diff > 0 ? 'Acima do custo em ' + number.format(diff) + ' por unidade' + basis
        : diff < 0 ? 'Vale aguardar para revenda · abaixo do custo em ' + number.format(-diff) + ' por unidade' + basis
        : 'Empata com o custo de compra' + basis);
    }
    if (itemReply?.incomplete?.includes(mode)) notes.push('Consulta parcial');
    itemResult.textContent = itemReply?.error || (notes.join(' · ') || 'Sem cotação para esta moeda.');
    get('market-item-history-status').textContent = itemRequest ? 'Carregando vendas…'
      : sales.length ? sales.length + ' vendas no recorte de 30 dias'
        : 'Sem vendas disponíveis nesta moeda.';
    get('market-item-history-table').hidden = !sales.length;
    const fragment = document.createDocumentFragment();
    for (const sale of sales) {
      const row = document.createElement('tr');
      for (const value of [date.format(sale.time), sale.quantity ?? '—', number.format(sale.price),
        sale.unitPrice == null ? '—' : number.format(sale.unitPrice)]) {
        row.insertCell().textContent = value;
      }
      fragment.append(row);
    }
    itemHistory.replaceChildren(fragment);
  }

  function showError(message) {
    if (!owned) status.textContent = message;
    else {
      quoteError = message;
      render();
    }
  }

  function finishRequest() {
    if (!request) return;
    clearTimeout(request.timeout);
    request = undefined;
    refresh.disabled = false;
  }

  function cancelRequest() {
    if (request?.started) {
      const {index, requestId} = request;
      invoke('request_market_quotes', {index, requestId, cancel: true}).catch(() => {});
    }
    finishRequest();
  }

  function cancel() {
    cancelRequest();
    clearItem();
    owned = ranked = undefined;
    quoteError = undefined;
    table.hidden = true;
    rows.replaceChildren();
  }

  function render() {
    if (!owned || pricing || assisting) return;
    const query = searchKey(search.value.trim());
    const mode = currency.value;
    if (ranked?.mode !== mode || (updated && Date.now() >= ranked.expires)) {
      const now = Date.now();
      const order = {sell: 0, neutral: 1, wait: 2};
      const items = owned.map(item => {
        const quote = item[mode];
        return {item, quote, assessment: assessSale(quote, updated, now)};
      });
      items.sort((a, b) => order[a.assessment.tone] - order[b.assessment.tone]
        || a.item.name.localeCompare(b.item.name, 'pt-BR'));
      ranked = {mode, items, expires: updated && updated + maxQuoteAgeMs > now ? updated + maxQuoteAgeMs : Infinity};
    }
    const matches = ranked.items.filter(({item}) => item.search.includes(query));
    const stamp = updated != null ? ' · Atualizado ' + clock.format(updated)
      : request ? ' · Consultando cotações…' : '';
    status.textContent = matches.length ? matches.length + (matches.length === 1 ? ' item' : ' itens') +
      ' · Preços por unidade em ' + (mode === 'gold' ? 'Coins' : 'Gemas') + stamp
      : owned.length ? 'Nenhum item corresponde à busca.' : 'Nenhum item deste inventário foi encontrado no Mercado.';
    if (quoteError) status.textContent += ' ' + quoteError;
    table.hidden = !matches.length;
    const fragment = document.createDocumentFragment();
    for (const {item, quote, assessment} of matches) {
      const row = document.createElement('tr');
      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'market-item-label';
      label.addEventListener('click', () => inspectItem(item));
      const icon = document.createElement('img');
      icon.alt = '';
      icon.loading = 'lazy';
      const paths = (item.icons ?? []).filter(path => /^\/(?:assets|img)\//.test(path));
      const sources = paths.map(path => 'https://pokeidle.io' + path);
      sources.push('https://pokeidle.io/assets/site/assets/ui/menu-bolsa.png', 'pokebola.png');
      let next = 0;
      const loadIcon = () => {
        if (next < sources.length) icon.src = sources[next++];
      };
      icon.addEventListener('error', loadIcon);
      loadIcon();
      label.append(icon, item.name);
      if (item.note) {
        const note = document.createElement('small');
        note.className = 'market-item-note';
        note.textContent = item.note;
        label.append(note);
      }
      row.insertCell().append(label);
      for (const value of [item.quantity, assessment.target, quote?.lowest, quote?.average]) {
        const cell = row.insertCell();
        cell.textContent = value == null ? '—' : shortNumber.format(value);
        if (value != null) cell.title = number.format(value);
        if (cell.cellIndex === 2) cell.className = 'market-target';
      }
      const verdict = row.insertCell();
      verdict.className = 'market-' + assessment.tone;
      verdict.textContent = assessment.difference == null ? assessment.label :
        assessment.label + ' · ' + percent.format(assessment.difference);
      if (quote?.volume) verdict.title = number.format(quote.volume) + ' unidades vendidas em 7 dias';
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
  }

  async function load() {
    cancel();
    pokemonView.hidden = !pricing;
    assistantView.hidden = !assisting;
    refresh.hidden = assisting;
    status.hidden = currency.hidden = search.hidden = pricing || assisting;
    if (assisting) {
      pokemon.reset();
      const assistantStatus = get('assistant-status');
      assistantStatus.textContent = 'Carregando assistente…';
      try {
        const assistant = await loadAssistant();
        if (assisting) assistant.show(account.value ? Number(account.value) : null);
      } catch (error) { assistantStatus.textContent = String(error); }
      return;
    }
    if (pricing) {
      refresh.disabled = !account.value;
      pokemon.load(account.value ? Number(account.value) : null);
      return;
    }
    pokemon.reset();
    if (!account.value) {
      refresh.disabled = true;
      status.textContent = account.options.length > 1 ? 'Selecione uma conta conectada.' : 'Entre no jogo com uma conta do Deck para consultar o inventário.';
      return;
    }
    const task = {index: Number(account.value), requestId: ++sequence};
    request = task;
    refresh.disabled = true;
    status.textContent = 'Carregando inventário…';
    task.timeout = setTimeout(() => {
      cancelRequest();
      showError('O Mercado do PokéIdle demorou para responder. Tente atualizar.');
    }, 12_000);
    try {
      const ready = await listening;
      if (request !== task) return;
      if (!ready) throw new Error('Não foi possível receber as cotações. Reabra o Deck.');
      task.started = true;
      await invoke('request_market_quotes', {index: task.index, requestId: task.requestId, cancel: false});
    } catch (error) {
      if (request === task) {
        finishRequest();
        showError(error?.message || String(error));
      }
    }
  }

  account.addEventListener('change', () => {
    trainerName = accountNames.get(account.value);
    load();
  });
  refresh.addEventListener('click', load);
  const modeButtons = [itemsMode, pokemonMode, assistantMode];
  for (const button of modeButtons) {
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      pricing = button === pokemonMode;
      assisting = button === assistantMode;
      for (const option of modeButtons) option.setAttribute('aria-pressed', String(option === button));
      load();
    });
  }
  search.addEventListener('input', render);
  currency.addEventListener('change', () => { render(); renderItemDetails(); });

  return {
    refreshPurchases(index) {
      if (!account.value || Number(account.value) !== index) return;
      if (pricing) pokemon.refreshPurchases();
      else renderItemDetails();
    },
    activate(deck) {
      const previous = account.value;
      const hadAccounts = accountNames.size > 0;
      accountNames = new Map();
      const options = [new Option('Selecionar conta', '')];
      deck.trainers.forEach((trainer, index) => {
        if (trainer && deck.active[index] && deck.connections[index]?.connected_at != null) {
          accountNames.set(String(index), trainer.name);
          options.push(new Option((index + 1) + ' · ' + trainer.name, String(index)));
        }
      });
      account.replaceChildren(...options);
      account.value = options.some(option => option.value === previous) ? previous : '';
      account.disabled = options.length === 1;
      if (!hadAccounts && options.length === 2) account.value = options[1].value;
      const name = accountNames.get(account.value);
      if (previous !== account.value || trainerName !== name) {
        trainerName = name;
        load();
      }
    },
  };
}
