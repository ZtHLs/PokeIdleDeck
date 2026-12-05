import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const source = await readFile(new URL('../src-tauri/src/background.js', import.meta.url), 'utf8');

async function openSession() {
  const base = 1_800_000_000_000;
  let time = base;
  let nextTimer = 0;
  const timers = new Map();
  const reports = [];
  const messages = [];
  const local = new Map();
  const sent = [];
  const currency = {textContent: '0'};
  class Clock extends Date {
    static now() { return time; }
  }
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    url = 'wss://pokeidle.io/';
    send(data) { sent.push(JSON.parse(data)); }
    receive(data) { this.dispatchEvent(new MessageEvent('message', {data: JSON.stringify(data)})); }
  }
  class Campo {
    frames = 0;
    quadro() { this.frames++; }
  }
  const root = {classList: {contains: name => name === 'modo-ultra'}, setAttribute() {},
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
  runInNewContext('window = globalThis; ' + source.replaceAll("import(", "loadModule("), context);
  const game = runInNewContext('new WebSocket()', context);
  context.rotomInit = {source: 'ROTOM_POPUP', type: 'INIT_SNIPER', enabled: true, rules: []};
  runInNewContext('onRotomMessage({source: window, data: rotomInit})', context);
  const welcome = {
    t: 'welcome', estado: {id: 15, nick: 'Treinador', level: 80, gold: 5_000_000, orbs: 0,
      diamonds: 4, pokemons: [], items: {}, cheio: true},
    mercado: {catalogo: [], taxaGoldPct: 15, precoMinGold: 100_000, precoMinOrb: 1, taxaDiaria: 100_000},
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
  return {context, game, sent, reports, local, tick, base, currency, messages, document, Campo};
}

test('revenda em sessão oculta valida a margem, registra a compra e só anuncia após receber o Pokémon', async () => {
  const {context, game, sent, reports, local, tick, base} = await openSession();
  const pokemon = {id: 431, speciesId: 25, nome: 'Pikachu', level: 200, potencia: 3, nota: 5};
  const offer = {id: 72, ficha: pokemon, vendedor: 'Vendedor', tipo: 'pokemon', moeda: 'gold', preco: 1_000_000};
  const latest = type => sent.findLast(message => message.t === type);
  const offerPage = (order, lines, aba = 'vitrine') => game.receive({t: 'market', aba,
    seq: order.seq, pagina: 0, linhas: lines});
  tick(400);
  context.idleDeckAssistantMarket(15, {action: 'tradeStart', coinCap: 1_100_000, gemCap: 0, margin: 30});
  tick(0);
  offerPage(latest('market.listar'), [offer]);
  const sales = [1, 2, 3].map(id => ({...offer, id, em: base - id * 1000, bruto: 2_000_000}));
  offerPage(latest('market.historicoGlobal'), sales, 'historicoGlobal');
  offerPage(latest('market.listar'), [offer, {...offer, id: 73, preco: 1_500_000}]);
  assert.equal(latest('market.comprar'), undefined);

  tick(24_000);
  const secondOffer = {...offer, id: 74};
  offerPage(latest('market.listar'), [secondOffer]);
  offerPage(latest('market.historicoGlobal'), sales, 'historicoGlobal');
  offerPage(latest('market.listar'), [secondOffer]);
  assert.equal(latest('market.comprar').id, 74);
  assert.equal(latest('market.criar'), undefined);
  assert.equal(JSON.parse(local.get('idledeck.pokemon-trade.15')).orders[0].pokemonId, 431);

  game.receive({t: 'batalha', ev: [{k: 'marketComprado', id: 74, descricao: 'Pikachu'}]});
  tick(1_500);
  assert.equal(latest('market.criar'), undefined);
  game.receive({t: 'estado', estado: {pkMud: [pokemon], gold: 4_000_000}});
  game.receive({t: 'market', aba: 'meus', linhas: [], total: 0});
  tick(24_000);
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
  assert.equal(scene.frames, 30);
});
