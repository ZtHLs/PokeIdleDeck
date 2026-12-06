import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const pricingModel = await readFile(new URL('../dist/market-pricing-model.js', import.meta.url), 'utf8');
const source = await readFile(new URL('../src-tauri/src/background.js', import.meta.url), 'utf8');

async function openSession(market = {}, balances = {}, rotom = true, initialTrade, manualFeed = false) {
  const base = 1_800_000_000_000;
  let time = base;
  let nextTimer = 0;
  const timers = new Map();
  const reports = [];
  const messages = [];
  const local = new Map();
  if (initialTrade) local.set('idledeck.pokemon-trade.15', JSON.stringify(initialTrade));
  const sent = [];
  const feed = [];
  const currency = {textContent: '0'};
  class Clock extends Date {
    static now() { return time; }
  }
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    url = 'wss://pokeidle.io/';
    send(data) {
      const packet = JSON.parse(data);
      if (packet.t !== 'market.listar' || packet.moeda !== '' || packet.ordem !== 'recentes' || !Array.isArray(packet.criterios)) {
        sent.push(packet);
        return;
      }
      feed.push(packet);
      if (!manualFeed) context.setTimeout(() => this.receive({
        t: 'market', aba: 'vitrine', seq: packet.seq, pagina: packet.pagina, linhas: [],
      }));
    }
    receive(data) { this.dispatchEvent(new MessageEvent('message', {data: JSON.stringify(data)})); }
  }
  class Campo {
    frames = 0;
    quadro() { this.frames++; }
  }
  const root = {classList: {contains: name => name === 'modo-ultra', toggle() {}}, setAttribute() {},
    append() {}, removeAttribute() {}, hasAttribute: () => false};
  const document = {documentElement: root, hidden: true, addEventListener() {},
    getElementById: id => id === 'tr-gold' ? currency : null,
    createElement: () => ({getContext: () => ({drawImage() {}}), toDataURL: () => 'data:image/png;base64,c3ByaXRl'}),
  };
  const context = {document, location: {origin: 'https://pokeidle.io', pathname: '/app'}, WebSocket: Socket,
    Date: Clock, chrome: {webview: {postMessage: value => {
      if (value.startsWith('idledeck:')) reports.push(JSON.parse(value.slice('idledeck:'.length)));
    }}}, addEventListener(type, callback) { if (type === 'message') this.onRotomMessage = callback; },
    postMessage: data => messages.push(data),
    localStorage: {getItem: key => local.get(key), setItem: (key, value) => local.set(key, value)},
    sessionStorage: {getItem: () => null, setItem() {}},
    fetch: async () => ({ok: false}),
    loadModule: async path => {
      if (path === '/campo.mjs') return {Campo};
      if (path === '/preferencias.mjs') return {otimizadoLigado: () => true};
      if (path === '/sprites.mjs') return {
        carregarOutfit: async look => { assert.equal(look, 731); return {imagens: [{}]}; },
        quadrosDe: () => [{w: 16, h: 16, x: 0, y: 0, pagina: 0}],
      };
      return {};
    },
    setTimeout(callback, delay = 0) {
      const id = ++nextTimer;
      timers.set(id, {callback, due: time + delay});
      return id;
    },
    clearTimeout: id => timers.delete(id),
  };
  runInNewContext('window = globalThis; ' + pricingModel + source.replaceAll("import(", "loadModule("), context);
  const game = runInNewContext('new WebSocket()', context);
  context.rotomInit = {source: 'ROTOM_POPUP', type: 'INIT_SNIPER', enabled: true, rules: []};
  if (rotom) runInNewContext('onRotomMessage({source: window, data: rotomInit})', context);
  const welcome = {
    t: 'welcome', estado: {id: 15, nick: 'Treinador', level: 80, gold: 5_000_000, orbs: 0,
      diamonds: 4, pokemons: [], items: {}, cheio: true, ...balances},
    mercado: {catalogo: [], taxaGoldPct: 15, precoMinGold: 100_000, precoMinOrb: 1, taxaDiaria: 100_000, ...market},
  };
  game.receive(welcome);
  await Promise.resolve();
  await Promise.resolve();
  function tick(amount) {
    const end = time + amount;
    for (;;) {
      const next = [...timers].filter(([, entry]) => entry.due <= end).sort((a,b) => a[1].due - b[1].due)[0];
      if (!next) break;
      const [id, {due, callback}] = next;
      time = due;
      timers.delete(id);
      callback();
    }
    time = end;
  }
  function tickUntil(condition, timeout = 30_000) {
    const end = time + timeout;
    while (!condition() && time < end) {
      const due = Math.min(end, ...[...timers.values()].map(timer => timer.due));
      tick(due - time);
    }
    assert.ok(condition(), 'A condição esperada não ocorreu no tempo simulado');
  }
  return {context, game, sent, feed, reports, local, tick, tickUntil, now: () => time, base, currency, messages, document, Campo};
}

test('Snipe compra apenas fragmentos, casas e bicicletas e só avança pela quantidade confirmada', async () => {
  const catalogo = [
    {id: 20, nome: 'Fragmento de Chave', icone: '/img/itens/fragmento.png'},
    {id: 21, nome: 'Casa Comum', categoria: 'casa'},
    {id: 22, nome: 'Bicicleta Comum', categoria: 'bicicleta'},
    {id: 23, nome: 'Ultra Ball', categoria: 'ball'},
  ];
  const {context, game, sent, reports, local, tick, tickUntil, now} = await openSession({catalogo}, {orbs: 100}, false);
  const command = input => context.idleDeckAssistantMarket(15, input);
  const state = () => JSON.parse(local.get('idledeck.market-snipe.15') ?? 'null');
  const last = type => sent.findLast(message => message.t === type);
  const offers = (id, type, fields = {}) => {
    const query = last('market.item');
    game.receive({t: 'market', aba: 'item', seq: query.seq, itemId: query.itemId, moeda: query.moeda, linhas: [
      {id, tipo: type, vendedor: 'Vendedor', preco: 5, qtd: 10, ...fields},
    ]});
  };
  tick(400);
  assert.deepEqual(reports.findLast(report => report.kind === 'assistant').snapshot.snipe.targets.map(item => item.id).sort(), [20, 21, 22]);
  command({action: 'snipeSave', id: 23, coinCap: 100, quantity: 1});
  assert.equal(state(), null);
  command({action: 'snipeSave', id: 20, gemCap: 10, quantity: 3});
  command({action: 'snipeStart'});
  tick(0);
  assert.equal(last('market.item').itemId, 20);
  offers(90, 'item');
  assert.deepEqual({...last('market.comprar')}, {t: 'market.comprar', id: 90, qtd: 3, preco: 5, moeda: 'orb', sorteioUi: 1});
  assert.equal(state().log[0].at, now());
  assert.equal(state().rules[0].confirmed, 0);
  game.receive({t: 'batalha', ev: [{k: 'mktSorteio', id: 90, fase: 'entrou'}, {k: 'mktSorteio', id: 90, fase: 'fim', ok: true}]});
  assert.equal(state().log[0].status, 'draw');
  assert.equal(state().rules[0].confirmed, 0);
  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: 999, qtd: 3, itemId: 20}]});
  assert.equal(state().rules[0].confirmed, 0);
  tick(500);
  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: 90, qtd: 2, itemId: 20}]});
  assert.equal(state().rules[0].confirmed, 2);
  assert.equal(state().log[0].confirmedAt, now());
  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: 90, qtd: 2, itemId: 20}]});
  assert.equal(state().rules[0].confirmed, 2);
  const previous = last('market.item');
  tickUntil(() => last('market.item') !== previous);
  offers(91, 'item');
  assert.equal(last('market.comprar').qtd, 1);
  game.receive({t: 'batalha', ev: [{k: 'mktSorteio', id: 91, fase: 'fim', perdeu: true}]});
  assert.equal(state().log[0].status, 'failed');
  assert.equal(state().rules[0].confirmed, 2);
  command({action: 'snipeRemove', id: 20});
  command({action: 'snipeSave', id: 21, coinCap: 100, quantity: null});
  command({action: 'snipeStart'});
  tickUntil(() => last('market.item').itemId === 21);
  offers(92, 'casa', {ficha: {casaId: 25}});
  assert.equal(last('market.comprar').qtd, 1);
  game.receive({t: 'batalha', ev: [{k: 'mktSorteio', id: 92, fase: 'fim', ok: true}]});
  command({action: 'snipePause'});
  const history = last('market.historicoCompras');
  game.receive({t: 'market', aba: 'historicoCompras', seq: history.seq, pagina: history.pagina, linhas: [
    {id: 92, tipo: 'casa', descricao: 'Casa Comum', casaId: 25, bruto: 5, moeda: 'gold', em: now()},
  ]});
  assert.equal(state().rules[0].confirmed, 1);
  assert.equal(state().rules[0].quantity, null);
  assert.equal(state().log[0].instanceId, 25);
  assert.equal(reports.findLast(report => report.kind === 'market_history').rows[0].icon, '/img/itens/casa-comum.png');
  command({action: 'snipeRemove', id: 21});
  command({action: 'snipeSave', id: 22, coinCap: 100, quantity: 1});
  command({action: 'snipeStart'});
  tickUntil(() => last('market.item').itemId === 22);
  offers(93, 'bicicleta', {ficha: {bicicletaId: 35}});
  assert.equal(last('market.comprar').qtd, 1);
  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: 93, bicicletaId: 35}]});
  assert.equal(state().rules[0].confirmed, 1);
  assert.equal(state().log[0].instanceId, 35);
  assert.equal(reports.findLast(report => report.kind === 'market_history').rows[0].icon, '/img/itens/bicicleta-comum.png');
  tick(31 * 60_000);
  assert.equal(last('market.criar'), undefined);
});

test('revenda em sessão oculta valida a margem, registra a compra e só anuncia após receber o Pokémon', async () => {
  const {context, game, sent, reports, local, tick, tickUntil, now, base} = await openSession({cooldownCompraMs: 180_000});
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha: {...pokemon, id: 430}, vendedor: 'Vendedor', tipo: 'pokemon', moeda: 'gold', preco: 1_100_000};
  const latest = type => sent.findLast(message => message.t === type);
  const offerPage = (order, lines, aba = 'vitrine') => game.receive({t: 'market', aba,
    seq: order.seq, pagina: 0, linhas: lines});
  tick(400);
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', margin: 50});
  tick(0);
  offerPage(latest('market.listar'), [offer]);
  const sales = [1, 2, 3].map(id => ({...offer, id, em: base - id * 1000, bruto: 2_000_000}));
  offerPage(latest('market.historicoGlobal'), sales, 'historicoGlobal');
  offerPage(latest('market.listar'), [offer, {...offer, id: 73, preco: 1_500_000}]);
  assert.equal(latest('market.comprar'), undefined);

  const previousListing = latest('market.listar');
  tickUntil(() => latest('market.listar') !== previousListing);
  const unlock = now() + 120_000;
  const secondOffer = {...offer, id: 74, preco: 1_000_000, ficha: pokemon, criadoEm: now(), compravelEm: unlock};
  offerPage(latest('market.listar'), [secondOffer]);
  offerPage(latest('market.historicoGlobal'), sales, 'historicoGlobal');
  offerPage(latest('market.listar'), [secondOffer]);
  tick(119_999);
  game.receive({t: 'estado', servidorAgora: unlock - 3001});
  tick(3000);
  assert.equal(latest('market.comprar'), undefined);
  tick(1);
  offerPage(latest('market.historicoGlobal'), sales, 'historicoGlobal');
  offerPage(latest('market.listar'), [secondOffer]);
  assert.equal(latest('market.comprar').id, 74);
  assert.equal(latest('market.criar'), undefined);
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0].pokemonId, 431);

  game.receive({t: 'batalha', ev: [{k: 'mktSorteio', fase: 'entrou', id: 74}]});
  const purchase = () => JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  assert.equal(purchase().draw, 'pending');
  game.receive({t: 'batalha', ev: [{k: 'mktSorteio', fase: 'fim', id: 74, ok: true}]});
  assert.equal(purchase().draw, 'won');
  assert.equal(purchase().phase, 'buying');
  assert.equal(purchase().confirmedAt, undefined);
  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: 74, descricao: 'Pikachu'}]});
  assert.equal(purchase().phase, 'owned');
  assert.equal(purchase().purchaseEvidence, 'event');
  tick(1_500);
  assert.equal(latest('market.criar'), undefined);
  game.receive({t: 'estado', estado: {pkMud: [pokemon], gold: 4_000_000}});
  game.receive({t: 'market', aba: 'meus', linhas: [], total: 0});
  tick(24_000);
  assert.equal(latest('market.criar'), undefined);
  tick(30 * 60_000);
  assert.equal(latest('market.criar').pokemonId, 431);
  assert.equal(latest('market.criar').preco, 2_000_000);
  assert.equal(latest('market.criar').dias, 1);
  game.receive({t: 'market', aba: 'meus', linhas: [{...secondOffer, id: 88, preco: 2_000_000}]});
  game.receive({t: 'batalha', ev: [{k: 'marketVendido', id: 88, descricao: 'Pikachu', valor: 1_700_000}]});
  const order = JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  assert.equal(order.phase, 'sold');
  assert.equal(order.listingId, 88);
  assert.equal(reports.find(entry => entry.kind === 'market_history').rows[0].pokemon_id, 431);
});

test('confirma a devolução do Pokémon apenas quando ele sai da vitrine e volta para a conta', async () => {
  const start = 1_800_000_000_000;
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const order = {id: 72, listingId: 88, pokemonId: pokemon.id, name: pokemon.nome, phase: 'listed',
    currency: 'gold', cost: 1_000_000, ask: 2_000_000, dailyFee: 100_000, timestamp: start - 86_400_000, expires: start + 1000};
  const {game, sent, tick, local} = await openSession({}, {}, false, {
    enabled: true, marketPokemon: false, marketItems: [], orders: [order],
  });
  const stored = () => JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  const listing = {id: 88, tipo: 'pokemon', ficha: pokemon, preco: order.ask, moeda: order.currency, expiraEm: order.expires};
  game.receive({t: 'market', aba: 'meus', linhas: [listing]});
  tick(1100);
  game.receive({t: 'batalha', ev: [{k: 'marketExpirou', id: 88}]});
  game.receive({t: 'market', aba: 'meus', linhas: [], total: 0});
  assert.equal(stored().phase, 'listed');
  game.receive({t: 'estado', estado: {pkMud: [pokemon], automation: {pokemonTravado: [pokemon.id]}}});
  assert.equal(stored().phase, 'expired');
  assert.equal(stored().returnedLocation, 'Coleção');
  tick(30 * 60_000);
  assert.equal(sent.some(packet => packet.t === 'market.criar'), false);
});

test('reconhece a devolução sem evento após o fim do anúncio e exige uma lista completa', async () => {
  const start = 1_800_000_000_000;
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const order = {id: 72, listingId: 88, pokemonId: pokemon.id, name: pokemon.nome, phase: 'listed', currency: 'gold',
    ask: 2_000_000, timestamp: start - 86_400_000, sentAt: start - 86_400_000 + 1000};
  const {game, tick, local} = await openSession({}, {pokemons: [pokemon]}, false, {enabled: false, orders: [order]});
  const stored = () => JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  game.receive({t: 'market', aba: 'meus', linhas: [], total: 0});
  assert.equal(stored().phase, 'listed');
  tick(1100);
  game.receive({t: 'market', aba: 'meus', linhas: [], total: 1});
  assert.equal(stored().phase, 'listed');
  game.receive({t: 'market', aba: 'meus', linhas: [], total: 0});
  assert.equal(stored().phase, 'expired');
});

test('abaixa o preço do Pokémon até o piso que cobre a compra, a comissão e todas as diárias pagas', async () => {
  const start = 1_800_000_000_000;
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const order = {id: 72, listingId: 88, pokemonId: pokemon.id, name: pokemon.nome, phase: 'listed',
    currency: 'gold', cost: 1_000_000, dailyFee: 100_000, paidDaily: 200_000, ask: 2_000_000,
    timestamp: start - 3_600_000, expires: start + 86_400_000};
  const {game, sent, local} = await openSession({}, {}, false, {
    enabled: true, marketPokemon: false, marketItems: [], pokemonMargin: 23, orders: [order],
  });
  const own = {id: 88, tipo: 'pokemon', ficha: pokemon, preco: order.ask, moeda: order.currency, expiraEm: order.expires};
  const other = {...own, id: 89, vendedor: 'Outro', preco: 1_500_000};
  const reply = (aba, type, linhas) => game.receive({t: 'market', aba,
    seq: sent.findLast(packet => packet.t === type).seq, linhas});
  game.receive({t: 'market', aba: 'meus', linhas: [own]});
  reply('historicoGlobal', 'market.historicoGlobal', [1, 2, 3].map(id => ({
    ...other, id, bruto: other.preco, em: start - id * 1000,
  })));
  reply('vitrine', 'market.listar', [other]);
  const edit = sent.findLast(packet => packet.t === 'market.editar');
  assert.equal(edit.preco, 1_682_353);
  assert.ok(!Object.hasOwn(edit, 'dias'));
  game.receive({t: 'market', aba: 'meus', linhas: [{...own, preco: edit.preco}]});
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0].paidDaily, 200_000);
});

test('anuncia Pokémon da coleção pela duração mínima aceita pelo servidor e contabiliza as diárias', async () => {
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const {context, game, sent, tick, local, base} = await openSession({diasMin: 2, diasMax: 30}, {pokemons: [pokemon]}, false);
  const order = () => JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketPokemon: false, marketItems: [], collection: [pokemon.id]});
  tick(0);
  reply('historicoGlobal', [1, 2, 3].map(id => ({id, ficha: pokemon, tipo: 'pokemon', moeda: 'gold',
    bruto: 800_000, em: base - id * 1000})));
  reply('vitrine', []);
  assert.equal(order().phase, 'owned');
  assert.equal(order().dailyFee, 200_000);
  game.receive({t: 'market', aba: 'meus', linhas: []});
  tick(1500);
  assert.equal(sent.findLast(packet => packet.t === 'market.criar').dias, 2);
  game.receive({t: 'market', aba: 'meus', linhas: [{id: 88, tipo: 'pokemon', ficha: pokemon, moeda: 'gold', preco: 800_000}]});
  assert.equal(order().phase, 'listed');
  assert.equal(order().paidDaily, 200_000);
  assert.equal(order().nextReviewAt, base + 1500 + 3 * 60 * 60_000);
});

test('Rotom recebe estado atualizado no Ultra oculto e a confirmação aparece nas compras do Deck', async () => {
  const {game, sent, reports, messages, currency, tick, document, Campo} = await openSession();
  assert.equal(Number(currency.textContent.replace(/[^0-9]/g, '')), 5_000_000);
  assert.ok(messages.some(message => message.type === 'BALANCE_UPDATE' && message.gold === 5_000_000));
  tick(3_000);
  game.receive({t: 'estado', estado: {gold: 4_900_000, orbs: 11}});
  assert.equal(Number(currency.textContent.replace(/[^0-9]/g, '')), 4_900_000);
  game.send(JSON.stringify({t: 'market.comprar', id: 91, qtd: 1, preco: 1_000, moeda: 'gold'}));
  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: 91, descricao: 'Ultra Ball'}]});
  const purchase = reports.find(entry => entry.kind === 'market_history');
  assert.equal(purchase.rows[0].item, 'Ultra Ball');
  assert.equal(purchase.rows[0].price, 1000);
  game.receive({t: 'market', aba: 'historico', linhas: [{
    id: 92, tipo: 'pokemon', ficha: {id: 431, nome: 'Pikachu', level: 200, shiny: true, looktype: 730, lookShiny: 731},
    nota: '4,875', bruto: 150, moeda: 'orb', em: purchase.rows[0].timestamp,
  }]});
  const sale = reports.find(entry => entry.kind === 'market_history' && entry.history === 'sales').rows[0];
  assert.equal(sale.score, 4.875);
  assert.equal(sale.look, 731);
  const request = sent.findLast(message => message.t === 'market.historicoCompras');
  game.receive({t: 'market', aba: 'historicoCompras', seq: request.seq, pagina: 0, linhas: []});
  assert.ok(sent.filter(message => message.t === 'market.historicoCompras').length >= 2);
  game.receive({t: 'campo.init', mobs: [{s: 1, n: 'Pikachu', nv: 200, sh: 1, lt: 731}]});
  for (let i = 0; i < 12; i++) await Promise.resolve();
  assert.equal(reports.find(entry => entry.event === 'shiny_seen').visual, 'data:image/png;base64,c3ByaXRl');

  const scene = new Campo();
  scene.quadro(0);
  assert.equal(scene.frames, 0);
  document.hidden = false;
  for (let frame = 0; frame < 60; frame++) scene.quadro(frame * (1000 / 60));
  assert.equal(scene.frames, 0);
});

test('item em Gemas usa o saldo atual, considera lotes vendidos e preserva o prazo após retirada', async () => {
  const {context, game, tick, tickUntil, sent, base, local} = await openSession(
    {catalogo: [{id: 21, nome: 'Ultra Ball', categoria: 'ball'}]}, {gold: 0, orbs: 4}, false);
  const last = type => sent.findLast(packet => packet.t === type);
  const offer = {id: 80, qtd: 1, preco: 1, vendedor: 'Outro'};
  const itemPage = rows => game.receive({t: 'market', aba: 'item', itemId: 21, moeda: 'orb', linhas: rows});
  const history = () => game.receive({t: 'market', aba: 'historicoGlobal', seq: last('market.historicoGlobal').seq,
    linhas: [1, 2, 3, 4].map(id => ({id, itemId: 21, moeda: 'orb', tipo: 'item', qtd: 5,
      bruto: id === 4 ? 50_000 : 500, em: base - id * 1000}))});
  const quotes = () => game.receive({t: 'market', aba: 'itens', resumo: {21: {minOrb: 1}}});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', margin: 30, marketPokemon: false, marketItems: [21]});
  tick(0);
  quotes();
  itemPage([offer]);
  history();
  game.receive({t: 'estado', estado: {orbs: 0}});
  itemPage([offer]);
  assert.equal(last('market.comprar'), undefined);
  assert.ok(JSON.parse(local.get('idledeck.pokemon-trade.15.activity')).some(entry => entry.stage === 'funds'
    && entry.message.includes('saldo insuficiente') && entry.message.includes('0 Gemas disponíveis')));
  game.receive({t: 'estado', estado: {orbs: 4}});
  const previousQuotes = last('market.itens');
  tick(10 * 60_000);
  tickUntil(() => last('market.itens') !== previousQuotes && sent.at(-1) === last('market.itens'));
  quotes();
  itemPage([offer]);
  history();
  itemPage([offer]);
  assert.equal(last('market.comprar').preco, 1);
  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: 80, itemId: 21}]});
  game.receive({t: 'estado', estado: {items: {21: 1}, orbs: 3}});
  game.receive({t: 'market', aba: 'meus', linhas: []});
  tick(30 * 60_000 - 1);
  assert.equal(last('market.criar'), undefined);
  tick(1);
  assert.equal(last('market.criar').preco, 100);
  assert.equal(last('market.criar').dias, null);
  const listing = {id: 98, itemId: 21, preco: 100, moeda: 'orb', tipo: 'item', qtd: 1};
  game.receive({t: 'market', aba: 'meus', linhas: [listing]});
  tick(30 * 60_000 - 1);
  game.receive({t: 'market', aba: 'meus', linhas: [listing]});
  assert.equal(last('market.editar'), undefined);
  tick(1);
  const previousHistory = last('market.historicoGlobal');
  game.receive({t: 'market', aba: 'meus', linhas: [listing]});
  tickUntil(() => last('market.historicoGlobal') !== previousHistory);
  const previousItem = last('market.item');
  history();
  tickUntil(() => last('market.item') !== previousItem, 60_000);
  itemPage([{...offer, id: 81, preco: 82}]);
  assert.equal(last('market.editar')?.preco, 81);
  assert.equal(last('market.editar').id, 98);
  game.receive({t: 'market', aba: 'meus', linhas: [{...listing, preco: 81}]});
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0].ask, 81);
  game.receive({t: 'batalha', ev: [{k: 'marketCancelado', id: 98}]});
  game.receive({t: 'market', aba: 'meus', linhas: []});
  const count = () => sent.filter(packet => packet.t === 'market.criar').length;
  tick(30 * 60_000 - 1);
  assert.equal(count(), 1);
  tick(1);
  assert.equal(count(), 2);
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0].itemId, 21);
});

test('edição confirmada bloqueia apenas o anúncio editado por 30 minutos mesmo sem ID no evento', async () => {
  const {game, local, tick, base} = await openSession();
  game.send(JSON.stringify({t: 'market.editar', id: 71, preco: 100, moeda: 'orb'}));
  tick(500);
  game.receive({t: 'batalha', ev: [{k: 'marketEditado'}]});
  const locks = JSON.parse(local.get('idledeck.pokemon-trade.15')).locks;
  assert.equal(locks['edit:71'], base + 500 + 30 * 60_000);
  assert.equal(locks['edit:72'], undefined);
});

test('edita e retira anúncios da própria conta com a sessão oculta', async () => {
  const {context, game, sent, tick} = await openSession();
  const listing = {id: 71, tipo: 'item', itemId: 21, preco: 90, moeda: 'orb'};
  const mine = () => game.receive({t: 'market', aba: 'meus', linhas: [listing]});
  const send = command => context.idleDeckAssistantMarket(15, {id: 71, currency: 'orb', ...command});
  tick(400);
  send({action: 'edit', price: 110});
  mine();
  assert.deepEqual(sent.at(-1), {t: 'market.editar', id: 71, preco: 110, moeda: 'orb'});
  game.receive({t: 'batalha', ev: [{k: 'marketEditado', id: 71}]});
  send({action: 'edit', price: 115});
  mine();
  assert.equal(sent.filter(packet => packet.t === 'market.editar').length, 1);
  send({action: 'remove'});
  mine();
  assert.deepEqual(sent.at(-1), {t: 'market.cancelar', id: 71});
});

test('oferece compra anterior de item com ID recuperado pelo catálogo e mantém a origem no trade', async () => {
  const market = {catalogo: [{id: 21, nome: 'Ultra Ball', categoria: 'ball'}]};
  const {context, game, sent, reports, local, tick, base} = await openSession(market, {items: {21: 1}}, false);
  tick(400);
  game.receive({t: 'market', aba: 'historicoCompras', linhas: [
    {id: 88, tipo: 'item', descricao: 'Ultra Ball', qtd: 1, moeda: 'orb', bruto: 30, em: base - 1_900_000},
  ]});
  tick(400);
  const selection = reports.findLast(report => report.kind === 'assistant').snapshot.tradeReceipts[0];
  assert.equal(selection.itemId, 21);
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketPokemon: false, marketItems: [], receipts: [selection.key]});
  tick(0);
  const order = JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  assert.equal(order.sourceId, 88);
  assert.equal(order.cost, 30);
  assert.equal(order.historical, true);
  assert.equal(sent.at(-1).t, 'market.historicoGlobal');
  assert.equal(sent.at(-1).itemId, 21);
  assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
});

test('uma seleção explícita da coleção entra na fila de venda sem compra na vitrine', async () => {
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 3, looktype: 731};
  const {context, game, sent, reports, local, tick, base} = await openSession({}, {
    pokemons: [pokemon], automation: {pokemonTravado: [pokemon.id]},
  }, false);
  tick(400);
  const owned = reports.findLast(report => report.kind === 'assistant').snapshot.pokemon[0];
  assert.equal(owned.location, 'Coleção');
  assert.equal(owned.tradeEligible, true);
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketPokemon: false, marketItems: [], collection: [pokemon.id]});
  tick(0);
  const order = JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  assert.equal(order.pokemonId, pokemon.id);
  assert.equal(order.phase, 'selected');
  assert.equal(sent.at(-1).t, 'market.historicoGlobal');
  const sales = [1, 2, 3].map(id => ({id, ficha: pokemon, tipo: 'pokemon', moeda: 'gold',
    bruto: 800_000, em: base - id * 1000}));
  game.receive({t: 'market', aba: 'historicoGlobal', seq: sent.at(-1).seq, linhas: sales});
  assert.equal(sent.at(-1).t, 'market.listar');
  game.receive({t: 'market', aba: 'vitrine', seq: sent.at(-1).seq, linhas: []});
  tick(400);
  const evaluated = reports.findLast(report => report.kind === 'assistant').snapshot.trade.orders[0];
  assert.equal(evaluated.ask, 800_000);
  assert.equal(evaluated.evaluation.price, 800_000);
  assert.equal(evaluated.look, 731);
  assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
});

test('remove um Pokémon selecionado durante a avaliação e permite selecioná-lo novamente', async () => {
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const {context, game, sent, local, tick, base} = await openSession({}, {pokemons: [pokemon]}, false);
  const config = {action: 'tradeStart', marketPokemon: false, marketItems: [], collection: [pokemon.id]};
  const state = () => JSON.parse(local.get('idledeck.pokemon-trade.15'));
  const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
  context.idleDeckAssistantMarket(15, config);
  tick(0);
  assert.equal(sent.at(-1).t, 'market.historicoGlobal');
  context.idleDeckAssistantMarket(15, {action: 'tradeRemovePokemon', id: pokemon.id});
  assert.equal(state().orders[0].phase, 'closed');
  assert.deepEqual(state().collection, []);
  reply('historicoGlobal', [1, 2, 3].map(id => ({id, ficha: pokemon, tipo: 'pokemon', moeda: 'gold',
    bruto: 900_000, em: base - id * 1000})));
  if (sent.at(-1).t === 'market.listar') reply('vitrine', []);
  game.receive({t: 'market', aba: 'meus', linhas: []});
  tick(1500);
  assert.ok(!sent.some(packet => packet.t === 'market.criar'));
  context.idleDeckAssistantMarket(15, config);
  assert.equal(state().orders.length, 1);
  assert.equal(state().orders[0].phase, 'selected');
});

test('encerrar acompanhamento de Pokémon anunciado interrompe a revisão e preserva as diárias', async () => {
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const order = {id: 'collection:431', pokemonId: pokemon.id, name: pokemon.nome, phase: 'listed', listingId: 88,
    timestamp: 1_800_000_000_000, currency: 'gold', ask: 900_000, dailyFee: 100_000, historical: true};
  const {context, game, sent, local, tick} = await openSession({}, {}, false, {
    enabled: true, marketPokemon: false, marketItems: [], orders: [order], collection: [pokemon.id],
  });
  context.idleDeckAssistantMarket(15, {action: 'tradeRemovePokemon', id: pokemon.id});
  game.receive({t: 'market', aba: 'meus', linhas: [{id: 88, tipo: 'pokemon', ficha: pokemon, preco: 900_000, moeda: 'gold'}]});
  tick(3 * 60 * 60_000);
  const [removed] = JSON.parse(local.get('idledeck.pokemon-trade.15')).orders;
  assert.equal(removed.phase, 'closed');
  assert.equal(removed.paidDaily, 100_000);
  assert.ok(!sent.some(packet => ['market.historicoGlobal', 'market.cancelar', 'market.editar'].includes(packet.t)));
});

test('reserva a diária junto com o preço para respeitar o teto de exposição', async () => {
  const {context, game, sent, tick, base} = await openSession();
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha: pokemon, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: 1_200_000};
  const reply = (aba, linhas) => game.receive({t: 'market', aba,
    seq: sent.findLast(packet => ['market.listar', 'market.historicoGlobal'].includes(packet.t)).seq, linhas});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart'});
  tick(0);
  reply('vitrine', [offer]);
  reply('historicoGlobal', [1, 2, 3].map(id => ({...offer, id, bruto: 2_500_000, em: base - id * 1000})));
  reply('vitrine', [offer]);
  assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
});

test('analisa uma página de itens de uma vez e consulta um candidato por vez no Mercado', async () => {
  const catalogo = Array.from({length: 24}, (_, index) => ({
    id: index + 21, nome: 'Item ' + (index + 21), categoria: 'ball',
  }));
  const {context, game, sent, reports, tick} = await openSession({catalogo}, {gold: 0, orbs: 250}, false);
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketPokemon: false, marketItems: catalogo.map(item => item.id)});
  tick(0);
  const request = sent.findLast(packet => packet.t === 'market.itens');
  game.receive({t: 'market', aba: 'itens', seq: request.seq,
    resumo: Object.fromEntries(catalogo.map(item => [item.id, {minOrb: 10}]))});
  tick(350);
  const scan = reports.findLast(report => report.kind === 'assistant').snapshot.trade.scan;
  assert.equal(scan.checked, 24);
  assert.equal(scan.candidates, 24);
  assert.equal(sent.filter(packet => packet.t === 'market.item').length, 1);
});

test('usa a carência informada pelo servidor para um item sem horário próprio', async () => {
  const catalogo = [{id: 21, nome: 'Ultra Ball', categoria: 'ball'}];
  const {context, game, sent, tick, base} = await openSession({catalogo, cooldownCompraMs: 30_000},
    {gold: 0, orbs: 250}, false);
  const offer = {id: 80, qtd: 1, preco: 10, vendedor: 'Outro', criadoEm: base};
  const buy = () => sent.find(packet => packet.t === 'market.comprar');
  const replyItem = () => game.receive({t: 'market', aba: 'item', itemId: 21, moeda: 'orb',
    seq: sent.at(-1).seq, linhas: [offer]});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketPokemon: false, marketItems: [21]});
  tick(0);
  game.receive({t: 'market', aba: 'itens', seq: sent.at(-1).seq, resumo: {21: {minOrb: 10}}});
  replyItem();
  game.receive({t: 'market', aba: 'historicoGlobal', seq: sent.at(-1).seq,
    linhas: [1, 2, 3].map(id => ({id, itemId: 21, moeda: 'orb', tipo: 'item',
      qtd: 1, bruto: 100, em: base - id * 1000}))});
  replyItem();
  tick(29_999);
  assert.equal(buy(), undefined);
  tick(1);
  assert.equal(sent.at(-1).t, 'market.item');
  replyItem();
  assert.equal(buy()?.id, offer.id);
});

test('usa a média por unidade do Mercado para avaliar um item com histórico vazio e aguarda a liberação explícita', async () => {
  const catalogo = [{id: 21, nome: 'Ultra Ball', categoria: 'ball'}];
  const {context, game, sent, local, tick, base} = await openSession({catalogo}, {gold: 0, orbs: 250}, false);
  const unlock = base + 360_000;
  const offer = {id: 80, qtd: 1, preco: 10, vendedor: 'Outro', criadoEm: base, compravelEmMs: unlock};
  const reply = (aba, packet) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, ...packet});
  const buy = () => sent.find(packet => packet.t === 'market.comprar');
  const itemPage = {itemId: 21, moeda: 'orb', linhas: [offer]};
  const activity = () => JSON.parse(local.get('idledeck.pokemon-trade.15.activity'));
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketPokemon: false, marketItems: [21]});
  tick(0);
  reply('itens', {resumo: {21: {minOrb: 10}}, medias: {21: {orb: {media: 82.5, unidades: 12}}}});
  reply('item', itemPage);
  reply('historicoGlobal', {linhas: []});
  reply('item', itemPage);
  assert.ok(activity().some(entry => entry.stage === 'quote' && entry.message.includes('82,5 Gemas')));
  assert.ok(activity().some(entry => entry.stage === 'offer' && entry.message.includes('lance liberado às')));
  const state = () => JSON.parse(local.get('idledeck.pokemon-trade.15'));
  assert.equal(state().watch[0].unlockAt, unlock);
  tick(359_999);
  assert.equal(buy(), undefined);
  tick(1);
  assert.equal(sent.at(-1).t, 'market.historicoGlobal');
  reply('historicoGlobal', {linhas: []});
  reply('item', itemPage);
  assert.equal(buy()?.id, offer.id);
  assert.equal(state().orders[0].ask, 82);
  assert.ok(activity().some(entry => entry.stage === 'draw' && entry.at === unlock && entry.message.includes('lance enviado')));
});

test('usa vendas de Pokémon avaliadas pelo modelo mesmo quando a potência ou o refino diferem', async () => {
  const {context, game, sent, tick, base, local} = await openSession({}, {}, false);
  const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5, refinoTotal: 0};
  const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: 900_000};
  const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: []});
  tick(0);
  reply('vitrine', [offer]);
  reply('historicoGlobal', [1, 2].map(id => ({id, tipo: 'pokemon', bruto: 2_200_000, em: base - id * 1000,
    ficha: {...ficha, id: 500 + id, potencia: 4, refinoTotal: 3}})));
  assert.equal(sent.at(-1).ordem, 'menor_preco');
  reply('vitrine', [offer]);
  assert.equal(sent.at(-1).t, 'market.comprar');
  const [order] = JSON.parse(local.get('idledeck.pokemon-trade.15')).orders;
  assert.ok(order.ask < 2_200_000 && order.ask > 1_500_000);
});

test('prioriza a média de sete dias da mesma espécie mesmo com um anúncio ativo barato', async () => {
  const {context, game, sent, tick, base, local} = await openSession({}, {}, false);
  const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: 900_000};
  const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
  const sale = (id, bruto, age, fichaVenda = ficha) => ({
    id, ficha: fichaVenda, tipo: 'pokemon', bruto, em: base - age * 86_400_000,
  });
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: []});
  tick(0);
  reply('vitrine', [offer]);
  reply('historicoGlobal', [
    sale(1, 1_900_000, 1), sale(2, 2_100_000, 4), sale(3, 8_000_000, 10),
    sale(4, 20_000_000, 3, {...ficha, speciesId: 133, nome: 'Eevee'}),
  ]);
  reply('vitrine', [offer, {...offer, id: 73, preco: 910_000, ficha: {...ficha, id: 432}}]);
  assert.equal(sent.at(-1).t, 'market.comprar');
  const state = JSON.parse(local.get('idledeck.pokemon-trade.15'));
  assert.equal(state.watch[0].estimate.history.average, 2_000_000);
  assert.ok(state.orders[0].ask >= 1_900_000 && state.orders[0].ask <= 2_000_000);
  assert.ok(JSON.parse(local.get('idledeck.pokemon-trade.15.activity')).some(entry =>
    entry.stage === 'quote' && entry.message.includes('mesma espécie em 7 dias')));
});

test('descarta Pokémon abaixo da nota ou do nível médio apesar do preço favorável', async () => {
  for (const [value, expected] of [
    [{nota: 4.8, level: 210}, /Nota 4,8 abaixo da média 5/],
    [{nota: 5.2, level: 190}, /Nível 190 abaixo da média 200/],
  ]) {
    const {context, game, sent, tick, base, local} = await openSession({}, {}, false);
    const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', potencia: 3, ...value};
    const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: 400_000};
    const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
    context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: []});
    tick(0);
    reply('vitrine', [offer]);
    reply('historicoGlobal', [1, 2].map(id => ({id, tipo: 'pokemon', bruto: 2_000_000, em: base - id * 1000,
      ficha: {...ficha, id: 500 + id, level: 200, nota: 5}})));
    reply('vitrine', [offer]);
    assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
    const decision = JSON.parse(local.get('idledeck.pokemon-trade.15')).watch[0];
    assert.equal(decision.decision, 'Não comprar');
    assert.match(decision.outcome, expected);
  }
});

test('aceita atributos abaixo da média com volume recente e margem na faixa conservadora', async () => {
  for (const cost of [400_000, 1_150_000]) {
    const {context, game, sent, tick, base, local} = await openSession({}, {}, false);
    const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', potencia: 3, nota: 4.8, level: 190};
    const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: cost};
    const reply = (aba, linhas, temMais = false) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas, temMais});
    const sales = [1, 2, 3, 4, 5, 6].map(id => ({id, tipo: 'pokemon', bruto: 2_000_000,
      em: base - id * 86_400_000, ficha: {...ficha, id: 500 + id, nota: 5, level: 200}}));
    context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: []});
    tick(0);
    reply('vitrine', [offer]);
    reply('historicoGlobal', sales.slice(0, 3), true);
    assert.equal(sent.at(-1).pagina, 1);
    reply('historicoGlobal', sales.slice(3));
    reply('vitrine', [offer]);
    const state = JSON.parse(local.get('idledeck.pokemon-trade.15'));
    if (cost === 400_000) {
      assert.equal(sent.at(-1).t, 'market.comprar');
      assert.match(state.orders[0].evaluation.reason, /cenário conservador com 6 vendas/);
      assert.ok(state.orders[0].ask < state.watch[0].estimate.history.average);
    } else {
      assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
      assert.match(state.watch[0].outcome, /abaixo da média/);
    }
  }
});

test('usa até 90 dias do mesmo item e calcula a média pelo número de unidades vendidas', async () => {
  const catalogo = [{id: 21, nome: 'Ultra Ball', categoria: 'ball'}, {id: 22, nome: 'Great Ball', categoria: 'ball'}];
  const {context, game, sent, local, tick, base} = await openSession({catalogo}, {gold: 0, orbs: 250}, false);
  const offer = {id: 80, qtd: 1, preco: 5, vendedor: 'Outro'};
  const reply = (aba, packet) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, ...packet});
  const sale = (id, itemId, qtd, bruto, days) => ({id, itemId, qtd, bruto, tipo: 'item', moeda: 'orb', em: base - days * 86_400_000});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketPokemon: false, marketItems: [21]});
  tick(0);
  reply('itens', {resumo: {21: {minOrb: 5}}});
  reply('item', {itemId: 21, moeda: 'orb', linhas: [offer]});
  reply('historicoGlobal', {linhas: [
    sale(1, 21, 1, 100, 1), sale(2, 21, 2, 400, 20), sale(3, 21, 1, 300, 30),
    sale(4, 22, 1, 700, 2), sale(5, 21, 1, 1000, 91),
  ]});
  reply('item', {itemId: 21, moeda: 'orb', linhas: [offer]});
  assert.equal(sent.at(-1).t, 'market.comprar');
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0].ask, 200);
  assert.ok(JSON.parse(local.get('idledeck.pokemon-trade.15.activity')).some(entry =>
    entry.stage === 'quote' && entry.message.includes('mesmo item em 90 dias')));
});

test('alterna entre Pokémon recém-anunciados e páginas anteriores', async () => {
  const {context, game, sent, tick, tickUntil} = await openSession({}, {}, false);
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketPokemon: true, marketItems: []});
  tick(0);
  for (let index = 0; index < 4; index++) {
    const request = sent.findLast(packet => packet.t === 'market.listar');
    game.receive({t: 'market', aba: 'vitrine', seq: request.seq, linhas: []});
    tickUntil(() => sent.findLast(packet => packet.t === 'market.listar') !== request);
  }
  const pages = sent.filter(packet => packet.t === 'market.listar').map(packet => packet.pagina);
  assert.deepEqual(pages, [0, 0, 1, 0, 2]);
});

test('limita consultas de análise a dez por minuto mesmo com vários candidatos', async () => {
  const catalogo = Array.from({length: 24}, (_, index) => ({id: index + 21, nome: 'Item ' + index, categoria: 'ball'}));
  const {context, game, sent, tick} = await openSession({catalogo}, {gold: 0, orbs: 250}, false);
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketPokemon: false, marketItems: catalogo.map(item => item.id)});
  tick(0);
  let consumed = 0;
  for (let second = 0; second < 60; second += 5) {
    while (consumed < sent.length) {
      const {t, seq, itemId, moeda} = sent[consumed++];
      if (t === 'market.itens') game.receive({t: 'market', aba: 'itens', seq,
        resumo: Object.fromEntries(catalogo.map(item => [item.id, {minOrb: 10}]))});
      if (t === 'market.item') game.receive({t: 'market', aba: 'item', seq, itemId, moeda,
        linhas: [{id: itemId + 100, vendedor: 'Outro', preco: 10}]});
      if (t === 'market.historicoGlobal') game.receive({t: 'market', aba: 'historicoGlobal', seq, linhas: []});
    }
    if (second < 55) tick(5000);
  }
  const reads = () => sent.filter(packet => ['market.itens', 'market.item', 'market.historicoGlobal'].includes(packet.t)).length;
  assert.equal(reads(), 10);
  tick(4999);
  assert.equal(reads(), 10);
  tick(1);
  assert.equal(reads(), 11);
});

test('preserva uma compra pendente e processa a derrota tardia no sorteio sem lançar gasto', async () => {
  const {context, game, sent, reports, local, tick, base} = await openSession();
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha: pokemon, vendedor: 'Vendedor', tipo: 'pokemon', moeda: 'gold', preco: 1_000_000};
  const reply = (type, aba, linhas) => game.receive({t: 'market', aba, seq: sent.findLast(packet => packet.t === type).seq, linhas});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart'});
  tick(0);
  reply('market.listar', 'vitrine', [offer]);
  reply('market.historicoGlobal', 'historicoGlobal', [1, 2, 3].map(id => ({...offer, id, em: base - id * 1000, bruto: 2_000_000})));
  reply('market.listar', 'vitrine', [offer]);
  tick(112_000);
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0].phase, 'unverified');
  game.receive({t: 'batalha', ev: [{k: 'mktSorteio', fase: 'fim', id: 72, perdeu: true, ok: false}]});
  tick(400);
  const order = JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  assert.equal(order.draw, 'lost');
  assert.equal(order.phase, 'failed');
  assert.equal(reports.findLast(entry => entry.kind === 'assistant').snapshot.trade.totals.spent.gold, '0');
  assert.ok(!sent.some(packet => packet.t === 'market.criar'));
});

test('compara o lucro nas duas moedas, compra em Coins e anuncia a revenda em Gemas', async () => {
  const {context, game, local, sent, tick, base} = await openSession({}, {}, false);
  const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: 1_000_000};
  const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
  const sales = (moeda, bruto) => [1, 2, 3].map(id => ({...offer, id, moeda, bruto, em: base - id * 1000}));
  const order = () => JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: [], exchange: 10_000});
  tick(0);
  reply('vitrine', [offer]);
  reply('historicoGlobal', sales('gold', 2_000_000));
  reply('vitrine', [offer]);
  assert.equal(sent.at(-1).moeda, 'orb');
  assert.equal(sent.some(packet => packet.t === 'market.comprar'), false);
  reply('historicoGlobal', sales('orb', 250));
  reply('vitrine', []);
  assert.equal(sent.at(-1).t, 'market.comprar');
  assert.equal(sent.at(-1).moeda, 'gold');
  assert.equal(order().costCurrency, 'gold');
  assert.equal(order().currency, 'orb');
  assert.equal(order().evaluation.at, base);

  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: offer.id, pokemonId: ficha.id}]});
  game.receive({t: 'estado', estado: {pokemons: [ficha], gold: 4_000_000}});
  game.receive({t: 'market', aba: 'meus', linhas: []});
  tick(30 * 60_000);
  const listing = sent.findLast(packet => packet.t === 'market.criar');
  assert.ok(listing, JSON.stringify({order: order(), last: sent.slice(-5)}));
  assert.equal(listing.moeda, 'orb');
  assert.equal(listing.preco, 250);
  game.receive({t: 'market', aba: 'meus', linhas: [{...offer, id: 90, moeda: 'orb', preco: 250}]});
  game.receive({t: 'batalha', ev: [{k: 'marketVendido', id: 90, pokemonId: ficha.id, valor: 217, moeda: 'orb'}]});
  assert.equal(order().phase, 'sold');
  assert.equal(order().phaseChangedAt, base + 30 * 60_000);
});

test('evita consultas duplicadas por um minuto e reavalia uma oferta alterada assim que reaparece', async () => {
  const {context, game, local, sent, tick, base} = await openSession({}, {}, false);
  const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: 1_000_000};
  const nextOffer = {...offer, id: 73, ficha: {...ficha, id: 432, speciesId: 133, nome: 'Eevee'}};
  const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
  const start = () => {
    context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: []});
    tick(0);
  };
  const pause = () => context.idleDeckAssistantMarket(15, {action: 'tradeStop'});
  start();
  reply('vitrine', [offer]);
  reply('historicoGlobal', []);
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15.evaluated'))[0][1].at, base);
  tick(8000);
  assert.equal(sent.at(-1).t, 'market.listar');
  reply('vitrine', [offer, nextOffer]);
  assert.equal(sent.at(-1).busca, 'Eevee');
  reply('historicoGlobal', []);
  pause();
  tick(44_000);
  start();
  reply('vitrine', [offer]);
  assert.equal(sent.at(-1).t, 'market.listar');
  pause();
  tick(8000);
  start();
  reply('vitrine', [offer]);
  assert.equal(sent.at(-1).busca, 'Pikachu');
  reply('historicoGlobal', []);
  pause();
  tick(8000);
  start();
  reply('vitrine', [{...offer, preco: 950_000}]);
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15.evaluated')).at(-1)[1].signature, '72:950000::');
});

test('reavalia o mesmo Pokémon após duas horas e acompanha a confirmação da compra', async () => {
  const {context, game, sent, tick, tickUntil, local, reports, base} = await openSession({}, {}, false);
  const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: 1_000_000};
  const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
  const state = () => JSON.parse(local.get('idledeck.pokemon-trade.15'));
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: [], coinCap: 850_000, pokemonNames: ['Pikachu']});
  tick(0);
  assert.equal(sent.at(-1).busca, 'Pikachu');
  reply('vitrine', [offer]);
  reply('historicoGlobal', [1, 2, 3].map(id => ({...offer, id, bruto: 2_000_000, em: base - id * 1000})));
  reply('vitrine', [offer]);
  assert.equal(state().watch[0].preco, 1_000_000);
  assert.equal(state().watch[0].ceiling, 1_300_813);
  assert.equal(state().watch[0].decision, 'Aguardar baixar o preço');
  assert.equal(state().watch[0].nextCheckAt, base + 2 * 60 * 60_000);
  assert.equal(state().watch[0].level, 200);
  assert.equal(state().watch[0].score, 5);
  assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
  const verified = sent.at(-1).seq;
  tick(2 * 60 * 60_000 - 1);
  assert.ok(!sent.some(packet => packet.seq > verified && packet.especieId === ficha.speciesId));
  tickUntil(() => sent.at(-1).seq > verified && sent.at(-1).especieId === ficha.speciesId, 60_000);
  assert.equal(sent.at(-1).especieId, ficha.speciesId);
  const reduced = {...offer, preco: 800_000};
  const priceCheck = sent.at(-1);
  reply('vitrine', [reduced]);
  if (sent.at(-1).t === 'market.historicoGlobal') {
    reply('historicoGlobal', [1, 2, 3].map(id => ({...offer, id, bruto: 2_000_000, em: base - id * 1000})));
  }
  tickUntil(() => sent.at(-1) !== priceCheck && sent.at(-1).t === 'market.listar');
  assert.equal(sent.at(-1).t, 'market.listar');
  assert.equal(state().watch[0].previousPrice, 1_000_000);
  assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
  reply('vitrine', [reduced]);
  assert.equal(sent.at(-1).t, 'market.comprar');
  assert.equal(sent.at(-1).preco, 800_000);
  assert.equal(state().watch[0].preco, 800_000);
  assert.equal(state().watch[0].previousPrice, 1_000_000);
  assert.deepEqual(state().watch[0].estimate, {
    dailyCoins: 100_000,
    history: {average: 2_000_000, currency: 'gold', days: 7, sales: 3, confidence: 'Moderada'},
    profit: 800_000, profitCurrency: 'gold', resalePrice: 2_000_000, resaleCurrency: 'gold',
  });
  const displayed = () => reports.findLast(report => report.kind === 'assistant')?.snapshot.trade.watch[0];
  tickUntil(() => displayed()?.outcome === 'Lance enviado · aguardando resposta');
  assert.equal(displayed().decision, 'Comprar');
  game.receive({t: 'batalha', ev: [{k: 'mktSorteio', fase: 'entrou', id: 72}]});
  tickUntil(() => displayed()?.outcome === 'Participando do sorteio');
  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: 72, descricao: 'Pikachu'}]});
  tickUntil(() => displayed()?.outcome === 'Compra confirmada');
});

test('busca vendas na página seguinte e reconfirma uma oferta ausente da primeira página de concorrentes', async () => {
  const {context, game, sent, tick, base} = await openSession({}, {}, false);
  const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: 900_000};
  const reply = (aba, linhas, more = false) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas, temMais: more});
  const sale = id => ({...offer, id, bruto: 2_000_000, em: base - id * 1000});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: []});
  tick(0);
  reply('vitrine', [offer]);
  reply('historicoGlobal', [sale(1)], true);
  assert.equal(sent.at(-1).pagina, 1);
  reply('historicoGlobal', [sale(2), sale(3)]);
  assert.equal(sent.at(-1).ordem, 'menor_preco');
  reply('vitrine', [{...offer, id: 73, preco: 1_800_000, ficha: {...ficha, id: 432}}]);
  assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
  assert.equal(sent.at(-1).ordem, 'recentes');
  reply('vitrine', [offer]);
  assert.equal(sent.at(-1).t, 'market.comprar');
  assert.equal(sent.at(-1).id, offer.id);
});

test('radar consulta as duas moedas em oito segundos e compartilha o limite com a análise', async () => {
  const {context, game, sent, feed, tick} = await openSession({}, {orbs: 500}, false, undefined, true);
  const reply = (request, aba, linhas, more = false) => game.receive({
    t: 'market', aba, seq: request.seq, pagina: request.pagina, linhas, temMais: more,
  });
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: [], exchange: 10_000});
  tick(0);
  reply(sent.at(-1), 'vitrine', []);
  tick(7999);
  assert.equal(feed.length, 0);
  tick(1);
  assert.equal(feed.at(-1).moeda, '');
  const offers = [25, 133, 7].map((speciesId, index) => ({id: index + 70, tipo: 'pokemon', vendedor: 'Outro',
    moeda: index ? 'orb' : 'gold', preco: index ? 20 : 800_000,
    ficha: {id: index + 400, speciesId, nome: ['Pikachu', 'Eevee', 'Squirtle'][index], level: 200, potencia: 3, nota: 5}}));
  reply(feed.at(-1), 'vitrine', offers);
  tick(0);
  const names = [];
  for (const offer of offers) {
    const history = sent.at(-1);
    assert.equal(history.t, 'market.historicoGlobal');
    assert.equal(history.moeda, offer.moeda);
    names.push(history.busca);
    reply(history, 'historicoGlobal', []);
    if (offer.moeda === 'gold') {
      reply(sent.at(-1), 'vitrine', [offer]);
      reply(sent.at(-1), 'historicoGlobal', []);
    }
    tick(150);
  }
  assert.deepEqual(names, offers.map(offer => offer.ficha.nome));
  game.receive({t: 'estado', estado: {gold: 0, orbs: 0}});
  tick(7550);
  assert.equal(feed.length, 2);
  reply(feed.at(-1), 'vitrine', offers);
  tick(8000);
  assert.equal(sent.filter(packet => packet.t === 'market.historicoGlobal').length, 4);
  assert.equal(feed.length, 3);
  reply(feed.at(-1), 'vitrine', []);
  tick(8000);
  assert.equal(feed.length, 4);
  reply(feed.at(-1), 'vitrine', []);
  tick(27_999);
  assert.equal(feed.length, 4);
  tick(1);
  assert.equal(feed.length, 5);
});

test('radar atualiza o preço sem antecipar a revisão do Pokémon', async () => {
  const {context, game, sent, feed, local, tick, tickUntil, base} = await openSession({}, {}, false, undefined, true);
  const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'gold', preco: 1_000_000};
  const reply = (request, aba, linhas) => game.receive({t: 'market', aba, seq: request.seq, linhas});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: [], coinCap: 850_000});
  tick(0);
  reply(sent.at(-1), 'vitrine', [offer]);
  reply(sent.at(-1), 'historicoGlobal', [1, 2, 3].map(id => ({...offer, id, bruto: 2_000_000, em: base - id * 1000})));
  reply(sent.at(-1), 'vitrine', [offer]);
  const previous = sent.at(-1);
  tickUntil(() => sent.at(-1) !== previous && sent.at(-1).t === 'market.listar');
  reply(sent.at(-1), 'vitrine', []);
  tickUntil(() => feed.length > 0);
  const edited = {...offer, preco: 800_000, editadoEm: base + 10_000, compravelEmMs: base + 10_000};
  reply(feed.at(-1), 'vitrine', [edited]);
  tick(0);
  assert.equal(sent.at(-1).t, 'market.listar');
  assert.equal(sent.filter(packet => packet.t === 'market.historicoGlobal').length, 1);
  assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
  const [watch] = JSON.parse(local.get('idledeck.pokemon-trade.15')).watch;
  assert.equal(watch.decision, 'Aguardar baixar o preço');
  assert.equal(watch.nextCheckAt, base + 2 * 60 * 60_000);
  assert.equal(watch.preco, 800_000);
  assert.equal(watch.previousPrice, 1_000_000);
});

test('radar recupera páginas após uma lacuna sem depender de resposta com sequência', async () => {
  const {context, game, sent, feed, tick} = await openSession({}, {gold: 0}, false, undefined, true);
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: []});
  tick(0);
  const reply = (id, more) => game.receive({t: 'market', aba: 'vitrine', pagina: feed.at(-1).pagina,
    linhas: [{id}], temMais: more});
  tick(8000);
  reply(70, true);
  tick(8000);
  reply(98, true);
  tick(8000);
  assert.equal(feed.at(-1).pagina, 1);
  reply(70, true);
  tick(8000);
  assert.equal(feed.at(-1).pagina, 0);
  reply(98, true);
  game.receive({t: 'erro', msg: 'Devagar'});
  const count = sent.length + feed.length;
  tick(29_999);
  assert.equal(sent.length + feed.length, count);
  game.receive({t: 'erro', chave: 'market.flood'});
  tick(59_999);
  assert.equal(sent.length + feed.length, count);
  tick(1);
  assert.equal(sent.length + feed.length, count + 1);
});

test('uma compra em Gemas só consulta e escolhe revenda em Gemas', async () => {
  const {context, game, local, sent, tick, tickUntil, base} = await openSession({}, {gold: 500_000, orbs: 500}, false);
  const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'orb', preco: 50};
  const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: [], exchange: 10_000});
  tick(0);
  reply('vitrine', []);
  tickUntil(() => sent.at(-1).t === 'market.listar' && sent.at(-1).moeda === 'orb');
  reply('vitrine', [offer]);
  assert.equal(sent.at(-1).moeda, 'orb');
  reply('historicoGlobal', [1, 2, 3].map(id => ({...offer, id, bruto: 150, em: base - id * 1000})));
  reply('vitrine', [offer]);
  assert.equal(sent.at(-1).t, 'market.comprar');
  assert.equal(sent.at(-1).moeda, 'orb');
  const order = JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0];
  assert.equal(order.currency, 'orb');
  assert.equal(order.costCurrency, 'orb');
  assert.equal(sent.filter(packet => packet.t === 'market.historicoGlobal').length, 1);
});

test('bloqueia um lance em Gemas se faltar saldo em Coins para a diária do Pokémon', async () => {
  const {context, game, local, sent, tick, base} = await openSession({}, {gold: 0, orbs: 500}, false);
  const ficha = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha, vendedor: 'Outro', tipo: 'pokemon', moeda: 'orb', preco: 50};
  const reply = (aba, linhas) => game.receive({t: 'market', aba, seq: sent.at(-1).seq, linhas});
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', marketItems: [], exchange: 10_000});
  tick(0);
  reply('vitrine', [offer]);
  reply('historicoGlobal', [1, 2, 3].map(id => ({...offer, id, bruto: 150, em: base - id * 1000})));
  reply('vitrine', [offer]);
  assert.ok(!sent.some(packet => packet.t === 'market.comprar'));
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15')).orders.length, 0);
  assert.ok(JSON.parse(local.get('idledeck.pokemon-trade.15.activity')).some(entry => entry.stage === 'funds'
    && entry.message.includes('100.000 Coins necessários') && entry.message.includes('0 Coins disponíveis')));
});
