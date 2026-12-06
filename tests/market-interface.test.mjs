import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {test} from 'node:test';

const browserPackage = process.env.IDLEDECK_PLAYWRIGHT_MODULE;
const browserExecutable = process.env.IDLEDECK_BROWSER;
const require = createRequire(import.meta.url);

test('Mercado e Logs na interface com respostas do jogo simuladas',
  {skip: !browserPackage || !browserExecutable, timeout: 420_000}, async () => {
    const assets = {'/': 'index.html', '/deck.css': 'deck.css', '/deck.js': 'deck.js',
      '/market.js': 'market.js', '/market-pricing-model.js': 'market-pricing-model.js', '/pokemon-pricing.js': 'pokemon-pricing.js', '/market-assistant.js': 'market-assistant.js',
      '/pokebola.png': 'pokebola.png'};
    const {chromium} = require(browserPackage);
    const types = {html: 'text/html; charset=utf-8', css: 'text/css', js: 'application/javascript', png: 'image/png'};
    const files = new Map(await Promise.all(Object.entries(assets).map(async ([path, file]) => [path, {
      type: types[file.split('.').at(-1)], body: await readFile(new URL('../dist/' + file, import.meta.url)),
    }])));
    const origin = 'http://idledeck.test';
    let browser;
    try {
      browser = await chromium.launch({executablePath: browserExecutable, headless: true, timeout: 60_000});
      const page = await browser.newPage({viewport: {width: 1050, height: 740}});
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === 'https://pokeidle.io' && url.pathname === '/img/itens/fragmento.png') {
          const sprite = files.get('/pokebola.png');
          return route.fulfill({contentType: sprite.type, body: sprite.body});
        }
        if (url.origin !== origin) return route.abort();
        const file = files.get(url.pathname);
        return file ? route.fulfill({contentType: file.type, body: file.body}) : route.fulfill({status: 404});
      });
      page.setDefaultTimeout(60_000);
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
        const pokemon = {id: 12, name: 'Pikachu', look: 731, speciesId: 25, score: 5, iv: 165, level: 200, power: 3,
          pvpPower: 30000, pvePower: 90000, location: 'Coleção'};
        const a = {trainer: 'Lucas', trainer_id: 100, initialized: true, enabled: true,
          trade: {enabled: false, marketPokemon: false, balance: {coins: 50, gems: 10}, orders: [], watch: [
            {id: 1379, ficha: {id: 431}, name: 'Pikachu', moeda: 'gold', preco: 800_000, previousPrice: 1_000_000,
              level: 200, score: 4.8, decision: 'Comprar', outcome: 'Compra confirmada',
              estimate: {dailyCoins: 100_000, profit: 290_000, profitCurrency: 'gold', resalePrice: 1_400_000,
                resaleCurrency: 'gold', history: {average: 1_500_000, currency: 'gold', days: 7, sales: 6, confidence: 'Alta'}}},
            {name: 'Shiny Eevee', moeda: 'orb', preco: 60, level: 150, score: 5, decision: 'Não comprar', outcome: 'Saldo insuficiente',
              estimate: {dailyCoins: 100_000, profit: 140_000, profitCurrency: 'gold'}},
            {name: 'Bulbasaur', moeda: 'gold', preco: 900_000, level: 120, score: 4, decision: 'Aguardar baixar o preço',
              reviewAt: when + 2 * 60 * 60_000},
            {name: 'Charmander', moeda: 'gold', preco: 1_000_000, decision: 'Comprar', outcome: 'Participando do sorteio'},
          ]},
          marketItems: [{id: 40, name: 'Fragmento'}, {id: 41, name: 'Token'}],
          targets: [target, second, blocked],
          pokemon: [{...pokemon, key: 'owned:12', pokemon: true, caps: {}, blocked: 'Coleção protegida', tradeEligible: true}],
          tradeReceipts: [{key: 'previous', pokemonId: 12, name: 'Pikachu', level: 195, score: 4.8, cost: 100, currency: 'orb', timestamp: when}],
          snipe: {enabled: false, rules: [], targets: [{id: 40, name: 'Fragmento', kind: 'fragmento'}], log: []},
          listings: {count: 1, items: [{id: 51, pokemonId: 12, name: 'Pikachu', score: 4.875,
            remaining: 1, price: 150, currency: 'orb'}]}};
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
              if (args.portraitIds) reply = {portraits: args.byLook ? args.portraitIds.map(id => ({id,
                portrait: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='})) : []};
              if (args.itemId) reply = {sales: [1, 2, 3].map(i =>
                ({currency: 'orb', quantity: 1, price: 10 + i, unitPrice: 10 + i, time: when - i * 1000}))};
              if (args.pokemonId) reply = {
                ownListing: {currency: 'orb', price: 150},
                profile: pokemon, rules: {goldMinimum: 1, orbMinimum: 1, dailyFee: 100000}, bounds: {},
                sales: [1, 2, 3, 4].map(i => ({...pokemon, score: 5 + (i - 2) / 20, pvpPower: 30000 + (i - 2) * 50,
                  pvePower: 90000 - (i - 2) * 100, currency: 'orb', price: 95 + i,
                  time: when - 1000 * i, sameSpecies: true})),
                listings: [
                  {...pokemon, currency: 'orb', price: 100, listedAt: when - 1000, sameSpecies: true},
                  {...pokemon, iv: 160, power: 5, rarity: 'rare', currency: 'orb', price: 105,
                    listedAt: when - 1000, sameSpecies: true},
                ],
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
        await page.locator('#deck-startup').waitFor({state: 'hidden'});
        await page.locator('.market-tab').click({force: true});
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
      assert.equal(await page.locator('#assistant-trade-form [name=pokemonMargin]').inputValue(), '23');
      assert.equal(await page.locator('#assistant-trade-form [name=itemMargin]').inputValue(), '32');
      assert.equal(await page.locator('[name=collection] option').textContent(), 'Pikachu · Nv. 200 · Nota 5');
      assert.equal(await page.locator('[name=receipts] option').textContent(), 'Pikachu · Nv. 195 · Nota 4,8 · 100 Gemas');
      await page.locator('#assistant-trade-form [name=marketItems]').selectOption(['40', '41']);
      await page.getByRole('button', {name: 'Salvar e ativar'}).click();
      const trade = await page.evaluate(() => window.fixture.calls.find(([name]) => name === 'assistant_market'));
      assert.deepEqual(trade[1].command, {action: 'tradeStart', pokemonMargin: 23, itemMargin: 32, exchange: null,
        minimumScore: 3.5, pokemonNames: [], coinCap: null, gemCap: null, marketPokemon: false, marketItems: [40, 41],
        collection: [], receipts: []});
      assert.equal(await page.locator('[data-assistant-tab=pricing]').count(), 0);
      await page.locator('[data-assistant-tab=tracking]').click();
      assert.equal(await page.getByRole('heading', {name: 'Histórico do Trade Automático'}).count(), 0);
      const opportunities = page.locator('#assistant-watch tr');
      assert.deepEqual(await opportunities.first().locator('td').allTextContents(), [
        'Pikachu', '4,8', '200', '800.000 Coins · anterior 1.000.000 Coins', 'Comprar · Compra confirmada',
        'Média 1.500.000 Coins · 6 vendas em 7 dias · Confiança alta · Revenda estimada 1.400.000 Coins', '900.000 Coins', '290.000 Coins',
      ]);
      assert.deepEqual(await opportunities.nth(1).locator('td').allTextContents(), [
        'Shiny Eevee', '5', '150', '60 Gemas', 'Não comprar · Saldo insuficiente', '—', '60 Gemas', '140.000 Coins',
      ]);
      assert.match(await opportunities.nth(2).locator('td').nth(4).textContent(), /^Aguardar baixar o preço · verificar em /);
      const watchAction = page.getByRole('combobox', {name: 'Filtrar ações do trader'});
      for (const [action, expected] of [['bought', ['Pikachu']], ['skipped', ['Shiny Eevee']],
        ['waiting-price', ['Bulbasaur']], ['pending', ['Charmander']], ['', ['Pikachu', 'Shiny Eevee', 'Bulbasaur', 'Charmander']]]) {
        await watchAction.selectOption(action);
        assert.deepEqual(await opportunities.locator('td:first-child').allTextContents(), expected);
      }
      assert.equal(await page.locator('#assistant-target').inputValue(), 'item:40');
      await page.getByText('Metal Stone · Pedras compradas ficam presas à conta').waitFor();
      assert.equal(await page.locator('#assistant-target option').count(), 2);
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
      await page.locator('[data-assistant-tab=operations]').click();
      assert.equal(await toggle.isVisible(), false);
      await page.evaluate(() => {
        const {emit, a} = window.fixture;
        const timestamp = Date.now();
        const purchase = {name: 'Pikachu', pokemonId: 12, level: 200, score: 5.25, cost: 20, currency: 'orb', look: 731, timestamp};
        emit('deck-assistant-session', [0, {...a, trade: {...a.trade, enabled: true, stage: 'search-items', orders: [
          {...purchase, id: 71, phase: 'sold', acquired: true, costCurrency: 'gold', confirmedAt: timestamp - 60_000,
            evaluation: {price: 42, at: timestamp - 120_000}, phaseChangedAt: timestamp},
          {...purchase, name: 'Bulbasaur', id: 72, pokemonId: 13, phase: 'failed', draw: 'lost', phaseChangedAt: timestamp},
          {...purchase, name: 'Squirtle', id: 73, pokemonId: 14, phase: 'failed', timestamp: timestamp - 4 * 86_400_000},
          {...purchase, name: 'Charmander', id: 74, pokemonId: 15, phase: 'listed', listingId: 88, acquired: true, timestamp: timestamp - 4 * 86_400_000},
          {...purchase, name: 'Eevee', id: 75, pokemonId: 16, phase: 'buying'},
        ]}}]);
      });
      const tradeOrders = page.locator('#assistant-trade-orders');
      await page.locator('[data-operation-tab=sales]').click();
      const pikachuOrder = tradeOrders.locator('li').filter({hasText: 'Pikachu'});
      await pikachuOrder.locator('img[src^="data:image/png"]').waitFor();
      assert.match(await pikachuOrder.textContent(), /Nv\. 200 · Nota 5,25/);
      assert.doesNotMatch(await pikachuOrder.textContent(), /#12/);
      assert.match(await pikachuOrder.textContent(), /Venda confirmada \d/);
      assert.equal(await pikachuOrder.locator('time[datetime]').count(), 1);
      assert.equal(await tradeOrders.locator('li').count(), 1);
      await page.locator('[data-operation-tab=closed]').click();
      assert.match(await tradeOrders.locator('li').filter({hasText: 'Bulbasaur'}).textContent(), /Compra sem sucesso \d/);
      assert.match(await tradeOrders.locator('.assistant-trade-stage.purchase-failure').textContent(), /Compra sem sucesso/);
      assert.equal(await tradeOrders.getByText('Squirtle', {exact: false}).count(), 0);
      await page.locator('[data-operation-tab=purchases]').click();
      assert.match(await tradeOrders.locator('.purchase-success').first().textContent(), /Compra confirmada/);
      assert.match(await pikachuOrder.textContent(), /Compra 20 Coins/);
      assert.equal(await pikachuOrder.locator('time[datetime]').count(), 1);
      await page.locator('[data-operation-tab=active]').click();
      assert.equal(await tradeOrders.getByText('Charmander', {exact: false}).count(), 1);
      await tradeOrders.getByRole('button', {name: 'Retirar anúncio e encerrar'}).waitFor();
      await tradeOrders.getByRole('button', {name: 'Remover Charmander da automação'}).click();
      const removal = await page.evaluate(() => window.fixture.calls.find(([name, args]) =>
        name === 'assistant_market' && args.command.action === 'tradeRemovePokemon'));
      assert.deepEqual(removal[1].command, {action: 'tradeRemovePokemon', id: 15});
      assert.equal(await tradeOrders.locator('li').count(), 2);
      assert.equal(await tradeOrders.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 4);
      await page.getByText('Buscando itens na vitrine', {exact: true}).waitFor();
      const stageColors = await tradeOrders.locator('.assistant-trade-stage').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color));
      assert.equal(new Set(stageColors).size, 2);
      await page.locator('[data-assistant-tab=snipe]').click();
      const snipe = page.locator('#assistant-snipe-rule');
      await snipe.locator('[name=coinCap]').fill('1000');
      await snipe.locator('[name=unlimited]').check();
      assert.ok(await snipe.locator('[name=quantity]').isDisabled());
      await snipe.getByRole('button', {name: 'Salvar regra de snipe'}).click();
      const savedSnipe = await page.evaluate(() => window.fixture.calls.find(([name, args]) =>
        name === 'assistant_market' && args.command.action === 'snipeSave')[1].command);
      assert.deepEqual(savedSnipe, {action: 'snipeSave', id: 40, coinCap: 1000, gemCap: null, quantity: null});
      await page.evaluate(() => {
        const {emit, a} = window.fixture;
        const at = Date.now();
        const entry = {name: 'Fragmento', itemId: 40, price: 100, currency: 'gold', quantity: 2, at};
        emit('deck-assistant-session', [0, {...a, snipe: {...a.snipe,
          rules: [{itemId: 40, quantity: null, confirmed: 2, coinCap: 1000}],
          log: [{...entry, status: 'attempt'}, {...entry, status: 'confirmed', confirmedQuantity: 2, confirmedAt: at}],
        }}]);
      });
      await page.getByText('Confirmadas 2 / ilimitado', {exact: false}).waitFor();
      await page.getByRole('combobox', {name: 'Filtrar ações do snipe'}).selectOption('confirmed');
      assert.equal(await page.locator('#assistant-snipe-log li').count(), 1);
      assert.equal(await page.locator('#assistant-snipe-log li time[datetime]').count(), 2);
      await page.locator('[data-assistant-tab=tracking]').click();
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
      assert.match(await page.locator('#assistant-listings li').textContent(), /Nota 4,875/);
      await page.getByRole('button', {name: 'Avaliar preço', exact: true}).click();
      await page.getByText('Acima da faixa estimada', {exact: false}).waitFor();
      await page.getByRole('button', {name: 'Usar preço de referência'}).waitFor();
      page.once('dialog', dialog => dialog.accept('160'));
      await page.getByRole('button', {name: 'Editar preço', exact: true}).click();
      const edit = await page.evaluate(() => window.fixture.calls.find(([name, args]) => name === 'assistant_market' && args.command.action === 'edit'));
      assert.deepEqual(edit[1].command, {action: 'edit', id: 51, currency: 'orb', price: 160});
      await page.locator('.logs-tab').click();
      for (const [history, item, score, look] of [['purchases', 'Pikachu', 4.875, 731], ['sales', 'Eevee', 5.25, 732]]) {
        await page.locator('#' + history + '-tab').click();
        await page.evaluate(({history, item, score, look}) => window.fixture.emit('deck-market-history', [history, 0, [
          {id: 'pokemon', pokemon_id: 12, trainer: 'Lucas', item, score, look, level: 200,
            price: 75, timestamp: Date.now(), currency: 'gems'},
          {id: 'item', item_id: 40, trainer: 'Lucas', item: 'Fragmento', icon: '/img/itens/fragmento.png',
            price: 1000, timestamp: Date.now(), currency: 'coins'},
        ]]), {history, item, score, look});
        const logs = page.locator('#' + history + '-history li');
        const row = logs.filter({hasText: item});
        await row.locator('img').waitFor();
        assert.match(await row.locator('strong').textContent(), new RegExp(item + ' · NV 200 · Nota ' + score.toLocaleString('pt-BR')));
        await row.locator('img').evaluate(image => image.decode());
        await logs.filter({hasText: 'Fragmento'}).locator('canvas').waitFor();
      }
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
      await page.locator('[data-assistant-tab=tracking]').click();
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
      const reference = page.locator('#pokemon-market-reference');
      await reference.locator('img[src^="data:image/png"]').waitFor();
      assert.equal(await reference.locator('#pokemon-market-reference-name').textContent(), 'Pikachu');
      assert.equal(await reference.locator('#pokemon-market-reference-level').textContent(), '200');
      assert.equal(await reference.locator('#pokemon-market-reference-score').textContent(), '5');
      assert.match(await reference.locator('#pokemon-market-reference-pvp').textContent(), /^30[. ]?000$/);
      assert.match(await reference.locator('#pokemon-market-reference-pve').textContent(), /^90[. ]?000$/);
      const headers = () => page.locator('#pokemon-market-columns th').allTextContents();
      await page.locator('#pokemon-market-sales-source').selectOption('sold');
      await page.locator('#pokemon-market-comparables td').filter({hasText: 'Pikachu'}).locator('img[src^="data:image/png"]').first().waitFor();
      assert.ok((await headers()).includes('Preço de venda'));
      assert.ok(!(await headers()).includes('Preço atual'));
      assert.ok(!(await headers()).includes('Data do anúncio'));
      assert.ok((await headers()).includes('Nota'));
      assert.ok((await headers()).includes('IV'));
      assert.ok((await headers()).includes('Nível'));
      assert.ok(!(await headers()).some(label => label.includes('Δ')));
      for (const label of ['Nota', 'Poder PvP', 'Poder PvE']) {
        assert.ok(await page.locator(`[data-label="${label}"].comparable-above`).count());
        assert.ok(await page.locator(`[data-label="${label}"].comparable-below`).count());
      }
      await page.locator('#pokemon-market-min-gems').fill('98');
      assert.equal(await page.locator('#pokemon-market-rows tr').count(), 2);
      await page.locator('#pokemon-market-sales-source').selectOption('active');
      const comparison = page.locator('#pokemon-market-rows tr').filter({has: page.getByRole('cell', {name: '160', exact: true})});
      assert.equal(await comparison.locator('[data-label="Comparação"]').textContent(), 'Seu Pokémon é superior');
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
