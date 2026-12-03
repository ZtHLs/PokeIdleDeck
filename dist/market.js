import {createPokemonPricing} from './pokemon-pricing.js';

const maxQuoteAgeMs = 60 * 60_000;
const number = new Intl.NumberFormat('pt-BR');
const shortNumber = new Intl.NumberFormat('pt-BR', {notation: 'compact', maximumFractionDigits: 2});
const percent = new Intl.NumberFormat('pt-BR', {style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero'});
const clock = new Intl.DateTimeFormat('pt-BR', {dateStyle: 'short', timeStyle: 'short'});
const searchKey = value => value.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');

export function assessSale(quote, updated, now = Date.now()) {
  const neutral = {tone: 'neutral', target: null};
  if (!quote) return {...neutral, label: 'Sem cotação'};
  const {lowest, average, volume} = quote;
  if (!updated || now - updated > maxQuoteAgeMs) return {...neutral, label: 'Cotação antiga'};
  if (!average || volume < 7) return {...neutral, label: 'Poucas vendas'};
  const target = Math.max(1, Math.round(lowest ? Math.min(average, Math.max(lowest, average * 0.9)) : average));
  if (!lowest) return {...neutral, target, label: 'Sem anúncios'};
  const difference = (lowest - average) / average;
  if (difference >= 0.1) return {tone: 'sell', target, difference, label: 'Bom para vender'};
  if (difference <= -0.1) return {tone: 'wait', target, difference, label: 'Aguardar'};
  return {...neutral, target, difference, label: 'Preço normal'};
}

export function createMarketPanel(get, invoke, events) {
  const account = get('market-account');
  const currency = get('market-currency');
  const itemsMode = get('market-items-mode');
  const pokemonMode = get('market-pokemon-mode');
  const refresh = get('market-refresh');
  const search = get('market-search');
  const status = get('market-status');
  const table = get('market-table');
  const rows = get('market-rows');
  const pokemon = createPokemonPricing(get, invoke, events);
  const pokemonView = get('market-pokemon');
  let active = false;
  let pricing = false;
  let trainerName;
  let sequence = 0;
  let request;
  let owned;
  let updated;
  let quoteError;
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
    render();
  }).then(() => true, () => false);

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
    owned = undefined;
    quoteError = undefined;
    table.hidden = true;
    rows.replaceChildren();
  }

  function render() {
    if (!owned || pricing) return;
    const query = searchKey(search.value.trim());
    const mode = currency.value;
    const now = Date.now();
    const matches = owned.filter(item => item.search.includes(query)).map(item => {
      const quote = item[mode];
      const assessment = assessSale(quote, updated, now);
      return {item, quote, assessment};
    });
    const order = {sell: 0, neutral: 1, wait: 2};
    matches.sort((a, b) => order[a.assessment.tone] - order[b.assessment.tone]
      || a.item.name.localeCompare(b.item.name, 'pt-BR'));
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
      const label = document.createElement('span');
      label.className = 'market-item-label';
      const icon = document.createElement('img');
      icon.alt = '';
      icon.loading = 'lazy';
      const fallback = 'https://pokeidle.io/assets/site/assets/ui/menu-bolsa.png';
      if (typeof item.icon === 'string' && /^\/(?:assets|img)\//.test(item.icon)) {
        icon.addEventListener('error', () => { icon.src = fallback; }, {once: true});
        icon.src = 'https://pokeidle.io' + item.icon;
      } else icon.src = fallback;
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
    status.hidden = currency.hidden = search.hidden = pricing;
    if (pricing) {
      refresh.disabled = !active || !account.value;
      pokemon.load(active && account.value ? Number(account.value) : null);
      return;
    }
    pokemon.reset();
    if (!active || !account.value) {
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

  account.addEventListener('change', () => load());
  refresh.addEventListener('click', load);
  for (const button of [itemsMode, pokemonMode]) {
    button.addEventListener('click', () => {
      const next = button === pokemonMode;
      if (next === pricing) return;
      pricing = next;
      itemsMode.setAttribute('aria-pressed', String(!pricing));
      pokemonMode.setAttribute('aria-pressed', String(pricing));
      load();
    });
  }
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
      const name = account.value ? deck.trainers[Number(account.value)]?.name : undefined;
      if (!active || previous !== account.value || trainerName !== name) {
        trainerName = name;
        active = true;
        load();
      }
    },
    deactivate() {
      if (!active) return;
      active = false;
      trainerName = undefined;
      cancel();
      pokemon.reset();
      account.value = '';
      search.value = '';
      refresh.disabled = true;
      status.textContent = 'Selecione uma conta conectada.';
    },
  };
}
