import {estimatePokemonPrice} from './pokemon-pricing.js';

const currencyNames = {coins: 'Coins', gems: 'Gemas'};
const marketCurrencies = {coins: 'gold', gems: 'orb'};
const modes = {protected: 'Protegido', manual: 'Manual', automatic: 'Automático'};
const format = new Intl.NumberFormat('pt-BR');
const maxMoney = BigInt(Number.MAX_SAFE_INTEGER);
const money = (value, currency) => value == null ? '—' : format.format(value) + ' ' + currencyNames[currency];
const integer = (value, min = 1) => Number.isSafeInteger(value) && value >= min;
const ceil = (value, divisor) => (value + divisor - 1n) / divisor;
const day = 86_400_000;

function commission(gross, currency, pokemon) {
  if (currency === 'coins' || !pokemon) return ceil(gross * 15n, 100n);
  const first = gross < 500n ? gross : 500n;
  const second = gross - first < 4500n ? gross - first : 4500n;
  return ceil(first * 1300n + second * 1000n + (gross - first - second) * 750n, 10_000n);
}

export function tradeReceipt(unit, quantity, currency, pokemon, days = 1, dailyFee = 100_000) {
  if (!integer(unit) || !integer(quantity) || !Object.hasOwn(currencyNames, currency)) return;
  if (pokemon && (quantity !== 1 || !integer(days) || days > 30 || !integer(dailyFee))) return;
  const gross = BigInt(unit) * BigInt(quantity);
  if (gross > maxMoney) return;
  const fee = commission(gross, currency, pokemon);
  return {gross: Number(gross), fee: Number(fee), net: Number(gross - fee), dailyCoins: pokemon ? days * dailyFee : 0};
}

export function portionCost(total, quantity, offset, sold) {
  if (!integer(total) || !integer(quantity) || !integer(offset, 0) || !integer(sold, 0) || offset + sold > quantity) return;
  return Number(BigInt(total) * BigInt(offset + sold) / BigInt(quantity)
    - BigInt(total) * BigInt(offset) / BigInt(quantity));
}

export function resaleFloor(purchase, rule, {pokemon = false, days = 1, dailyFee = 100_000, minimum = 1} = {}) {
  const {currency, margin, exchange} = rule;
  if (!integer(purchase.price) || !integer(purchase.quantity) || !integer(margin, 0)
    || !Object.hasOwn(currencyNames, purchase.currency) || !Object.hasOwn(currencyNames, currency)) return;
  const needsExchange = purchase.currency !== currency || (pokemon && currency === 'gems');
  if (needsExchange && !integer(exchange)) return;
  const coinValue = unit => unit === 'gems' && needsExchange ? BigInt(exchange) : 1n;
  const unitCost = ceil(BigInt(purchase.price), BigInt(purchase.quantity));
  const target = ceil(unitCost * coinValue(purchase.currency) * (10_000n + BigInt(margin)), 10_000n);
  const meets = price => {
    const receipt = tradeReceipt(price, 1, currency, pokemon, days, dailyFee);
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

function suggestedBuyCeiling(reference, rule, purchaseCurrency) {
  const receipt = tradeReceipt(reference, 1, rule.currency, false);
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

export function createAssistant(get, invoke, events) {
  const view = get('market-assistant');
  const form = get('assistant-rule');
  const targetSelect = get('assistant-target');
  const status = get('assistant-status');
  const summary = get('assistant-summary');
  const metrics = get('assistant-metrics');
  const operations = get('assistant-operations');
  const toggle = get('assistant-toggle');
  const requestPrice = get('assistant-price');
  const accounts = new Map();
  const stored = new Map();
  const quotes = new Map();
  const sales = new Map();
  let selected;
  let request;
  let requestId = 3_000_000;
  let picked;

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

  function activeRules(account, state) {
    return Object.fromEntries(account.snapshot.targets.flatMap(target => {
      const rule = state.rules[target.key];
      return target.active && !target.blocked && rule && rule.mode !== 'protected'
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
      if (snapshot.initialized) {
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
    if (index === selected && !view.hidden) render();
  }

  function ingest(index, trainer, rows, history = 'purchases') {
    const account = accounts.get(index);
    if (!account || trainer !== account.trainer) return;
    const state = read(account.key);
    if (!state.started) return;
    if (history === 'sales') {
      const entries = sales.get(account.key) ?? new Map();
      for (const row of rows) {
        if (row.id && row.timestamp > state.windows[0].from) entries.set(JSON.stringify([row.id, row.timestamp]), row);
      }
      while (entries.size > 120) entries.delete(entries.keys().next().value);
      sales.set(account.key, entries);
      if (selected === index && !view.hidden) render();
      return;
    }
    const next = structuredClone(state);
    if (collectPurchases(next, account.snapshot, rows) && commit(account.key, next) && selected === index && !view.hidden) render();
  }

  function option(value, label) {
    return new Option(label, value);
  }

  function targetHint(account, target, rule) {
    if (!target) return '';
    const caps = Object.entries(target.caps).map(([currency, price]) => money(price, currency)).join(' ou ');
    return [account.trainer, target.name, caps ? 'teto do Rotom ' + caps + ' por unidade' : 'Confirmar moeda na compra',
      'revender em ' + currencyNames[rule.currency], 'retorno líquido mínimo de ' + format.format(rule.margin / 100) + '%',
      modes[rule.mode]].join(' · ');
  }

  function operationRow(account, state, id, operation) {
    const row = document.createElement('tr');
    const target = account.snapshot.targets.find(entry => entry.key === operation.key);
    const rule = operation.rule;
    const cacheKey = JSON.stringify([account.key, operation.pokemon ? operation.pokemon_id : operation.key]);
    const quote = quotes.get(cacheKey);
    const currentRule = state.rules[operation.key];
    const blocked = operation.blocked || target?.blocked
      || (operation.shiny && rule.currency !== 'gems' ? 'O jogo exige Gemas para Shiny.' : '');
    const limit = operation.pokemon ? 1 : availableQuantity(target, operation);
    const quantity = Math.min(operation.proposedQuantity ?? operation.quantity ?? 0, limit);
    const days = operation.days ?? 1;
    const dailyFee = quote?.rules?.dailyFee ?? account.snapshot.daily_fee ?? 100_000;
    const minimum = account.snapshot.minimums?.[rule.currency] ?? 1;
    const floor = resaleFloor(operation, rule, {pokemon: operation.pokemon, days, dailyFee, minimum});
    const currency = marketCurrencies[rule.currency];
    let price;
    if (quote?.profile && Array.isArray(quote.sales) && operation.pokemon && quote.received >= Date.now() - 30 * 60_000) {
      const estimate = estimatePokemonPrice(quote.profile, quote.sales, currency, {listings: quote.listings,
        bounds: quote.bounds, minimum});
      if (estimate.confidence !== 'Baixa' && estimate.soldCount >= 2) price = estimate.lower ?? estimate.suggested;
    }
    if (quote && !operation.pokemon) price = itemReference(quote.sales ?? [], target?.quotes?.[rule.currency], rule.currency);
    const reference = operation.pokemon ? price : price?.reference;
    const suggestion = reference >= floor ? reference : undefined;
    const unit = operation.proposedPrice ?? suggestion ?? floor;
    const receipt = tradeReceipt(unit, quantity, rule.currency, operation.pokemon, days, dailyFee);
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
    row.insertCell().textContent = operation.item + (operation.pokemon ? ' #' + operation.pokemon_id : '');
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
        const proposedFloor = resaleFloor(op, proposedRule, {pokemon: op.pokemon, days: proposedDays, dailyFee, minimum});
        if (op.blocked || fresh?.blocked || updated.rules[op.key]?.mode === 'protected' || !integer(chosen)
          || chosen > (op.pokemon ? 1 : availableQuantity(fresh, op))
          || !integer(proposedPrice) || (proposedFloor != null && proposedPrice < proposedFloor)) {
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
      if (operation.pokemon) {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = Boolean(request);
        button.textContent = 'Consultar comparáveis';
        button.addEventListener('click', () => query(account, cacheKey, {pokemonId: operation.pokemon_id}));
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

  function fillRule(account, state, target) {
    if (!target) return;
    const rule = state.rules[target.key] ?? {mode: 'protected', currency: target.gemsOnly ? 'gems' : 'coins',
      margin: 2000, reserve: 0, exchange: null};
    form.elements.mode.value = rule.mode;
    form.elements.currency.querySelector('[value="coins"]').disabled = Boolean(target.gemsOnly);
    form.elements.currency.value = target.gemsOnly ? 'gems' : rule.currency;
    form.elements.margin.value = rule.margin / 100;
    form.elements.reserve.value = rule.reserve;
    form.elements.exchange.value = rule.exchange ?? '';
    form.elements.reserve.closest('label').hidden = target.key.startsWith('pokemon:');
    summary.textContent = targetHint(account, target, rule);
  }

  function render() {
    const account = selectedAccount();
    const snapshot = account?.snapshot;
    const state = account ? read(account.key) : null;
    const active = Boolean(state?.windows.length && state.windows.at(-1).until == null);
    const targets = snapshot?.targets ?? [];
    const listed = targets.filter(target => !target.blocked);
    get('assistant-skipped').textContent = targets.filter(target => target.blocked && target.active)
      .map(target => target.name + ' · ' + target.blocked).join(' · ');
    const previous = targetSelect.value;
    const options = listed.map(target => option(target.key, target.name
      + (target.blocked ? ' · ' + target.blocked : target.active ? ' · ativo' : ' · salvo')));
    if (targetSelect.options.length !== options.length || options.some((entry, index) =>
      entry.value !== targetSelect.options[index]?.value || entry.text !== targetSelect.options[index]?.text)) {
      targetSelect.replaceChildren(...options);
      if (listed.some(target => target.key === previous)) targetSelect.value = previous;
    }
    const target = listed.find(entry => entry.key === targetSelect.value);
    targetSelect.disabled = !listed.length;
    form.hidden = !target || Boolean(target.blocked);
    const currentSelection = JSON.stringify([account?.key, target?.key]);
    if (picked !== currentSelection) {
      picked = currentSelection;
      fillRule(account, state, target);
    }
    if (!target || target.blocked) summary.textContent = target?.blocked ?? '';
    status.textContent = !account ? 'Selecione uma conta conectada com treinador identificado.'
      : !snapshot.initialized ? 'Aguardando o estado do Rotom nesta sessão.'
      : !snapshot.enabled ? 'Rotom pausado.'
      : !targets.some(entry => entry.active) ? 'Rotom habilitado sem alvos em execução.'
      : active ? 'Assistente acompanhando compras novas.'
      : 'Autorize os alvos que deseja acompanhar.';
    toggle.textContent = active ? 'Pausar assistente' : 'Iniciar assistente';
    toggle.disabled = !account || (!active && !Object.keys(activeRules(account, state)).length);
    requestPrice.hidden = !target || Boolean(target.blocked) || !target.key.startsWith('item:');
    requestPrice.disabled = Boolean(request);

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
    if (!operations.contains(document.activeElement)) {
      operations.replaceChildren(...entries.slice(0, 40).map(([id, operation]) => operationRow(account, state, id, operation)));
    }
    const priceKey = target && JSON.stringify([account.key, target.key]);
    const detail = get('assistant-quote-detail');
    detail.textContent = '';
    const selectedQuote = quotes.get(priceKey);
    if (selectedQuote && target) {
      const rule = state.rules[target.key] ?? {currency: 'coins', margin: 2000};
      const reference = itemReference(selectedQuote.sales ?? [], target.quotes?.[rule.currency], rule.currency);
      detail.textContent = selectedQuote.error ?? reference.reason
        ?? ('Referência conservadora: ' + money(reference.reference, rule.currency) + ' por unidade · '
          + reference.transactions + ' transações · ' + reference.volume + ' unidades vendidas em sete dias.');
      if (reference.reference) {
        const ceilings = Object.keys(target.caps).flatMap(currency => {
          const value = suggestedBuyCeiling(reference.reference, rule, currency);
          return value == null ? [] : [money(value, currency)];
        });
        if (ceilings.length) detail.textContent += ' Teto sugerido por unidade no Rotom · ' + ceilings.join(' / ') + '.';
      }
    }
  }

  function query(account, key, identifiers) {
    if (request || selectedAccount()?.key !== account.key) return;
    const cached = quotes.get(key);
    if (cached && Date.now() - cached.received < 60_000) return;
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
      if (quotes.size >= 32) quotes.delete(quotes.keys().next().value);
      quotes.set(task.key, {...reply, received: Date.now()});
    }
    if (!view.hidden) render();
  }

  const listening = events.listen('deck-pokemon-market', ({payload: [index, reply]}) => {
    if (request?.id === reply.requestId && request.account.index === index) finish(request, reply);
  });
  targetSelect.addEventListener('change', () => render());
  requestPrice.addEventListener('click', async () => {
    const account = selectedAccount();
    const target = account?.snapshot.targets.find(entry => entry.key === targetSelect.value);
    if (!target || target.blocked) return;
    await listening;
    query(account, JSON.stringify([account.key, target.key]), {itemId: target.id});
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const account = selectedAccount();
    const target = account?.snapshot.targets.find(entry => entry.key === targetSelect.value);
    if (!target || target.blocked) return;
    const {mode, currency, margin, reserve, exchange} = form.elements;
    const rule = {mode: mode.value, currency: currency.value, margin: Math.round(margin.valueAsNumber * 100),
      reserve: reserve.valueAsNumber, exchange: exchange.valueAsNumber || null};
    if (!integer(rule.margin, 0) || !integer(rule.reserve, 0) || (rule.exchange != null && !integer(rule.exchange))) return;
    const state = structuredClone(read(account.key));
    state.rules[target.key] = rule;
    updateWindow(account, state, Date.now());
    if (commit(account.key, state)) {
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
      if (!Object.keys(rules).length) return;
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
    updateAccount, ingest,
    show(index) {
      selected = index;
      render();
    },
  };
}
