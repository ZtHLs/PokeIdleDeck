import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {availableQuantity, collectPurchases, itemReference, portionCost, recordSettlement,
  resaleFloor, tradeReceipt} from '../dist/market-assistant.js';
import {estimatePokemonPrice} from '../dist/pokemon-pricing.js';

const now = 1_796_400_000_000;
const rule = {mode: 'automatic', currency: 'coins', margin: 2000, reserve: 80, initialLocked: 0};
const target = {key: 'item:40', stock: 100, locked: 0, active: true};
const purchase = {id: 'receipt-a', item: 'Fragmento', item_id: 40, timestamp: now + 10,
  price: 1000, currency: 'coins', quantity: 20};
const assistant = () => ({started: now, windows: [{from: now, rules: {'item:40': rule}}], operations: {}, settlements: {}});

test('calcula piso com comissão por unidade e cobre todas as vendas parciais do lote', () => {
  assert.equal(tradeReceipt(1200, 1, 'coins', false).net, 1020);
  assert.equal(tradeReceipt(3, 1, 'gems', false).net, 2);
  assert.equal(tradeReceipt(3, 2, 'gems', false).net, 5);
  assert.equal(resaleFloor({price: 1000, quantity: 1, currency: 'coins'}, rule), 1412);
  const floor = resaleFloor(purchase, rule);
  assert.equal(floor, 71);
  for (let quantity = 1; quantity <= 20; quantity++) {
    assert.ok(tradeReceipt(floor, quantity, 'coins', false).net >= quantity * 60);
  }
});

test('moedas independentes, equivalência explícita e diária de Pokémon', () => {
  assert.equal(resaleFloor(purchase, {...rule, currency: 'gems'}), undefined);
  assert.equal(resaleFloor(purchase, {...rule, currency: 'gems', exchange: 25}), 4);
  assert.equal(tradeReceipt(10000, 1, 'gems', true, 2).net, 9110);
  assert.equal(tradeReceipt(10000, 1, 'gems', true, 2).dailyCoins, 200000);
  assert.equal(tradeReceipt(10000, 2, 'gems', true), undefined);
  assert.equal(resaleFloor({price: 10, quantity: 1, currency: 'gems'}, {...rule, currency: 'gems'}, {pokemon: true}), undefined);
});

test('mantém 80 unidades pessoais, reduz após consumo e respeita bloqueios', () => {
  const operation = {remaining: 20, reserve: 80, initialLocked: 0};
  assert.equal(availableQuantity(target, operation), 20);
  assert.equal(availableQuantity({...target, stock: 95}, operation), 15);
  assert.equal(availableQuantity({...target, stock: 120}, {...operation, stockLimit: 15}), 15);
  assert.equal(availableQuantity({...target, locked: 20}, operation), 0);
  assert.equal(availableQuantity(target, {...operation, remaining: 3}), 3);
});

test('distingue transações iguais, mantém custos efetivos e exige revisão de origem', () => {
  const state = assistant();
  const snapshot = {targets: [target]};
  assert.equal(collectPurchases(state, snapshot, [{...purchase, timestamp: now}]), false);
  assert.equal(collectPurchases(state, snapshot, [purchase, purchase, {...purchase, id: 'receipt-b'},
    {...purchase, id: 'receipt-c', quantity: 9, price: 630}]), true);
  const entries = Object.values(state.operations);
  assert.deepEqual(entries.map(operation => operation.price), [1000, 1000, 630]);
  assert.ok(entries.every(operation => !operation.approved));
  assert.equal(collectPurchases(state, snapshot, [purchase, {...purchase, id: null}]), false);
  state.windows[0].until = now + 20;
  assert.equal(collectPurchases(state, snapshot, [{...purchase, id: 'after-pause', timestamp: now + 30}]), false);
  assert.equal(collectPurchases(state, snapshot, [{...purchase, id: 'other-target', item_id: 99}]), false);
});

test('concilia vendas parciais pelo histórico confirmado sem dobrar o líquido', () => {
  const state = assistant();
  const buy = {...purchase, quantity: 30, price: 1001};
  collectPurchases(state, {targets: [target]}, [buy]);
  const [id] = Object.keys(state.operations);
  const sale = {...purchase, id: 'sale', timestamp: now + 60, quantity: 8, price: 400};
  assert.equal(recordSettlement(state, id, sale, 340), false);
  state.operations[id].approved = true;
  assert.equal(recordSettlement(state, id, sale, 340), true);
  assert.equal(state.operations[id].remaining, 22);
  assert.equal(recordSettlement(state, id, sale, 340), false);
  assert.equal(state.settlements[JSON.stringify(['sale', now + 60])].cost, 266);
  assert.equal(portionCost(1001, 30, 0, 8) + portionCost(1001, 30, 8, 22), 1001);
  assert.equal(recordSettlement(state, id, {...sale, id: 'wrong', item_id: 41}, 340), false);
});

test('sugere preço com vendas unitárias recentes e concorrência verificável', () => {
  const trade = {unitPrice: 150, time: now - 1000, currency: 'gold', quantity: 30};
  const quote = {lowest: 110, time: now};
  assert.match(itemReference([trade], quote, 'coins', now).reason, /três transações/);
  const rows = [trade, {...trade, unitPrice: 100, quantity: 1}, {...trade, unitPrice: 160, quantity: 2}];
  assert.deepEqual(itemReference(rows, quote, 'coins', now), {reference: 110, transactions: 3, volume: 33});
  assert.match(itemReference(rows, {...quote, time: now - 2_000_000}, 'coins', now).reason, /antiga/);
});

test('poderes PvP e PvE afetam o ajuste e a similaridade de Pokémon', () => {
  const profile = {pvpPower: 9000, pvePower: 20000, level: 200, score: 5, speciesId: 16, power: 3};
  const row = {...profile, price: 2000, time: now, currency: 'orb'};
  const identical = estimatePokemonPrice(profile, [row], 'orb', {now});
  for (const field of ['pvpPower', 'pvePower']) {
    const adjusted = estimatePokemonPrice(profile, [{...row, [field]: row[field] / 2}], 'orb', {now});
    assert.ok(adjusted.suggested > identical.suggested);
    assert.ok(adjusted.rows[0].weight < identical.rows[0].weight);
  }
});

test('o veredito usa nota, IV e nível mesmo com raridade e poderes diferentes', () => {
  const profile = {level: 200, score: 5, iv: 165, speciesId: 16, power: 3, rarity: 'common', pvpPower: 9000};
  const row = {...profile, rarity: 'rare', power: 5, pvpPower: 99999, price: 2000, time: now, currency: 'orb'};
  const compare = overrides => estimatePokemonPrice(profile, [{...row, ...overrides}], 'orb', {now}).rows[0].comparison;
  assert.equal(compare({}), 'Semelhante');
  assert.equal(compare({iv: 160}), 'Seu Pokémon é superior');
  assert.equal(compare({level: 201}), 'Seu Pokémon é inferior');
  assert.equal(compare({score: 4.9, iv: 170}), 'Atributos mistos');
  assert.match(compare({iv: undefined}), /indisponível/);
});
