const radar = 'https://vgxjjgqnwauhcghcrfvf.supabase.co/rest/v1/rpc/radar_itens_resumo';
const publicKey = 'sb_publishable_95GvkUYJq4Os80gWwAIC-A_ftuckIYB';
const cacheMs = 5 * 60_000;
const maxQuoteAgeMs = 60 * 60_000;
const number = new Intl.NumberFormat('pt-BR');
const shortNumber = new Intl.NumberFormat('pt-BR', {notation: 'compact', maximumFractionDigits: 2});
const percent = new Intl.NumberFormat('pt-BR', {style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero'});
const clock = new Intl.DateTimeFormat('pt-BR', {dateStyle: 'short', timeStyle: 'short'});
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
const searchKey = value => value.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');

export function readQuotes(data) {
  if (!Array.isArray(data)) throw new Error('O Radar enviou uma resposta inválida.');
  const items = new Map();
  for (const row of data) {
    const id = Number(row?.id);
    if (!Number.isSafeInteger(id) || id < 1 || id > 0xffffffff || typeof row.nome !== 'string') continue;
    if (row.categoria === 'casa' || row.categoria === 'bicicleta') continue;
    if (row.moeda !== 'gold' && (row.moeda !== 'orb' || row.categoria === 'stone')) continue;
    const item = items.get(id) ?? {id, name: row.nome, search: searchKey(row.nome), stone: row.categoria === 'stone'};
    const updated = positive(row.em);
    if (!item[row.moeda] || updated >= item[row.moeda].updated) {
      item[row.moeda] = {
        updated,
        lowest: positive(row.menor),
        average: positive(row.media7d),
        volume: positive(row.volume7d),
      };
    }
    items.set(id, item);
  }
  if (!items.size) throw new Error('O Radar ainda não tem cotações de itens.');
  return [...items.values()];
}

export function assessSale(quote, now = Date.now()) {
  const neutral = {tone: 'neutral', target: null};
  if (!quote) return {...neutral, label: 'Sem cotação'};
  const {updated, lowest, average, volume} = quote;
  if (!updated || now - updated > maxQuoteAgeMs) return {...neutral, label: 'Cotação antiga'};
  if (!average || volume < 7) return {...neutral, label: 'Poucas vendas'};
  const target = Math.max(1, Math.round(lowest ? Math.min(average, Math.max(lowest, average * 0.9)) : average));
  if (!lowest) return {...neutral, target, label: 'Sem anúncios'};
  const difference = (lowest - average) / average;
  if (difference >= 0.1) return {tone: 'sell', target, difference, label: 'Bom para vender'};
  if (difference <= -0.1) return {tone: 'wait', target, difference, label: 'Aguardar'};
  return {...neutral, target, difference, label: 'Preço normal'};
}

async function getQuotes(signal) {
  const response = await fetch(radar, {
    method: 'POST',
    headers: {apikey: publicKey, Authorization: 'Bearer ' + publicKey, 'Content-Type': 'application/json'},
    body: '{}',
    credentials: 'omit',
    signal,
  });
  if (!response.ok) throw new Error('Radar indisponível (HTTP ' + response.status + ').');
  return readQuotes(await response.json());
}

export function createMarketPanel(get, invoke) {
  const account = get('market-account');
  const currency = get('market-currency');
  const refresh = get('market-refresh');
  const search = get('market-search');
  const status = get('market-status');
  const table = get('market-table');
  const rows = get('market-rows');
  let active = false;
  let cached;
  let request;
  let owned;

  function cancel() {
    request?.abort();
    request = undefined;
    owned = undefined;
    table.hidden = true;
    rows.replaceChildren();
  }

  function render() {
    if (!owned) return;
    const query = searchKey(search.value.trim());
    const mode = currency.value;
    const now = Date.now();
    const matches = owned.filter(item => item.search.includes(query)).map(item => {
      const quote = item[mode];
      const assessment = assessSale(quote, now);
      if (!quote && mode === 'orb' && item.stone) assessment.label = 'Só Coins';
      return {item, quote, assessment};
    });
    const order = {sell: 0, neutral: 1, wait: 2};
    matches.sort((a, b) => order[a.assessment.tone] - order[b.assessment.tone]
      || a.item.name.localeCompare(b.item.name, 'pt-BR'));
    const latest = matches.reduce((max, row) => Math.max(max, row.quote?.updated ?? 0), 0);
    const stamp = latest ? ' · Radar ' + clock.format(latest) : '';
    status.textContent = matches.length ? matches.length + (matches.length === 1 ? ' item' : ' itens') +
      ' · Preços por unidade em ' + (mode === 'gold' ? 'Coins' : 'Gemas') + stamp
      : owned.length ? 'Nenhum item corresponde à busca.' : 'Nenhum item deste inventário é acompanhado pelo Radar.';
    table.hidden = !matches.length;
    const fragment = document.createDocumentFragment();
    for (const {item, quote, assessment} of matches) {
      const row = document.createElement('tr');
      row.insertCell().textContent = item.name;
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

  async function load(force = false) {
    cancel();
    if (!active || !account.value) {
      refresh.disabled = true;
      status.textContent = account.options.length > 1 ? 'Selecione uma conta conectada.' : 'Entre no jogo com uma conta do Deck para consultar o inventário.';
      return;
    }
    const index = Number(account.value);
    const controller = new AbortController();
    request = controller;
    refresh.disabled = true;
    status.textContent = 'Consultando cotações e inventário…';
    let timeout;
    const expired = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        reject(new Error('A consulta demorou demais. Tente atualizar.'));
        controller.abort();
      }, 12_000);
      controller.signal.addEventListener('abort', () => {
        clearTimeout(timeout);
        reject(new Error('Consulta interrompida.'));
      }, {once: true});
    });
    try {
      if (force || !cached || Date.now() - cached.at >= cacheMs) {
        const items = await Promise.race([getQuotes(controller.signal), expired]);
        if (request !== controller) return;
        cached = {items, at: Date.now()};
      }
      const items = cached.items;
      const stock = await Promise.race([invoke('market_inventory', {index, ids: items.map(item => item.id)}), expired]);
      if (request !== controller) return;
      owned = items.filter(item => stock[item.id] > 0).map(item => ({...item, quantity: stock[item.id]}));
      render();
    } catch (error) {
      if (request === controller) status.textContent = error?.message || String(error);
    } finally {
      clearTimeout(timeout);
      if (request === controller) {
        request = undefined;
        refresh.disabled = false;
      }
    }
  }

  account.addEventListener('change', () => load());
  refresh.addEventListener('click', () => load(true));
  search.addEventListener('input', render);
  currency.addEventListener('change', render);

  return {
    activate(deck) {
      const previous = account.value;
      const options = [new Option('Selecionar conta', '')];
      deck.trainers.forEach((trainer, index) => {
        if (trainer && deck.active[index] && deck.connections[index]?.connected_at != null) {
          options.push(new Option((index + 1) + ' · ' + trainer.name, String(index)));
        }
      });
      account.replaceChildren(...options);
      account.value = options.some(option => option.value === previous) ? previous : '';
      account.disabled = options.length === 1;
      if (!active || previous !== account.value || !account.value) {
        active = true;
        load();
      }
    },
    deactivate() {
      if (!active) return;
      active = false;
      cancel();
      account.value = '';
      search.value = '';
      refresh.disabled = true;
      status.textContent = 'Selecione uma conta conectada.';
    },
  };
}
