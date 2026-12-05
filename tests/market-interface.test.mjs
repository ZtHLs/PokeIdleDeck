import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {test} from 'node:test';

const browserPackage = process.env.IDLEDECK_PLAYWRIGHT_MODULE;
const browserExecutable = process.env.IDLEDECK_BROWSER;
const require = createRequire(import.meta.url);

test('Mercado e Logs na interface com respostas do jogo simuladas',
  {skip: !browserPackage || !browserExecutable, timeout: 420_000}, async () => {
    const assets = {'/': 'index.html', '/deck.css': 'deck.css', '/deck.js': 'deck.js',
      '/market.js': 'market.js', '/pokemon-pricing.js': 'pokemon-pricing.js', '/market-assistant.js': 'market-assistant.js',
      '/pokebola.png': 'pokebola.png'};
    const {chromium} = require(browserPackage);
    const types = {html: 'text/html; charset=utf-8', css: 'text/css', js: 'application/javascript', png: 'image/png'};
    const files = new Map(await Promise.all(Object.entries(assets).map(async ([path, file]) => [path, {
      type: types[file.split('.').at(-1)], body: await readFile(new URL('../dist/' + file, import.meta.url)),
    }])));
    const server = createServer((request, response) => {
      const file = files.get(request.url);
      if (!file) return response.writeHead(404).end();
      response.writeHead(200, {'Content-Type': file.type}).end(file.body);
    });
    let browser;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const origin = 'http://127.0.0.1:' + server.address().port;
      browser = await chromium.launch({executablePath: browserExecutable, headless: true, timeout: 60_000});
      const page = await browser.newPage({viewport: {width: 1050, height: 740}});
      page.setDefaultTimeout(25_000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.stack));
      await page.addInitScript(() => {
        const handlers = new Map();
        const when = Date.now();
        const target = {key: 'item:40', id: 40, name: 'Fragmento', active: true, caps: {coins: 40},
          stock: 0, locked: 0, quotes: {gems: {lowest: 9, time: when}}};
        const second = {key: 'item:41', id: 41, name: 'Token', stock: 5, locked: 1, caps: {}};
        const blocked = {key: 'item:50', id: 50, name: 'Metal Stone', active: true, caps: {coins: 50},
          blocked: 'Pedras compradas ficam presas à conta'};
        const pokemon = {id: 12, name: 'Pikachu', speciesId: 25, score: 5, level: 200, power: 3,
          pvpPower: 30000, pvePower: 90000, location: 'Coleção'};
        const a = {trainer: 'Lucas', trainer_id: 100, initialized: true, enabled: true,
          trade: {enabled: false, coins: 0, gems: 0, margin: 30, orders: []},
          targets: [target, second, blocked],
          pokemon: [{...pokemon, key: 'owned:12', pokemon: true, caps: {}, blocked: 'Coleção protegida'}],
          listings: {count: 1, items: [{id: 51, pokemonId: 12, name: 'Pikachu', remaining: 1, price: 150, currency: 'orb'}]}};
        const b = {trainer: 'Outro', trainer_id: 200, initialized: true, enabled: false,
          targets: [{...target, active: false}]};
        const calls = [];
        const deck = {accounts: [{rotom: true}, {rotom: true}, {}, {}], active: [true, true, false, false],
          trainers: [{name: 'Lucas', level: 100, start_level: 100}, {name: 'Outro', level: 100, start_level: 100}, null, null],
          selected: null, rotom_open: [false, false, false, false], sessions: [{assistant: a}, {assistant: b}, {}, {}],
          connections: [{opened_at: when, connected_at: when, trainer: 'Lucas'},
            {opened_at: when, connected_at: when, trainer: 'Outro'}, {}, {}],
          purchases: [[], [], [], []], sales: [[], [], [], []], journal: [], system_log: [], system_log_generation: 0};
        const emit = (name, payload) => handlers.get(name)?.forEach(callback => callback({payload}));
        window.fixture = {calls, deck, a, b, target, emit};
        window.__TAURI__ = {
          event: {async listen(name, callback) {
            if (!handlers.has(name)) handlers.set(name, []);
            handlers.get(name).push(callback);
          }},
          core: {async invoke(name, args) {
            calls.push([name, args]);
            if (name === 'get_deck') return structuredClone(deck);
            if (name === 'activity_notifications') {
              if (args?.categories) localStorage.setItem('test-notifications', JSON.stringify(args.categories));
              return JSON.parse(localStorage.getItem('test-notifications') ??
                '["capture","shiny","purchases","sales","system"]');
            }
            if (name === 'request_market_quotes' && !args.cancel) {
              const items = [{id: 40, name: 'Fragmento', quantity: 5, gold: {lowest: 900, average: 850, volume: 9}}];
              setTimeout(() => emit('deck-market-quotes', [args.index, {requestId: args.requestId, items, updated: when}]));
            }
            if (name === 'request_pokemon_market' && !args.cancel) {
              let reply = {pokemon: [pokemon]};
              if (args.portraitIds) reply = {portraits: []};
              if (args.itemId) reply = {sales: [1, 2, 3].map(i =>
                ({currency: 'orb', quantity: 1, price: 10 + i, unitPrice: 10 + i, time: when - i * 1000}))};
              if (args.pokemonId) reply = {
                ownListing: {currency: 'orb', price: 150},
                profile: pokemon, rules: {goldMinimum: 1, orbMinimum: 1, dailyFee: 100000}, bounds: {},
                sales: [1, 2, 3, 4].map(i => ({...pokemon, currency: 'orb', price: 95 + i,
                  time: when - 1000 * i, sameSpecies: true})),
                listings: [{...pokemon, currency: 'orb', price: 100, listedAt: when - 1000, sameSpecies: true}],
              };
              setTimeout(() => emit('deck-pokemon-market', [args.index, {requestId: args.requestId, ...reply}]));
            }
            if (name === 'assistant_transition') {
              const entry = {account: args.index, trainer: deck.trainers[args.index].name,
                timestamp: Date.now(), kind: args.active ? 'assistant_started' : 'assistant_paused'};
              deck.system_log.unshift(entry);
              emit('deck-system', [args.index, deck.connections[args.index], entry, 0]);
            }
            return false;
          }},
        };
      });
      const open = async () => {
        await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 60_000});
        await page.locator('.market-tab').click();
        await page.locator('#market-assistant-mode').click();
      };
      await open();
      const account = page.locator('#market-account');
      const toggle = page.locator('#assistant-toggle');
      await page.getByText('Selecione uma conta conectada com treinador identificado.').waitFor()
        .catch(async error => { throw new Error(await page.locator('#assistant-status').textContent(), {cause: error}); });
      assert.ok(await toggle.isDisabled());
      await account.selectOption('1');
      await page.getByText('Rotom pausado.').waitFor();
      assert.ok(await toggle.isDisabled());
      await account.selectOption('0');
      await page.getByRole('button', {name: 'Configurar', exact: true}).click();
      await page.locator('#assistant-trade-form [name=coinCap]').fill('120000');
      assert.equal(await page.locator('#assistant-trade-form [name=margin]').inputValue(), '30');
      await page.getByRole('button', {name: 'Salvar e ativar'}).click();
      const trade = await page.evaluate(() => window.fixture.calls.find(([name]) => name === 'assistant_market'));
      assert.deepEqual(trade[1].command, {action: 'tradeStart', coinCap: 120000, gemCap: 0, margin: 30, exchange: null});
      await page.locator('[data-assistant-tab=pricing]').click();
      assert.equal(await page.locator('#assistant-target').inputValue(), 'item:40');
      await page.getByText('Metal Stone · Pedras compradas ficam presas à conta').waitFor();
      assert.equal(await page.locator('#assistant-target option').count(), 3);
      await page.locator('#assistant-target').selectOption('owned:12');
      assert.equal(await page.locator('#assistant-rule').isVisible(), false);
      await page.locator('#assistant-target').selectOption('item:41');
      await page.locator('#assistant-rule-open').click();
      await page.locator('#assistant-rule [name=mode]').selectOption('manual');
      await page.getByRole('button', {name: 'Salvar regra'}).click();
      await page.locator('#assistant-target').selectOption('item:40');
      assert.equal(await page.locator('#assistant-rule [name=mode]').inputValue(), 'protected');
      assert.ok(await toggle.isEnabled());
      await page.locator('#assistant-rule-open').click();
      await page.locator('#assistant-rule [name=mode]').selectOption('automatic');
      await page.locator('#assistant-rule [name=currency]').selectOption('gems');
      await page.locator('#assistant-rule [name=exchange]').fill('100');
      await page.getByRole('button', {name: 'Salvar regra'}).click();
      await page.getByRole('button', {name: 'Consultar preço', exact: true}).click();
      await page.getByText('Teto sugerido por unidade no Rotom', {exact: false}).waitFor();
      await page.locator('[data-assistant-tab=operations]').click();
      await page.locator('[data-assistant-operation=manual]').click();
      await page.getByRole('button', {name: 'Iniciar assistente'}).click();
      await page.getByRole('button', {name: 'Pausar assistente'}).waitFor();
      await account.selectOption('1');
      await page.evaluate(() => {
        const {emit, a, target} = window.fixture;
        emit('deck-assistant-session', [0, {...a, targets: a.targets.map(entry => entry.key === target.key ? {...entry, stock: 1} : entry)}]);
        const row = {id: 'r1', item_id: 40, item: 'Fragmento', quantity: 1, price: 120, currency: 'coins', timestamp: Date.now() + 1};
        emit('deck-assistant-history', [0, 'purchases', 'Lucas', [row, row]]);
      });
      await account.selectOption('0');
      await page.getByText('Compra não atribuída ao Rotom.', {exact: false}).waitFor();
      assert.match(await page.locator('#assistant-metrics').textContent(), /1 unidade em compras/);
      await page.locator('[data-assistant-tab=listings]').click();
      await page.getByRole('button', {name: 'Avaliar preço', exact: true}).click();
      await page.getByText('Acima da faixa estimada', {exact: false}).waitFor();
      await page.getByRole('button', {name: 'Preparar preço de referência'}).waitFor();
      await page.locator('.logs-tab').click();
      await page.locator('#system-tab').click();
      await page.getByText('Assistente ativado', {exact: false}).last().waitFor();
      await page.getByText('Conta 1 · Lucas', {exact: false}).filter({hasText: 'Assistente ativo'}).waitFor();
      await page.locator('#activity-notifications-open').click();
      assert.equal(await page.getByRole('dialog', {name: 'Notificações dos logs'}).isVisible(), true);
      for (const checkbox of await page.locator('#activity-notifications input').all()) {
        await checkbox.uncheck();
      }
      assert.equal(await page.locator('#activity-notifications-open').textContent(), 'Notificações desligadas');
      await page.getByRole('button', {name: 'Fechar', exact: true}).click();
      assert.equal(await page.getByRole('dialog', {name: 'Notificações dos logs'}).isVisible(), false);
      await open();
      await account.selectOption('0');
      await page.locator('[data-assistant-tab=operations]').click();
      await page.locator('[data-assistant-operation=manual]').click();
      await page.getByText('Compra não atribuída ao Rotom.', {exact: false}).waitFor();
      await page.getByRole('button', {name: 'Pausar assistente'}).click();
      await page.getByRole('button', {name: 'Iniciar assistente'}).waitFor();
      const transitions = await page.evaluate(() => window.fixture.calls.filter(([name]) => name === 'assistant_transition'));
      assert.deepEqual(transitions.at(-1)[1], {index: 0, trainerId: 100, active: false});
      await page.locator('#market-pokemon-mode').click();
      await page.getByRole('button', {name: /Pikachu/}).click();
      await page.getByText('Boa hora para vender', {exact: false}).waitFor();
      await page.getByText('Seu anúncio', {exact: false}).waitFor();
      await page.locator('#pokemon-market-open-comparables').click();
      const headers = () => page.locator('#pokemon-market-columns th').allTextContents();
      await page.locator('#pokemon-market-sales-source').selectOption('sold');
      assert.ok((await headers()).includes('Preço de venda'));
      assert.ok(!(await headers()).includes('Preço atual'));
      assert.ok(!(await headers()).includes('Data do anúncio'));
      await page.locator('#pokemon-market-sales-source').selectOption('active');
      assert.ok((await headers()).includes('Preço atual'));
      assert.ok(!(await headers()).includes('Preço de venda'));
      assert.ok(!(await headers()).includes('Data da venda'));
      assert.equal(await page.locator('#pokemon-market-sales-period').isVisible(), false);
      await page.setViewportSize({width: 590, height: 690});
      assert.ok(await page.locator('#pokemon-market-comparables').evaluate(dialog =>
        dialog.scrollWidth <= dialog.clientWidth + 1 && dialog.getBoundingClientRect().width > 550));
      await page.locator('#pokemon-market-close-comparables').click();
      await page.locator('#market-items-mode').click();
      await page.getByRole('button', {name: 'Fragmento', exact: true}).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      server.closeAllConnections();
      server.close();
    }
  });
