import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {test} from 'node:test';

const browserPackage = process.env.IDLEDECK_PLAYWRIGHT_MODULE;
const browserExecutable = process.env.IDLEDECK_BROWSER;
const require = createRequire(import.meta.url);

test('Mercado e Logs na interface com respostas do jogo simuladas',
  {skip: !browserPackage || !browserExecutable, timeout: 150_000}, async () => {
    const assets = {'/': 'index.html', '/deck.css': 'deck.css', '/deck.js': 'deck.js',
      '/market.js': 'market.js', '/pokemon-pricing.js': 'pokemon-pricing.js', '/market-assistant.js': 'market-assistant.js',
      '/pokebola.png': 'pokebola.png'};
    const {chromium} = require(browserPackage);
    let browser;
    try {
      browser = await chromium.launch({executablePath: browserExecutable, headless: true, timeout: 20_000});
      const page = await browser.newPage({viewport: {width: 1050, height: 740}});
      page.setDefaultTimeout(15_000);
      const types = {'html': 'text/html; charset=utf-8', 'css': 'text/css', 'js': 'application/javascript', 'png': 'image/png'};
      await page.route('http://deck.test/**', async route => {
        const file = assets[new URL(route.request().url()).pathname];
        if (!file) return route.fulfill({status: 404});
        return route.fulfill({contentType: types[file.split('.').at(-1)],
          body: await readFile(new URL('../dist/' + file, import.meta.url))});
      });
      const errors = [];
      page.on('pageerror', error => errors.push(error.stack));
      await page.addInitScript(() => {
        const handlers = new Map();
        const when = Date.now();
        const target = {key: 'item:40', id: 40, name: 'Fragmento', active: true, caps: {coins: 40},
          stock: 0, locked: 0, quotes: {gems: {lowest: 9, time: when}}};
        const blocked = {key: 'item:50', id: 50, name: 'Metal Stone', active: true, caps: {coins: 50},
          blocked: 'Pedras compradas ficam presas à conta'};
        const pokemon = {id: 12, name: 'Pikachu', speciesId: 25, score: 5, level: 200, power: 3,
          pvpPower: 30000, pvePower: 90000, location: 'Coleção'};
        const a = {trainer: 'Lucas', trainer_id: 100, initialized: true, enabled: true, targets: [target, blocked]};
        const b = {trainer: 'Outro', trainer_id: 200, initialized: true, enabled: false,
          targets: [{...target, active: false}]};
        const calls = [];
        const deck = {accounts: [{rotom: true}, {rotom: true}, {}, {}], active: [true, true, false, false],
          trainers: [{name: 'Lucas', level: 100, start_level: 100}, {name: 'Outro', level: 100, start_level: 100}, null, null],
          selected: null, rotom_open: [false, false, false, false], sessions: [{assistant: a}, {assistant: b}, {}, {}],
          connections: [{opened_at: when, connected_at: when}, {opened_at: when, connected_at: when}, {}, {}],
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
                profile: pokemon, rules: {goldMinimum: 1, orbMinimum: 1, dailyFee: 100000}, bounds: {},
                sales: [{...pokemon, currency: 'orb', price: 50, time: when - 1000, sameSpecies: true}],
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
        await page.goto('http://deck.test/', {waitUntil: 'domcontentloaded'});
        await page.locator('.market-tab').click();
        await page.locator('#market-assistant-mode').click();
      };
      await open();
      const account = page.locator('#market-account');
      const toggle = page.locator('#assistant-toggle');
      await page.getByText('Selecione uma conta conectada com treinador identificado.').waitFor();
      assert.ok(await toggle.isDisabled());
      await account.selectOption('1');
      await page.getByText('Rotom pausado.').waitFor();
      assert.ok(await toggle.isDisabled());
      await account.selectOption('0');
      assert.equal(await page.locator('#assistant-target').inputValue(), 'item:40');
      await page.getByText('Metal Stone · Pedras compradas ficam presas à conta').waitFor();
      assert.equal(await page.locator('#assistant-target option').count(), 1);
      assert.equal(await page.locator('#assistant-rule [name=mode]').inputValue(), 'protected');
      assert.ok(await toggle.isDisabled());
      await page.locator('#assistant-rule [name=mode]').selectOption('automatic');
      await page.locator('#assistant-rule [name=currency]').selectOption('gems');
      await page.locator('#assistant-rule [name=exchange]').fill('100');
      await page.getByRole('button', {name: 'Salvar regra'}).click();
      await page.getByRole('button', {name: 'Iniciar assistente'}).click();
      await page.getByRole('button', {name: 'Pausar assistente'}).waitFor();
      await account.selectOption('1');
      await page.evaluate(() => {
        const {emit, a, target} = window.fixture;
        emit('deck-assistant-session', [0, {...a, targets: [{...target, stock: 1}]}]);
        const row = {id: 'r1', item_id: 40, item: 'Fragmento', quantity: 1, price: 120, currency: 'coins', timestamp: Date.now() + 1};
        emit('deck-assistant-history', [0, 'purchases', 'Lucas', [row, row]]);
      });
      await account.selectOption('0');
      await page.getByText('Compra não atribuída ao Rotom.', {exact: false}).waitFor();
      assert.match(await page.locator('#assistant-metrics').textContent(), /1 unidade em compras/);
      await page.getByRole('button', {name: 'Consultar preço'}).click();
      await page.getByText('Teto sugerido por unidade no Rotom', {exact: false}).waitFor();
      await page.locator('.logs-tab').click();
      await page.locator('#system-tab').click();
      await page.getByText('Assistente ativado', {exact: false}).last().waitFor();
      await page.locator('#activity-notifications summary').click();
      for (const checkbox of await page.locator('#activity-notifications input').all()) {
        await checkbox.uncheck();
      }
      assert.equal(await page.locator('#activity-notifications summary').textContent(), 'Notificações desligadas');
      await open();
      await account.selectOption('0');
      await page.getByText('Compra não atribuída ao Rotom.', {exact: false}).waitFor();
      await page.getByRole('button', {name: 'Pausar assistente'}).click();
      await page.getByRole('button', {name: 'Iniciar assistente'}).waitFor();
      const transitions = await page.evaluate(() => window.fixture.calls.filter(([name]) => name === 'assistant_transition'));
      assert.deepEqual(transitions.at(-1)[1], {index: 0, trainerId: 100, active: false});
      await page.locator('#market-pokemon-mode').click();
      await page.getByRole('button', {name: /Pikachu/}).click();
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
    }
  });
