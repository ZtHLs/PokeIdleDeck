import {estimatePokemonPrice, listingAssessment, pokemonMarketSignal} from './pokemon-pricing.js';
import {assessSale} from './market.js';

const searchKey = value => value.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
const currencyNames = {coins: 'Coins', gems: 'Gemas'};
const marketCurrencies = {coins: 'gold', gems: 'orb'};
const modes = {protected: 'Protegido', manual: 'Manual', automatic: 'Preço automático'};
const format = new Intl.NumberFormat('pt-BR');
const maxMoney = BigInt(Number.MAX_SAFE_INTEGER);
const money = (value, currency) => value == null ? '—' : format.format(value) + ' ' + currencyNames[currency];
const integer = (value, min = 1) => Number.isSafeInteger(value) && value >= min;
const ceil = (value, divisor) => (value + divisor - 1n) / divisor;
const day = 86_400_000;

function commission(gross, currency, pokemon, goldFeePct) {
  if (currency === 'coins') return ceil(gross * BigInt(Math.round(goldFeePct * 100)), 10_000n);
  if (!pokemon) return ceil(gross * 15n, 100n);
  const first = gross < 500n ? gross : 500n;
  const second = gross - first < 4500n ? gross - first : 4500n;
  return ceil(first * 1300n + second * 1000n + (gross - first - second) * 750n, 10_000n);
}

export function tradeReceipt(unit, quantity, currency, pokemon, days = 1, dailyFee = 100_000, goldFeePct = 15) {
  if (!integer(unit) || !integer(quantity) || !Object.hasOwn(currencyNames, currency)) return;
  if (pokemon && (quantity !== 1 || !integer(days) || days > 30 || !integer(dailyFee))) return;
  const gross = BigInt(unit) * BigInt(quantity);
  if (gross > maxMoney) return;
  const fee = commission(gross, currency, pokemon, Number.isFinite(goldFeePct) && goldFeePct >= 0 && goldFeePct <= 100 ? goldFeePct : 15);
  return {gross: Number(gross), fee: Number(fee), net: Number(gross - fee), dailyCoins: pokemon ? days * dailyFee : 0};
}

export function portionCost(total, quantity, offset, sold) {
  if (!integer(total) || !integer(quantity) || !integer(offset, 0) || !integer(sold, 0) || offset + sold > quantity) return;
  return Number(BigInt(total) * BigInt(offset + sold) / BigInt(quantity)
    - BigInt(total) * BigInt(offset) / BigInt(quantity));
}

export function resaleFloor(purchase, rule, {pokemon = false, days = 1, dailyFee = 100_000, minimum = 1, goldFeePct} = {}) {
  const {currency, margin, exchange} = rule;
  if (!integer(purchase.price) || !integer(purchase.quantity) || !integer(margin, 0)
    || !Object.hasOwn(currencyNames, purchase.currency) || !Object.hasOwn(currencyNames, currency)) return;
  const needsExchange = purchase.currency !== currency || (pokemon && currency === 'gems');
  if (needsExchange && !integer(exchange)) return;
  const coinValue = unit => unit === 'gems' && needsExchange ? BigInt(exchange) : 1n;
  const unitCost = ceil(BigInt(purchase.price), BigInt(purchase.quantity));
  const cost = unitCost * coinValue(purchase.currency);
  const gain = ceil(cost * BigInt(margin), 10_000n);
  const target = cost + (gain || (rule.mode === 'automatic' ? 1n : 0n));
  const meets = price => {
    const receipt = tradeReceipt(price, 1, currency, pokemon, days, dailyFee, goldFeePct);
    return receipt && BigInt(receipt.net) * coinValue(currency) - BigInt(receipt.dailyCoins) >= target;
  };
  let high = Number.MAX_SAFE_INTEGER;
  if (!meets(high)) return;
  let low = minimum;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (meets(mid)) high = mid;
    else low = mid + 1;
  }
  return low;
}

export function availableQuantity(target, operation) {
  if (!target || !integer(target.stock, 0) || !integer(target.locked, 0) || !integer(operation.reserve, 0)) return 0;
  const newlyLocked = Math.max(0, target.locked - (operation.initialLocked ?? 0));
  const available = target.stock - Math.max(operation.reserve, target.locked);
  return Math.max(0, Math.min(operation.remaining - newlyLocked, available, operation.stockLimit ?? Infinity));
}

export function itemReference(rows, quote, currency, now = Date.now()) {
  if (!quote || !integer(quote.lowest) || !quote.time || now - quote.time > 30 * 60_000) return {reason: 'Cotação da vitrine indisponível ou antiga.'};
  const prices = rows.filter(row => row.currency === marketCurrencies[currency] && integer(row.unitPrice)
    && integer(row.quantity) && row.time <= now && row.time >= now - 7 * day);
  if (prices.length < 3) return {reason: 'Menos de três transações comparáveis em sete dias.'};
  prices.sort((a, b) => a.unitPrice - b.unitPrice);
  const reference = Math.min(quote.lowest, prices[Math.floor((prices.length - 1) / 2)].unitPrice);
  return {reference, transactions: prices.length, volume: prices.reduce((total, row) => total + row.quantity, 0)};
}

function suggestedBuyCeiling(reference, rule, purchaseCurrency, goldFeePct) {
  const receipt = tradeReceipt(reference, 1, rule.currency, false, 1, 100_000, goldFeePct);
  if (!receipt) return;
  const different = rule.currency !== purchaseCurrency;
  if (different && !integer(rule.exchange)) return;
  const multiplier = different && rule.currency === 'gems' ? BigInt(rule.exchange) : 1n;
  const divisor = different && purchaseCurrency === 'gems' ? BigInt(rule.exchange) : 1n;
  const ceiling = BigInt(receipt.net) * multiplier * 10_000n / (divisor * (10_000n + BigInt(rule.margin)));
  if (ceiling <= maxMoney) return Number(ceiling);
}

export function collectPurchases(state, snapshot, rows) {
  if (!state?.started || !state.windows.length) return false;
  let changed = false;
  for (const row of rows) {
    if (!integer(row.timestamp) || !integer(row.price) || row.instance_id) continue;
    const pokemon = integer(row.pokemon_id) && integer(row.species_id);
    const key = pokemon ? 'pokemon:' + row.species_id : integer(row.item_id) ? 'item:' + row.item_id : null;
    if (!key) continue;
    const window = state.windows.findLast(period => row.timestamp > period.from && (period.until == null || row.timestamp <= period.until));
    const rule = window?.rules[key];
    if (!rule || !row.id) continue;
    const id = JSON.stringify([row.id, row.timestamp]);
    if (Object.hasOwn(state.operations, id)) continue;
    const target = snapshot.targets.find(candidate => candidate.key === key);
    const quantity = pokemon ? 1 : row.quantity;
    state.operations[id] = {
      ...row, quantity, remaining: quantity, key, pokemon: Boolean(pokemon), rule,
      reserve: rule.reserve, initialLocked: rule.initialLocked, approved: false, blocked: target?.blocked ?? rule.blocked,
    };
    changed = true;
  }
  return changed;
}

function newState() {
  return {started: 0, rules: {}, windows: [], operations: {}, settlements: {}};
}

export function recordSettlement(state, operationId, sale, net, dailyCoins = 0) {
  const operation = state.operations[operationId];
  if (!operation?.approved || operation.blocked || !sale?.id || !integer(sale.timestamp) || sale.timestamp <= operation.timestamp
      || !integer(net) || !integer(sale.price) || net > sale.price || sale.currency !== operation.rule.currency
      || !integer(sale.quantity) || sale.quantity > operation.remaining || !integer(dailyCoins, 0)) return false;
  const sameAsset = operation.pokemon ? operation.pokemon_id === sale.pokemon_id : operation.item_id === sale.item_id && !sale.instance_id;
  if (!sameAsset || (!operation.pokemon && dailyCoins !== 0) || (operation.pokemon && !dailyCoins)) return false;
  const saleId = JSON.stringify([sale.id, sale.timestamp]);
  const settlements = state.settlements ??= {};
  if (Object.hasOwn(settlements, saleId)) return false;
  const cost = portionCost(operation.price, operation.quantity, operation.quantity - operation.remaining, sale.quantity);
  if (cost == null) return false;
  settlements[saleId] = {operationId, timestamp: sale.timestamp, quantity: sale.quantity, currency: sale.currency,
    costCurrency: operation.currency, net, cost, dailyCoins, exchange: operation.rule.exchange};
  operation.remaining -= sale.quantity;
  return true;
}

const storagePrefix = 'idledeck.market-assistant.';
const sessionKey = (index, profile, snapshot) => integer(snapshot?.trainer_id)
  ? storagePrefix + JSON.stringify([index, Boolean(profile.shared), snapshot.trainer_id]) : null;

export function createAssistant(get, invoke, events, openAccount) {
  const view = get('market-assistant');
  const form = get('assistant-rule');
  const targetSelect = get('assistant-target');
  const status = get('assistant-status');
  const summary = get('assistant-summary');
  const metrics = get('assistant-metrics');
  const operations = get('assistant-operations');
  const toggle = get('assistant-toggle');
  const requestPrice = get('assistant-price');
  const listingList = get('assistant-listings');
  const listingStatus = get('assistant-listings-status');
  const search = get('assistant-search');
  const ruleDialog = get('assistant-rule-dialog');
  const openRule = get('assistant-rule-open');
  const tradeDialog = get('assistant-trade-dialog');
  const tradeForm = get('assistant-trade-form');
  const tradeConfig = get('assistant-trade-config');
  const tradeStop = get('assistant-trade-stop');
  const tradeResolve = get('assistant-trade-resolve');
  let tab = 'radar';
  let operationTab = 'auto';
  let tradeAccount;
  let pendingTrade = false;

  function selectTab(value) {
    tab = value;
    for (const panel of view.querySelectorAll('[data-assistant-panel]')) panel.hidden = panel.dataset.assistantPanel !== tab;
    for (const control of view.querySelectorAll('[data-assistant-tab]')) {
      control.setAttribute('aria-pressed', String(control.dataset.assistantTab === tab));
    }
    render();
    if (tab === 'listings') refreshListings(selectedAccount());
  }

  for (const control of view.querySelectorAll('[data-assistant-tab]')) {
    control.addEventListener('click', () => selectTab(control.dataset.assistantTab));
  }
  for (const control of view.querySelectorAll('[data-assistant-operation]')) {
    control.addEventListener('click', () => {
      operationTab = control.dataset.assistantOperation;
      for (const button of view.querySelectorAll('[data-assistant-operation]')) {
        button.setAttribute('aria-pressed', String(button.dataset.assistantOperation === operationTab));
      }
      get('assistant-auto-operations').hidden = operationTab !== 'auto';
      get('assistant-manual-operations').hidden = operationTab !== 'manual';
      render();
    });
  }

  openRule.addEventListener('click', () => ruleDialog.showModal());
  get('assistant-rule-close').addEventListener('click', () => ruleDialog.close());
  get('assistant-trade-close').addEventListener('click', () => tradeDialog.close());
  tradeConfig.addEventListener('click', () => {
    tradeAccount = selectedAccount();
    const config = tradeAccount?.snapshot.trade;
    if (!config) return;
    const {elements} = tradeForm;
    elements.margin.value = config.margin ?? 30;
    elements.exchange.value = config.exchange ?? '';
    get('assistant-trade-error').textContent = '';
    tradeDialog.showModal();
  });
  tradeForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (pendingTrade || tradeAccount?.key !== selectedAccount()?.key) return;
    const {elements} = tradeForm;
    const exchange = elements.exchange.valueAsNumber || null;
    const error = get('assistant-trade-error');
    pendingTrade = true;
    try {
      await invokeTrade(tradeAccount, {action: 'tradeStart', exchange,
        margin: elements.margin.valueAsNumber});
      tradeDialog.close();
    } catch (cause) {
      error.textContent = String(cause);
    } finally {
      pendingTrade = false;
    }
  });
  tradeStop.addEventListener('click', () => {
    const account = selectedAccount();
    if (account) void invokeTrade(account, {action: 'tradeStop'}).catch(showTradeError);
  });
  tradeResolve.addEventListener('click', () => {
    const account = selectedAccount();
    if (!account || !window.confirm('Confirme após verificar se a compra ou o anúncio aparece no PokéIdle. Encerrar libera um novo ciclo e mantém a operação no histórico.')) return;
    void invokeTrade(account, {action: 'tradeResolve'}).catch(showTradeError);
  });

  function invokeTrade(account, command) {
    return invoke('assistant_market', {index: account.index, trainerId: account.snapshot.trainer_id, command});
  }

  function showTradeError(error) {
    status.textContent = String(error);
  }

  function renderTrade(account) {
    const config = account?.snapshot.trade;
    tradeConfig.disabled = !config;
    tradeStop.hidden = !config?.enabled;
    const tradeStatus = get('assistant-trade-status');
    tradeStatus.textContent = config ? [config.enabled ? 'Ativa' : 'Pausada',
      config.coins ? 'Até ' + money(config.coins, 'coins') : '',
      config.gems ? 'Até ' + money(config.gems, 'gems') : '', config.margin + '% de retorno mínimo',
      config.status].filter(Boolean).join(' · ') : 'Aguardando sessão do PokéIdle.';
    const preview = get('assistant-trade-preview');
    const current = config?.preview;
    if (preview.dataset.key !== (current?.key ?? '') || preview.dataset.icon !== (current?.icon ?? '')) {
      preview.dataset.key = current?.key ?? '';
      preview.dataset.icon = current?.icon ?? '';
      preview.replaceChildren(...(current ? [asset(current.name, current.icon)] : []));
    }
    if (tab !== 'operations' || operationTab !== 'auto') return;
    const orders = get('assistant-trade-orders');
    const phases = {buying: 'Aguardando confirmação da compra', owned: 'Comprado · aguardando anúncio',
      listing: 'Aguardando confirmação do anúncio', listed: 'Anunciado', sold: 'Vendido',
      expired: 'Anúncio expirado · devolvido à conta', failed: 'Envio falhou', closed: 'Acompanhamento encerrado'};
    tradeResolve.hidden = config?.enabled || !config?.orders.some(order => ['buying', 'owned', 'listing', 'listed'].includes(order.phase));
    orders.replaceChildren(...(config?.orders.length ? config.orders.map(order => {
      const row = document.createElement('li');
      const title = document.createElement('strong');
      const detail = document.createElement('small');
      const currency = order.currency === 'orb' ? 'gems' : 'coins';
      const key = order.itemId ? 'item:' + order.itemId : 'pokemon:' + order.pokemonId;
      title.append(asset(order.name + (order.itemId ? ' · Item #' + order.itemId : ' · Pokémon #' + order.pokemonId),
        current?.key === key ? current.icon : account.snapshot.targets?.find(target => target.key === key)?.icon));
      detail.textContent = [phases[order.phase], 'Compra ' + money(order.cost, currency),
        'Revenda ' + money(order.ask, currency), order.net && 'Recebido ' + money(order.net, currency),
        order.listingId && 'Anúncio #' + order.listingId].filter(Boolean).join(' · ');
      row.append(title, detail);
      return row;
    }) : [Object.assign(document.createElement('li'), {textContent: 'Nenhuma operação automática registrada.'})]));
  }

  const purchases = new Map();
  const refreshed = new Map();
  const accounts = new Map();
  const stored = new Map();
  const quotes = new Map();
  const sales = new Map();
  let selected;
  let request;
  let requestId = 3_000_000;
  let picked;
  let preferred;
  let listingSignature;

  function read(key) {
    if (!stored.has(key)) {
      const raw = localStorage.getItem(key);
      stored.set(key, raw ? JSON.parse(raw) : newState());
    }
    return stored.get(key);
  }

  function commit(key, candidate) {
    try {
      localStorage.setItem(key, JSON.stringify(candidate));
      if (candidate.started) localStorage.setItem('idledeck.market-assistant.used', 'true');
      stored.set(key, candidate);
      return true;
    } catch {
      status.textContent = 'Não foi possível salvar o Assistente neste perfil do Deck.';
      return false;
    }
  }

  function selectedAccount() {
    if (selected == null) return;
    return accounts.get(selected);
  }

  function targetList(snapshot) {
    return [...(snapshot?.targets ?? []), ...(snapshot?.pokemon ?? [])];
  }

  function isActive(index) {
    const account = accounts.get(index);
    if (!account) return;
    const state = read(account.key);
    return account.snapshot.trade?.enabled || state.windows.length > 0 && state.windows.at(-1).until == null;
  }

  function activeRules(account, state) {
    return Object.fromEntries(targetList(account.snapshot).flatMap(target => {
      const rule = state.rules[target.key];
      return !target.pokemon && !target.blocked && rule && rule.mode !== 'protected'
        && (!target.gemsOnly || rule.currency === 'gems')
        ? [[target.key, {...rule, initialLocked: target.locked ?? 0, reserve: Math.max(rule.reserve, target.stock ?? 0)}]] : [];
    }));
  }

  function updateWindow(account, state, now) {
    const last = state.windows.at(-1);
    if (!last || last.until != null) return false;
    const rules = activeRules(account, state);
    for (const [key, rule] of Object.entries(rules)) {
      if (last.rules[key]) {
        rule.reserve = Math.max(last.rules[key].reserve, state.rules[key].reserve);
        rule.initialLocked = last.rules[key].initialLocked;
      }
    }
    if (JSON.stringify(rules) === JSON.stringify(last.rules)) return false;
    last.until = now;
    state.windows.push({from: now, rules});
    return true;
  }

  function updateAccount(index, snapshot, deck) {
    const trainer = deck.trainers[index];
    const connected = deck.active[index] && deck.connections[index]?.connected_at != null;
    const key = trainer && connected && snapshot?.trainer === trainer.name
      ? sessionKey(index, deck.accounts[index], snapshot) : null;
    if (!key) accounts.delete(index);
    else {
      const account = {index, key, trainer: trainer.name, snapshot};
      const previous = accounts.get(index);
      accounts.set(index, account);
      {
        const state = read(key);
        if (state.started) {
          const candidate = structuredClone(state);
          let changed = updateWindow(account, candidate, Date.now());
          if (previous?.key === key) {
            for (const operation of Object.values(candidate.operations)) {
              if (operation.pokemon || !operation.remaining) continue;
              const before = previous.snapshot.targets.find(target => target.key === operation.key);
              const after = snapshot.targets.find(target => target.key === operation.key);
              if (!before || !after || !(after.stock < before.stock || after.locked > before.locked)) continue;
              operation.stockLimit = availableQuantity(after, operation);
              changed = true;
            }
          }
          if (changed) commit(key, candidate);
        }
      }
    }
    if (index === selected && !view.closest('[hidden]') && !document.hidden && !deck.in_tray) render();
  }

  function ingest(index, trainer, rows, history = 'purchases') {
    const account = accounts.get(index);
    if (!account || trainer !== account.trainer) return;
    const state = read(account.key);
    if (history === 'purchases') {
      const historyRows = purchases.get(account.key) ?? new Map();
      for (const row of rows) {
        if (row.id && row.timestamp) historyRows.set(JSON.stringify([row.id, row.timestamp]), row);
      }
      while (historyRows.size > 160) historyRows.delete(historyRows.keys().next().value);
      purchases.set(account.key, historyRows);
    }
    if (!state.started) {
      if (selected === index && !view.closest('[hidden]') && !document.hidden) render();
      return;
    }
    if (history === 'sales') {
      const entries = sales.get(account.key) ?? new Map();
      for (const row of rows) {
        if (row.id && row.timestamp > state.windows[0].from) entries.set(JSON.stringify([row.id, row.timestamp]), row);
      }
      while (entries.size > 120) entries.delete(entries.keys().next().value);
      sales.set(account.key, entries);
      if (selected === index && !view.closest('[hidden]') && !document.hidden) render();
      return;
    }
    const next = structuredClone(state);
    if (collectPurchases(next, account.snapshot, rows)) commit(account.key, next);
    if (selected === index && !view.closest('[hidden]') && !document.hidden) render();
  }

  function option(value, label) {
    return new Option(label, value);
  }

  function targetHint(account, target, rule) {
    if (!target) return '';
    const caps = Object.entries(target.caps ?? {}).map(([currency, price]) => money(price, currency)).join(' ou ');
    return [account.trainer, target.name, caps ? 'teto do Rotom ' + caps + ' por unidade' : '',
      'revender em ' + currencyNames[rule.currency], 'retorno líquido mínimo de ' + format.format(rule.margin / 100) + '%',
      modes[rule.mode]].filter(Boolean).join(' · ');
  }

  function operationRow(account, state, id, operation) {
    const row = document.createElement('tr');
    const target = account.snapshot.targets.find(entry => entry.key === operation.key);
    const rule = operation.rule;
    const cacheKey = JSON.stringify([account.key, operation.pokemon ? operation.pokemon_id : operation.key]);
    const quote = quotes.get(cacheKey);
    const currentRule = state.rules[operation.key];
    const owned = account.snapshot.pokemon?.find(entry => entry.id === operation.pokemon_id);
    const blocked = operation.blocked || target?.blocked
      || (operation.pokemon && (!owned || owned.blocked || quote?.profile?.gemsOnly && rule.currency !== 'gems')
        ? owned?.blocked ?? 'Confira a disponibilidade e a moeda deste Pokémon.' : '')
      || (operation.shiny && rule.currency !== 'gems' ? 'O jogo exige Gemas para Shiny.' : '');
    const limit = operation.pokemon ? (operation.remaining ? 1 : 0) : availableQuantity(target, operation);
    const quantity = Math.min(operation.proposedQuantity ?? operation.quantity ?? 0, limit);
    const days = operation.days ?? rule.days ?? 1;
    const dailyFee = quote?.rules?.dailyFee ?? account.snapshot.daily_fee ?? 100_000;
    const minimum = account.snapshot.minimums?.[rule.currency] ?? 1;
    const goldFeePct = account.snapshot.gold_fee_pct;
    const floor = resaleFloor(operation, rule, {pokemon: operation.pokemon, days, dailyFee, minimum, goldFeePct});
    const currency = marketCurrencies[rule.currency];
    let price;
    const freshQuote = quote && quote.received >= Date.now() - 30 * 60_000 && !quote.incomplete?.includes(currency);
    if (freshQuote && quote.profile && Array.isArray(quote.sales) && operation.pokemon && !quote.listingsIncomplete) {
      const estimate = estimatePokemonPrice(quote.profile, quote.sales, currency, {listings: quote.listings,
        bounds: quote.bounds, minimum});
      if (estimate.confidence !== 'Baixa' && estimate.soldCount >= 2) price = estimate.suggested;
    }
    if (freshQuote && !operation.pokemon) price = itemReference(quote.sales ?? [],
      quote.quotes?.[rule.currency] ?? target?.quotes?.[rule.currency], rule.currency);
    const reference = operation.pokemon ? price : price?.reference;
    const suggestion = reference >= floor ? reference : undefined;
    const unit = rule.mode === 'automatic' ? suggestion ?? floor : operation.proposedPrice ?? suggestion ?? floor;
    const receipt = tradeReceipt(unit, quantity, rule.currency, operation.pokemon, days, dailyFee, goldFeePct);
    const listings = account.snapshot.listings;
    const sameListing = listings?.items.some(entry => operation.pokemon ? entry.pokemonId === operation.pokemon_id
      : entry.itemId === operation.item_id);
    const reasons = [
      blocked,
      !operation.quantity && 'Quantidade da compra indisponível no histórico.',
      !operation.approved && 'Compra não atribuída ao Rotom.',
      currentRule?.mode === 'protected' && 'Item protegido.',
      listings?.count >= 20 && 'Aguardando vaga · 20 anúncios abertos.',
      sameListing && 'Já existe anúncio no Mercado para este ativo.',
      !operation.pokemon && !limit && 'Sem unidades disponíveis acima da reserva.',
      floor == null && 'Margem indisponível com os dados atuais. Confira a equivalência e o custo.',
      floor != null && reference != null && reference < floor && 'Aguardando preço · abaixo do piso por ' + money(floor - reference, rule.currency) + '.',
      quote?.error ?? (!operation.pokemon && price?.reason),
      unit < floor && 'Preço proposto abaixo do piso.',
    ].filter(Boolean);
    row.insertCell().append(asset(operation.item + (operation.pokemon ? ' #' + operation.pokemon_id : ''),
      quote?.portrait ?? target?.icon));
    row.insertCell().textContent = [operation.quantity ?? 'Qtd. não informada', money(operation.price, operation.currency)].join(' · ');
    row.insertCell().textContent = money(floor, rule.currency);
    row.insertCell().textContent = money(suggestion, rule.currency);
    row.insertCell().textContent = receipt
      ? [money(receipt.gross, rule.currency) + ' bruto', money(receipt.fee, rule.currency) + ' taxa',
        money(receipt.net, rule.currency) + ' líquido', receipt.dailyCoins ? 'Diária ' + money(receipt.dailyCoins, 'coins') : ''].filter(Boolean).join(' · ')
      : '—';
    const decisions = row.insertCell();
    decisions.append(!operation.remaining && operation.quantity ? 'Vendido'
      : [operation.quantity > operation.remaining ? 'Parcialmente vendido · restam ' + operation.remaining : '',
        reasons.join(' ') || 'Proposta calculada.'].filter(Boolean).join(' · '));
    if (!blocked && operation.remaining) {
      if (operation.approved && receipt && floor != null && unit >= floor && !sameListing && listings?.count < 20
        && (rule.mode !== 'automatic' || suggestion != null)
        && currentRule?.mode !== 'protected') {
        decisions.append(actionButton('Preparar no jogo', () => gameAction(account, {
          action: 'prepare', id: operation.pokemon ? operation.pokemon_id : operation.item_id,
          pokemon: operation.pokemon, price: unit, quantity, currency, days, reserve: operation.reserve,
        })));
      }
      const review = document.createElement('details');
      const title = document.createElement('summary');
      title.textContent = 'Revisar proposta';
      const reviewForm = document.createElement('form');
      const fields = [
        ['quantity', 'Quantidade', operation.proposedQuantity ?? quantity, limit],
        ['unit', 'Preço unitário (' + currencyNames[rule.currency] + ')', unit, Number.MAX_SAFE_INTEGER],
        ['margin', 'Retorno líquido mínimo (%)', rule.margin / 100, 10000],
      ];
      if (operation.pokemon) fields.push(['days', 'Dias', days, 30]);
      for (const [name, label, value, maximum] of fields) {
        const wrapper = document.createElement('label');
        const input = document.createElement('input');
        input.name = name;
        input.type = 'number';
        input.min = name === 'margin' ? '0' : '1';
        if (name === 'margin') input.step = '0.01';
        input.max = String(maximum);
        input.required = true;
        if (Number.isFinite(value)) input.value = value;
        wrapper.append(label, input);
        reviewForm.append(wrapper);
      }
      const save = document.createElement('button');
      save.textContent = 'Aprovar lote para revisão';
      save.disabled = !limit || !operation.quantity;
      reviewForm.append(save);
      reviewForm.addEventListener('submit', event => {
        event.preventDefault();
        const latest = selectedAccount();
        if (latest?.key !== account.key) return;
        const updated = structuredClone(read(latest.key));
        const op = updated.operations[id];
        const fresh = latest.snapshot.targets.find(item => item.key === op.key);
        const chosen = reviewForm.elements.quantity.valueAsNumber;
        const proposedPrice = reviewForm.elements.unit.valueAsNumber;
        const proposedDays = reviewForm.elements.days?.valueAsNumber ?? 1;
        const proposedRule = {...op.rule, margin: Math.round(reviewForm.elements.margin.valueAsNumber * 100)};
        const proposedFloor = resaleFloor(op, proposedRule, {pokemon: op.pokemon, days: proposedDays, dailyFee, minimum, goldFeePct});
        if (op.blocked || fresh?.blocked || updated.rules[op.key]?.mode === 'protected' || !integer(chosen)
          || chosen > (op.pokemon ? 1 : availableQuantity(fresh, op))
          || !integer(proposedPrice) || proposedFloor == null || proposedPrice < proposedFloor) {
          help(reviewForm, 'Confira a reserva, o bloqueio e o piso atualizado antes de aprovar.');
          return;
        }
        Object.assign(op, {approved: true, proposedQuantity: chosen, proposedPrice, days: proposedDays, rule: proposedRule});
        if (commit(latest.key, updated)) {
          operations.replaceChildren();
          render();
        }
      });
      review.append(title, reviewForm);
      decisions.append(review);
      if (operation.approved && operation.remaining) settlementForm(account, id, operation, decisions);
      {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = Boolean(request);
        button.textContent = 'Consultar comparáveis';
        button.addEventListener('click', () => query(account, cacheKey, operation.pokemon
          ? {pokemonId: operation.pokemon_id} : {itemId: operation.item_id}));
        decisions.append(button);
      }
    }
    return row;
  }

  function settlementForm(account, id, operation, parent) {
    const available = [...(sales.get(account.key) ?? [])].filter(([key, sale]) =>
      !Object.hasOwn(read(account.key).settlements ?? {}, key) && sale.timestamp > operation.timestamp
      && sale.currency === operation.rule.currency && sale.quantity <= operation.remaining
      && (operation.pokemon ? sale.pokemon_id === operation.pokemon_id : sale.item_id === operation.item_id && !sale.instance_id));
    if (!available.length) return;
    const details = document.createElement('details');
    const title = document.createElement('summary');
    title.textContent = 'Conciliar venda do histórico';
    const form = document.createElement('form');
    const selector = document.createElement('select');
    selector.setAttribute('aria-label', 'Venda confirmada no Mercado');
    selector.append(...available.map(([id, sale]) => option(id, new Date(sale.timestamp).toLocaleString('pt-BR')
      + ' · ' + sale.quantity + ' un. · ' + money(sale.price, sale.currency) + ' bruto')));
    form.append(selector);
    function amount(label) {
      const field = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '1';
      input.required = true;
      field.append(label, input);
      form.append(field);
      return input;
    }
    const received = amount('Líquido recebido em ' + currencyNames[operation.rule.currency]);
    const daily = operation.pokemon ? amount('Diárias efetivamente pagas em Coins') : null;
    const save = document.createElement('button');
    save.textContent = 'Vincular recebimento';
    form.append(save);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (selectedAccount()?.key !== account.key) return;
      const sale = sales.get(account.key)?.get(selector.value);
      const candidate = structuredClone(read(account.key));
      if (!recordSettlement(candidate, id, sale, received.valueAsNumber, daily?.valueAsNumber ?? 0)) {
        help(form, 'Confira a venda selecionada, a quantidade e o líquido recebido.');
        return;
      }
      if (commit(account.key, candidate)) {
        operations.replaceChildren();
        render();
      }
    });
    details.append(title, form);
    parent.append(details);
  }

  function help(parent, message) {
    let line = parent.querySelector('[role="status"]');
    if (!line) {
      line = document.createElement('p');
      line.setAttribute('role', 'status');
      parent.append(line);
    }
    line.textContent = message;
  }

  function asset(name, icon) {
    const node = document.createElement('span');
    node.className = 'assistant-asset';
    const url = typeof icon === 'string' && (/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(icon) ? icon
      : /^\/(assets|img)\/[\w%./-]+$/.test(icon) ? 'https://pokeidle.io' + icon : null);
    if (url) {
      const image = document.createElement('img');
      image.loading = 'lazy';
      image.decoding = 'async';
      image.src = url;
      image.alt = '';
      image.width = image.height = 32;
      image.addEventListener('error', () => image.remove(), {once: true});
      node.append(image);
    }
    node.append(name);
    return node;
  }

  function actionButton(label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', action);
    return button;
  }

  async function gameAction(account, command, showGame = true) {
    if (selectedAccount()?.key !== account.key) return;
    try {
      if (showGame && !(await openAccount(account.index))) return;
      await invoke('assistant_market', {index: account.index, trainerId: account.snapshot.trainer_id, command});
    } catch (error) {
      listingStatus.textContent = String(error);
    }
  }

  function refreshListings(account, force = false) {
    if (!account || (!force && Date.now() - (refreshed.get(account.key) ?? 0) < 30_000)) return;
    refreshed.set(account.key, Date.now());
    if (force || !account.snapshot.listings) listingStatus.textContent = 'Consultando seus anúncios…';
    void gameAction(account, {action: 'refresh'}, false);
  }

  function estimateFor(quote, currency, minimum) {
    return estimatePokemonPrice(quote.profile, quote.sales ?? [], currency, {
      listings: quote.listings, bounds: quote.bounds, minimum,
    });
  }

  function itemAdvice(quote, published, currency, fallback) {
    const current = quote?.quotes?.[currency] ?? fallback;
    const trades = (quote?.sales ?? []).filter(row => row.currency === marketCurrencies[currency]
      && row.time <= Date.now() && row.time >= Date.now() - 7 * day && integer(row.unitPrice));
    const candidates = trades.map(row => row.unitPrice).sort((a, b) => a - b);
    const middle = candidates[Math.floor((candidates.length - 1) / 2)];
    const result = itemReference(trades, current, currency);
    if (!middle) return {price: integer(current?.lowest) && Date.now() - current.time <= 60 * 60_000 ? current.lowest : undefined,
      reliable: false, detail: quote?.error ?? 'Vendas insuficientes para confirmar a referência da vitrine.'};
    const assessment = assessSale(current, current?.time, Date.now(), trades);
    return {price: published ? middle : result.reference ?? middle,
      reliable: Boolean(result.reference && !quote?.incomplete?.includes(marketCurrencies[currency])),
      detail: [assessment.tone === 'sell' ? 'Boa hora para vender' : assessment.tone === 'wait' ? 'Aguardar' : assessment.label,
        trades.length + ' vendas em sete dias', result.reason].filter(Boolean).join(' · ')};
  }

  let editUnlockTimer;
  function renderListings(account) {
    clearTimeout(editUnlockTimer);
    const deadlines = (account?.snapshot.listings?.items ?? []).map(entry => entry.editableAt).filter(end => end > Date.now());
    if (deadlines.length) editUnlockTimer = setTimeout(() => {
      if (tab === 'listings' && selectedAccount()?.key === account.key) renderListings(account);
    }, Math.min(...deadlines) - Date.now() + 10);
    const listing = account?.snapshot.listings;
    if (!account || listing) listingStatus.textContent = listing
      ? listing.count + (listing.count === 1 ? ' anúncio ativo' : ' anúncios ativos') : '';
    get('assistant-listings-refresh').disabled = !account;
    const signature = JSON.stringify([account?.key, listing, request?.key,
      listing?.items.map(entry => quotes.get(JSON.stringify([account.key, entry.pokemonId ?? 'item:' + entry.itemId]))?.received)]);
    if (listingSignature === signature) return;
    listingSignature = signature;
    listingList.replaceChildren(...(listing?.items ?? []).map(entry => {
      const row = document.createElement('li');
      const currency = entry.currency === 'orb' ? 'gems' : 'coins';
      const key = JSON.stringify([account.key, entry.pokemonId ?? 'item:' + entry.itemId]);
      const quote = quotes.get(key);
      const expiredQuote = quote && Date.now() - quote.received > 30 * 60_000;
      let fair;
      let detail = quote?.error ?? (expiredQuote ? 'Atualize a avaliação do preço.' : '');
      if (!expiredQuote && quote?.profile) {
        const estimate = estimateFor(quote, entry.currency, account.snapshot.minimums?.[currency]);
        fair = estimate.suggested;
        detail = [listingAssessment(entry.price, estimate), pokemonMarketSignal(estimate, {
          partial: quote.listingsIncomplete || quote.incomplete?.includes(entry.currency),
        })].join(' · ');
      } else if (!expiredQuote && quote && entry.itemId) {
        const advice = itemAdvice(quote, true, currency);
        fair = advice.price;
        detail = advice.detail;
        if (fair) {
          const comparison = entry.price < fair * 0.9 ? 'Abaixo' : entry.price > fair * 1.1 ? 'Acima' : 'Próximo';
          detail = comparison + ' da mediana recente · ' + detail;
        }
      }
      row.append(asset(entry.name ?? 'Anúncio #' + entry.id, quote?.portrait ?? entry.icon));
      const info = document.createElement('div');
      const receipt = tradeReceipt(entry.price, entry.remaining, currency, Boolean(entry.pokemonId), 1, 100_000,
        account.snapshot.gold_fee_pct);
      info.textContent = [money(entry.price, currency) + (entry.itemId ? ' / un.' : ''), 'Qtd. ' + entry.remaining,
        receipt && money(receipt.net, currency) + ' líquido após comissão',
        entry.expires && 'Até ' + new Date(entry.expires).toLocaleString('pt-BR')].filter(Boolean).join(' · ');
      row.append(info);
      if (detail || fair) {
        const assessment = document.createElement('div');
        assessment.textContent = [fair && 'Preço de referência ' + money(fair, currency), detail].filter(Boolean).join(' · ');
        row.append(assessment);
      }
      const controls = document.createElement('div');
      controls.className = 'assistant-controls';
      const assess = actionButton('Avaliar preço', () => query(account, key, entry.pokemonId
        ? {pokemonId: entry.pokemonId} : {itemId: entry.itemId}));
      assess.disabled = Boolean(request);
      const editButton = (label, action) => {
        const button = actionButton(label, action);
        button.disabled = entry.editableAt > Date.now();
        if (button.disabled) button.title = 'Edição liberada às ' + new Date(entry.editableAt).toLocaleTimeString('pt-BR');
        return button;
      };
      if (entry.editableAt > Date.now()) info.append(' · Edição às ' + new Date(entry.editableAt).toLocaleTimeString('pt-BR'));
      controls.append(assess, editButton('Editar no jogo', () => gameAction(account, {
        action: 'edit', id: entry.id, currency: entry.currency, price: entry.price,
      })), actionButton('Retirar no jogo', () => gameAction(account, {action: 'remove', id: entry.id})));
      if (fair && fair !== entry.price) controls.append(editButton('Preparar preço de referência', () => gameAction(account, {
        action: 'edit', id: entry.id, currency: entry.currency, price: fair,
      })));
      row.append(controls);
      return row;
    }));
  }

  function fillRule(account, state, target) {
    if (!target) return;
    const rule = state.rules[target.key] ?? {mode: 'protected', currency: target.gemsOnly ? 'gems' : 'coins',
      margin: 3000, reserve: 0, exchange: null};
    form.elements.mode.value = rule.mode;
    form.elements.currency.querySelector('[value="coins"]').disabled = Boolean(target.gemsOnly);
    form.elements.currency.value = target.gemsOnly ? 'gems' : rule.currency;
    form.elements.margin.value = rule.margin / 100;
    form.elements.reserve.value = rule.reserve;
    form.elements.days.value = rule.days ?? 1;
    form.elements.cost.value = rule.cost ?? '';
    form.elements.costCurrency.value = rule.costCurrency ?? rule.currency;
    form.elements.exchange.value = rule.exchange ?? '';
    form.elements.reserve.closest('label').hidden = target.pokemon || target.key.startsWith('pokemon:');
    form.elements.days.closest('label').hidden = !form.elements.reserve.closest('label').hidden;
    summary.textContent = targetHint(account, target, rule);
  }

  function render() {
    const account = selectedAccount();
    const snapshot = account?.snapshot;
    const state = account ? read(account.key) : null;
    const active = Boolean(state?.windows.length && state.windows.at(-1).until == null);
    renderTrade(account);
    status.textContent = !account ? 'Selecione uma conta conectada com treinador identificado.'
      : 'Conta ' + (account.index + 1) + ' · ' + account.trainer
        + (snapshot.initialized && !snapshot.enabled ? ' · Rotom pausado.' : '');
    toggle.textContent = active ? 'Pausar assistente' : 'Iniciar assistente';
    toggle.disabled = !account || (!active && !Object.values(state.rules).some(rule => rule.mode !== 'protected'));
    if (tab === 'listings') renderListings(account);
    if (tab === 'radar' || tab === 'listings' || (tab === 'operations' && operationTab === 'auto')) return;
    const targets = targetList(snapshot);
    const filter = searchKey(search.value.trim());
    const listed = targets.filter(target => (target.pokemon || !target.blocked)
      && (searchKey(target.name) + ' ' + target.id).includes(filter));
    get('assistant-skipped').textContent = targets.filter(target => target.blocked && !target.pokemon && target.active)
      .map(target => target.name + ' · ' + target.blocked).join(' · ');
    const previous = preferred && preferred.key === account?.key ? preferred.target : targetSelect.value;
    const options = listed.map(target => option(target.key, [target.name, target.pokemon && '#' + target.id,
      target.location, target.pokemon && target.level && 'Nv. ' + target.level,
      target.active && 'Rotom', state?.rules[target.key] && modes[state.rules[target.key].mode]].filter(Boolean).join(' · ')));
    if (targetSelect.options.length !== options.length || options.some((entry, index) =>
      entry.value !== targetSelect.options[index]?.value || entry.text !== targetSelect.options[index]?.text)) {
      targetSelect.replaceChildren(...options);
    }
    if (listed.some(target => target.key === previous)) targetSelect.value = previous;
    const target = listed.find(entry => entry.key === targetSelect.value);
    targetSelect.disabled = !listed.length;
    search.disabled = !account;
    form.hidden = !target || Boolean(target.blocked);
    openRule.hidden = form.hidden;
    if (form.hidden && ruleDialog.open) ruleDialog.close();
    const currentSelection = JSON.stringify([account?.key, target?.key]);
    if (picked !== currentSelection) {
      picked = currentSelection;
      fillRule(account, state, target);
    }
    if (!target || target.blocked) summary.textContent = target?.blocked ?? '';
    requestPrice.hidden = !target || (!target.pokemon && !target.key.startsWith('item:'));
    requestPrice.disabled = Boolean(request);
    const rulesList = get('assistant-rules');
    if (!rulesList.contains(document.activeElement)) rulesList.replaceChildren(...targets
      .filter(entry => state?.rules[entry.key] && state.rules[entry.key].mode !== 'protected')
      .map(entry => actionButton(entry.name + ' · ' + modes[state.rules[entry.key].mode], () => {
        search.value = '';
        preferred = {key: account.key, target: entry.key};
        render();
      })));
    const entries = Object.entries(state?.operations ?? {}).sort((a, b) => b[1].timestamp - a[1].timestamp);
    const current = entries.filter(([, operation]) => operation.timestamp > (state?.started ?? 0));
    const bought = current.reduce((count, [, operation]) => count + (operation.quantity ?? 0), 0);
    const realized = Object.values(state?.settlements ?? {}).filter(sale => sale.timestamp > state.started);
    const sold = realized.reduce((count, sale) => count + sale.quantity, 0);
    const profit = {coins: 0n, gems: 0n};
    for (const sale of realized) {
      profit[sale.currency] += BigInt(sale.net);
      profit[sale.costCurrency] -= BigInt(sale.cost);
      profit.coins -= BigInt(sale.dailyCoins);
    }
    const totals = realized.length ? Object.entries(profit).map(([currency, total]) => money(total, currency)).join(' / ') : '—';
    const identified = format.format(bought) + (bought === 1 ? ' unidade' : ' unidades');
    metrics.textContent = 'Sessão · ' + identified + ' em compras identificadas · '
      + format.format(sold) + ' vendidas conciliadas · saldo líquido realizado ' + totals;
    if (tab === 'operations' && !operations.contains(document.activeElement)) {
      operations.replaceChildren(...entries.slice(0, 40).map(([id, operation]) => operationRow(account, state, id, operation)));
    }
    if (tab !== 'pricing') return;
    const priceKey = target && JSON.stringify([account.key, target.pokemon ? target.id : target.key]);
    const detail = get('assistant-quote-detail');
    const targetCard = get('assistant-target-card');
    const selectedQuote = quotes.get(priceKey);
    const gemsOnly = target?.gemsOnly || selectedQuote?.profile?.gemsOnly;
    if (target) {
      const choice = form.elements.currency;
      choice.querySelector('[value="coins"]').disabled = Boolean(gemsOnly);
      if (gemsOnly) choice.value = 'gems';
    }
    targetCard.replaceChildren(...(target ? [asset([target.name, target.pokemon ? target.location
      : target.stock != null ? Math.max(0, target.stock - (target.locked ?? 0)) + ' livres no inventário' : ''].filter(Boolean).join(' · '),
    selectedQuote?.portrait ?? target.icon)] : []));
    detail.textContent = '';
    if (!target || requestPrice.hidden) return;
    if (request?.key === priceKey) detail.textContent = 'Consultando vitrine e vendas recentes…';
    if (target.blocked && target.pokemon) detail.textContent = target.blocked;
    const mode = form.elements.mode.value;
    const currency = gemsOnly ? 'gems' : form.elements.currency.value || 'coins';
    const marketCurrency = marketCurrencies[currency];
    const rule = {mode, currency, margin: Math.round(form.elements.margin.valueAsNumber * 100) || 0,
      exchange: form.elements.exchange.valueAsNumber || null};
    const statedCost = form.elements.cost.valueAsNumber;
    const costCurrency = form.elements.costCurrency.value;
    const days = form.elements.days.valueAsNumber || 1;
    const dailyFee = selectedQuote?.rules?.dailyFee ?? snapshot.daily_fee ?? 100_000;
    const minimum = snapshot.minimums?.[currency] ?? 1;
    const receipts = [...(purchases.get(account.key)?.values() ?? [])];
    const actual = target.pokemon ? receipts.find(row => row.pokemon_id === target.id) : undefined;
    const costs = actual && actual.price ? [{price: actual.price, quantity: 1, currency: actual.currency, source: 'Compra confirmada'}]
      : integer(statedCost) ? [{price: statedCost, quantity: 1, currency: costCurrency, source: 'Custo informado'}]
      : Object.entries(target.caps ?? {}).map(([purchaseCurrency, price]) => ({price, quantity: 1, currency: purchaseCurrency}));
    let suggested;
    let reliable = false;
    if (selectedQuote?.profile) {
      const estimate = estimateFor(selectedQuote, marketCurrency, minimum);
      suggested = estimate.suggested;
      reliable = estimate.confidence !== 'Baixa' && estimate.soldCount >= 2 && !selectedQuote.listingsIncomplete
        && !selectedQuote.incomplete?.includes(marketCurrency);
      detail.textContent += ' ' + [suggested && 'Preço de referência ' + money(suggested, currency),
        pokemonMarketSignal(estimate, {partial: selectedQuote.listingsIncomplete || selectedQuote.incomplete?.includes(marketCurrency)})].filter(Boolean).join(' · ');
    } else if (!target.pokemon && (selectedQuote || target.quotes?.[currency])) {
      const advice = itemAdvice(selectedQuote, false, currency, target.quotes?.[currency]);
      suggested = advice.price;
      reliable = advice.reliable;
      detail.textContent = [suggested && 'Referência por unidade ' + money(suggested, currency), advice.detail].filter(Boolean).join(' · ');
      const ceilings = suggested && Object.keys(target.caps ?? {}).flatMap(unit => {
        const value = suggestedBuyCeiling(suggested, rule, unit, snapshot.gold_fee_pct);
        return value == null ? [] : [money(value, unit)];
      });
      if (ceilings?.length) detail.textContent += ' · Teto sugerido por unidade no Rotom · ' + ceilings.join(' / ') + '.';
    } else if (selectedQuote?.error) detail.textContent = selectedQuote.error;
    if (target.pokemon) detail.textContent += ' · Estadia de ' + days + ' dia(s) por ' + money(days * dailyFee, 'coins') + '.';
    const floors = costs.map(cost => ({cost, floor: resaleFloor(cost, rule, {pokemon: target.pokemon, days, dailyFee, minimum, goldFeePct: snapshot.gold_fee_pct})}));
    for (const {cost, floor} of floors) {
      if (floor == null) {
        detail.textContent += ' · Informe Coins por Gema para calcular o retorno líquido.';
        continue;
      }
      const price = suggested >= floor ? suggested : floor;
      const receipt = tradeReceipt(price, 1, currency, target.pokemon, days, dailyFee, snapshot.gold_fee_pct);
      if (!receipt) continue;
      const converted = currency !== cost.currency || target.pokemon && currency === 'gems';
      const factor = unit => converted && unit === 'gems' ? BigInt(rule.exchange) : 1n;
      const profit = BigInt(receipt.net) * factor(currency) - BigInt(cost.price) * factor(cost.currency) - BigInt(receipt.dailyCoins);
      detail.textContent += ' · ' + (cost.source ?? 'Ao comprar por') + ' ' + money(cost.price, cost.currency)
        + ' · Piso ' + money(floor, currency) + ' · Proposta ' + money(price, currency)
        + ' · ' + money(receipt.net, currency) + ' líquido após comissão'
        + ' · Lucro estimado ' + money(profit, converted ? 'coins' : currency)
        + (suggested && suggested < floor ? ' · Aguardar preço compatível com o retorno.' : '.');
    }
    if (!costs.length) detail.textContent += ' · Informe o custo de compra para calcular o piso e o lucro.';
    const floor = floors.find(entry => entry.cost.source)?.floor;
    const existing = snapshot.listings?.items.some(entry => target.pokemon ? entry.pokemonId === target.id : entry.itemId === target.id);
    const reserve = Math.max(0, form.elements.reserve.valueAsNumber || 0);
    const available = target.pokemon || target.stock > Math.max(reserve, target.locked ?? 0);
    if (!target.blocked && available && !existing && floor != null && suggested >= floor && reliable
      && selectedQuote.received > Date.now() - 30 * 60_000 && snapshot.listings?.count < 20 && mode !== 'protected') {
      targetCard.append(actionButton('Preparar anúncio lucrativo', () => gameAction(account, {action: 'prepare',
        id: target.id, pokemon: Boolean(target.pokemon), price: suggested, quantity: 1, currency: marketCurrency, days, reserve})));
    }
  }

  function queryTarget(account, target, key) {
    query(account, key, target.pokemon ? {pokemonId: target.id} : {itemId: target.id});
  }

  function query(account, key, identifiers) {
    if (request || selectedAccount()?.key !== account.key) return;
    const cached = quotes.get(key);
    if (cached && !cached.error && Date.now() - cached.received < 60_000) return;
    const task = {id: ++requestId, account, key};
    request = task;
    task.timeout = setTimeout(() => finish(task, {error: 'O Mercado demorou para responder.'}), 18_000);
    render();
    invoke('request_pokemon_market', {index: account.index, requestId: task.id, cancel: false, ...identifiers})
      .catch(error => finish(task, {error: String(error)}));
  }

  function finish(task, reply) {
    if (request !== task) return;
    clearTimeout(task.timeout);
    request = undefined;
    if (accounts.get(task.account.index)?.key === task.account.key) {
      if (quotes.size >= 48 && !quotes.has(task.key)) quotes.delete(quotes.keys().next().value);
      quotes.set(task.key, {...reply, received: Date.now()});
    }
    if (!view.closest('[hidden]') && !document.hidden) render();
  }

  const listening = events.listen('deck-pokemon-market', ({payload: [index, reply]}) => {
    if (request?.id === reply.requestId && request.account.index === index) finish(request, reply);
  });
  targetSelect.addEventListener('change', () => {
    preferred = {key: selectedAccount()?.key, target: targetSelect.value};
    render();
  });
  search.addEventListener('input', () => render());
  form.addEventListener('input', () => render());
  get('assistant-listings-refresh').addEventListener('click', () => refreshListings(selectedAccount(), true));
  setInterval(() => {
    if (tab === 'listings' && view.getClientRects().length && !document.hidden) refreshListings(selectedAccount(), true);
  }, 60_000);
  requestPrice.addEventListener('click', async () => {
    const account = selectedAccount();
    const target = targetList(account?.snapshot).find(entry => entry.key === targetSelect.value);
    if (!target) return;
    await listening;
    queryTarget(account, target, JSON.stringify([account.key, target.pokemon ? target.id : target.key]));
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const account = selectedAccount();
    const target = targetList(account?.snapshot).find(entry => entry.key === targetSelect.value);
    if (!target || target.blocked) return;
    const {mode, currency, margin, reserve, exchange, days, cost, costCurrency} = form.elements;
    const rule = {mode: mode.value, currency: currency.value, margin: Math.round(margin.valueAsNumber * 100),
      reserve: reserve.valueAsNumber, exchange: exchange.valueAsNumber || null, days: days.valueAsNumber || 1, cost: cost.valueAsNumber || null, costCurrency: costCurrency.value};
    if (!integer(rule.margin, 0) || !integer(rule.reserve, 0) || (rule.exchange != null && !integer(rule.exchange))) return;
    const state = structuredClone(read(account.key));
    state.rules[target.key] = rule;
    updateWindow(account, state, Date.now());
    if (commit(account.key, state)) {
      ruleDialog.close();
      fillRule(account, state, target);
      render();
    }
  });
  toggle.addEventListener('click', () => {
    const account = selectedAccount();
    if (!account) return;
    const state = structuredClone(read(account.key));
    const last = state.windows.at(-1);
    const now = Date.now();
    if (last && last.until == null) last.until = now;
    else {
      const rules = activeRules(account, state);
      if (!Object.values(state.rules).some(rule => rule.mode !== 'protected')) return;
      state.started = now;
      state.windows.push({from: now, rules});
    }
    if (commit(account.key, state)) {
      render();
      invoke('assistant_transition', {index: account.index, trainerId: account.snapshot.trainer_id,
        active: state.windows.at(-1).until == null}).catch(error => { status.textContent = String(error); });
    }
  });
  return {
    updateAccount, ingest, isActive,
    show(index) {
      if (selected !== index) {
        preferred = undefined;
        search.value = '';
        tradeDialog.close();
        ruleDialog.close();
      }
      selected = index;
      render();
      if (tab === 'listings') refreshListings(selectedAccount());
    },
  };
}
