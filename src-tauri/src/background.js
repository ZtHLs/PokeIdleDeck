(() => {
  if (location.origin !== 'https://pokeidle.io' || !/^\/app\/?$/.test(location.pathname)) return;
  const bridge = window.chrome?.webview;
  if (!bridge) return;

  let firstLoad = false;
  let preferences;
  let performanceMode = false;
  try {
    for (const sound of ['shiny', 'captura', 'tm-boss', 'mensagem', 'venda']) {
      const key = 'cfg-som-' + sound;
      const disabled = sound === 'venda' ? 'off' : '0';
      if (localStorage.getItem(key) !== disabled) localStorage.setItem(key, disabled);
    }
    if (!sessionStorage.getItem('idledeck-performance-initialized')) {
      firstLoad = true;
      localStorage.setItem('cfg-economia', '1');
      localStorage.setItem('cfg-otimizado', '1');
      sessionStorage.setItem('idledeck-performance-initialized', '1');
    }
  } catch {}

  void import('/campo.mjs').then(({Campo}) => {
    const draw = Campo?.prototype.quadro;
    if (typeof draw !== 'function') return;
    Campo.prototype.quadro = function (now) {
      if (document.hidden || performanceMode || document.documentElement?.classList.contains('modo-ultra')) return;
      return draw.call(this, now);
    };
  }).catch(() => {});

  const regions = [
    [75000, 'Paldea'], [40000, 'Galar'], [25000, 'Alola'], [10000, 'Kalos'],
    [5000, 'Unova'], [1000, 'Sinnoh'], [500, 'Hoenn'], [200, 'Johto'], [1, 'Kanto'],
  ];
  const outlandItems = new Map([
    [70000, 'Bronze Boss Token'], [70011, 'Fragmento de Chave'],
    [70012, 'Fragmento de Pedra Brilhante'], [70013, 'Fragmento de Bicicleta'],
  ]);
  const customDrop = /^(?:sacrifice bone|osso (?:de|do) sacrif[ií]cio|shiny egg fragment|fragmento de ovo shiny)$/i;
  const huntFields = ['huntSlug', 'noCentro', 'casa', 'boss', 'safari', 'mistico', 'outlandTier'];
  let outlandTiers = new Map();
  let pokemonMarketRules;
  const sightings = new Map();
  const fieldMobs = new Map();
  const pendingScores = new Map();
  const marketRequests = new Map([['sales', 'market.historico'], ['purchases', 'market.historicoCompras']]);
  const marketSync = new Map();
  let marketSequence = 1_000_000_000 + Math.floor(Math.random() * 1_000_000);
  let hunts = new Map();
  let position = {};
  let trainer;
  let assistantTrainerId;
  let rotomState;
  let assistantMarketQuote;
  let assistantListings;
  const assistantListedPokemon = new Map();
  let assistantSignature;
  let assistantScheduled;
  let assistantQuoteTime = 0;
  let assistantListingRequest = 0;
  let assistantListingsCheckedAt;
  let assistantIcons;
  let marketCombat;

  let trade;
  let tradeRequest;
  let tradeTimer;
  let tradePreview;
  let tradeExchange;
  let tradeExchangeAt = 0;
  let tradeExchangeRequestedAt = 0;
  const heldOffers = new Map();
  const marketChanges = new Map();
  const marketWait = 30 * 60_000;
  const tradePokemonReview = 3 * 60 * 60_000;
  const tradeOfferReview = 60_000;
  const tradeScanInterval = 8000;
  const tradeReadWindow = 60_000;
  const tradeReadLimit = 10;
  const tradeWatchInterval = 2 * 60_000;
  const tradeWatchPriceInterval = 30_000;
  const tradePriceReview = 2 * 60 * 60_000;
  const waitForTradePrice = 'Aguardar baixar o preço';
  const tradeWatchLifetime = 86_400_000;
  const tradeLogRetention = 3 * 86_400_000;
  const tradeActivityLimit = 300;
  let tradeActivity = [];
  const tradeExposureDivisor = 4n;
  const tradeReceipts = new Map();
  const tradeActive = new Set(['selected', 'buying', 'unverified', 'owned', 'listing', 'listed']);
  const tradeReadTimes = [];
  const tradeSalesCache = new Map();
  const tradeListingsCache = new Map();
  let tradeItemQuotes;
  const tradePages = new Map();
  const tradeLastPages = new Map();
  let tradeCandidates = [];
  let tradeDeferred;
  let tradeScan;
  let tradeLastReceiptCheck = 0;
  let tradeSelectionTurn = true;
  let tradeWatchAt = 0;
  let tradeFeedTimer;
  let tradeFeedRequest;
  let tradeFeedTagged = false;
  let tradeFeedPage = 0;
  let tradeFeedPrevious = new Set();
  let tradeFeedAnchor;
  let tradeBackoffUntil = 0;
  let tradeBackoff = 0;
  let tradeLastScanAt = -Infinity;
  let tradePurchaseHold = 120_000;
  const tradeFeedObserved = new Map();
  const tradePokemonCandidates = new Map();

  function tradeItem(id) {
    const item = itemCatalogById.get(id);
    return item && id !== 5 && !['stone', 'casa', 'bicicleta'].includes(item.categoria) && clean(item.nome);
  }

  const snipePending = new Set(['attempt', 'draw', 'unverified']);
  const snipeTimeout = 120_000;
  let snipe;
  let snipeTimer;
  let snipeRequest;
  let snipeCursor = 0;
  let snipeFragments = new Set();

  function snipeTargets() {
    return [...itemCatalogById].flatMap(([id, item]) => {
      const name = clean(item.nome ?? item.name);
      const category = item.categoria ?? item.category;
      const kind = ['casa', 'bicicleta'].includes(category) ? category
        : snipeFragments.has(id) || /^(?:fragmento\b|fragment\b)|\bfragment$/i.test(name ?? '') ? 'fragmento' : undefined;
      if (!kind || !name) return [];
      const rarity = assetRarities.includes(item.raridade) ? item.raridade : 'comum';
      const icon = assistantItemIcon(id) ?? (kind !== 'fragmento' ? '/img/itens/' + kind + '-' + rarity + '.png' : undefined);
      return [{id, name, kind, icon}];
    }).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  function snipeKey() {
    return 'idledeck.market-snipe.' + assistantTrainerId;
  }

  function loadSnipe() {
    clearTimeout(snipeTimer);
    snipeRequest = undefined;
    snipeCursor = 0;
    snipe = {enabled: false, rules: [], log: []};
    if (!assistantTrainerId) return;
    try {
      const saved = JSON.parse(localStorage.getItem(snipeKey()));
      if (Array.isArray(saved?.rules) && Array.isArray(saved?.log)) snipe = saved;
    } catch {}
    if (snipe.log.some(entry => snipePending.has(entry.status))) requestMarketHistory('purchases');
    scheduleSnipe(2500);
  }

  function saveSnipe(next) {
    try {
      localStorage.setItem(snipeKey(), JSON.stringify(next));
      snipe = next;
    } catch {
      snipe = {...snipe, enabled: false, message: 'Armazenamento indisponível. Snipe pausado.'};
      scheduleAssistant();
      return false;
    }
    scheduleAssistant();
    return true;
  }

  function reserveSnipe(rule) {
    return snipe.log.reduce((total, entry) => total + (entry.itemId === rule.itemId && entry.ruleAt === rule.createdAt
      && !entry.released && snipePending.has(entry.status) ? entry.quantity : 0), 0);
  }

  function snipeSnapshot() {
    if (!snipe) return;
    return {...snipe, targets: snipeTargets(), rules: snipe.rules.map(rule => ({...rule, reserved: reserveSnipe(rule)}))};
  }

  function snipeCommand(command) {
    if (command.action === 'snipePause') {
      clearTimeout(snipeTimer);
      snipeRequest = undefined;
      saveSnipe({...snipe, enabled: false, message: undefined});
      scheduleSnipe();
      return;
    }
    if (command.action === 'snipeStart') {
      if (saveSnipe({...snipe, enabled: snipe.rules.length > 0, message: undefined})) scheduleSnipe();
      return;
    }
    if (command.action === 'snipeDismiss') {
      const entry = snipe.log.find(entry => entry.id === command.id && entry.status === 'unverified');
      if (entry) updateSnipeAttempt(entry, {released: true});
      scheduleSnipe();
      return;
    }
    if (command.action === 'snipeRemove') {
      const rules = snipe.rules.filter(rule => rule.itemId !== command.id);
      if (saveSnipe({...snipe, rules, enabled: snipe.enabled && rules.length > 0})) scheduleSnipe();
      return;
    }
    const target = snipeTargets().find(item => item.id === command.id);
    const coinCap = positiveInteger(command.coinCap);
    const gemCap = positiveInteger(command.gemCap);
    const quantity = command.quantity == null ? null : positiveInteger(command.quantity);
    if (!target || (!coinCap && !gemCap) || quantity === undefined) return;
    const prior = snipe.rules.find(rule => rule.itemId === target.id);
    const rule = {...prior, itemId: target.id, createdAt: prior?.createdAt ?? Date.now(), confirmed: prior?.confirmed ?? 0,
      coinCap, gemCap, quantity};
    if (saveSnipe({...snipe, rules: [...snipe.rules.filter(rule => rule !== prior), rule], message: undefined})) scheduleSnipe();
  }

  function updateSnipeAttempt(entry, patch) {
    const log = snipe.log.map(other => other === entry ? {...other, ...patch} : other);
    const rules = patch.status === 'confirmed' ? snipe.rules.map(rule => rule.itemId === entry.itemId && rule.createdAt === entry.ruleAt
      ? {...rule, confirmed: rule.confirmed + patch.confirmedQuantity} : rule) : snipe.rules;
    return saveSnipe({...snipe, log, rules});
  }

  function snipeEntry(id) {
    return snipe?.log.find(entry => entry.id === id && snipePending.has(entry.status));
  }

  function confirmSnipePurchase(entry, quantity, at, evidence) {
    if (!entry || !positiveInteger(quantity) || quantity > entry.quantity) return;
    updateSnipeAttempt(entry, {status: 'confirmed', confirmedQuantity: quantity, confirmedAt: at, changedAt: at, evidence});
    scheduleSnipe();
  }

  function reconcileSnipeDraw(event) {
    const entry = snipeEntry(positiveInteger(event.anuncioId ?? event.id));
    if (!entry) return;
    if (event.fase === 'entrou') {
      if (entry.status === 'attempt') updateSnipeAttempt(entry, {status: 'draw', changedAt: Date.now()});
      return;
    }
    if (event.fase !== 'fim') return;
    if (event.ok) {
      updateSnipeAttempt(entry, {status: 'draw', won: true, changedAt: Date.now()});
      requestMarketHistory('purchases');
    } else if (!entry.won) {
      updateSnipeAttempt(entry, {status: 'failed', reason: event.perdeu ? 'Sorteio perdido' : 'Compra recusada pelo Mercado', changedAt: Date.now()});
      scheduleSnipe();
    }
  }

  function scheduleSnipe(delay = 0) {
    clearTimeout(snipeTimer);
    if (gameSocket?.readyState !== WebSocket.OPEN) return;
    if (snipe?.enabled || snipe?.log.some(entry => entry.status === 'attempt' || entry.status === 'draw')) {
      snipeTimer = setTimeout(runSnipe, delay);
    }
  }

  function runSnipe() {
    if (!trainer || gameSocket?.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    const pending = snipe.log.find(entry => entry.status === 'attempt' || entry.status === 'draw');
    if (pending && now < pending.at + snipeTimeout) return scheduleSnipe(pending.at + snipeTimeout - now);
    if (pending) {
      if (!updateSnipeAttempt(pending, {status: 'unverified', changedAt: now})) return;
      requestMarketHistory('purchases');
    }
    if (!snipe.enabled) return;
    if (trade?.orders.some(order => order.phase === 'buying')) return scheduleSnipe(8000);
    if (tradeProtection?.compra) {
      saveSnipe({...snipe, enabled: false, message: 'Compra protegida. Confirme a segurança no jogo antes de reativar.'});
      return;
    }
    const targets = new Map(snipeTargets().map(target => [target.id, target]));
    const choices = snipe.rules.flatMap(rule => {
      const target = targets.get(rule.itemId);
      const remaining = rule.quantity == null ? Infinity : rule.quantity - rule.confirmed - reserveSnipe(rule);
      if (!target || remaining <= 0) return [];
      return [['gold', rule.coinCap, wallet?.coins], ['orb', rule.gemCap, wallet?.gems]]
        .filter(([, cap, funds]) => cap > 0 && funds > 0)
        .map(([currency]) => ({itemId: target.id, currency}));
    });
    if (!choices.length) return scheduleSnipe(30_000);
    const readAt = nextTradeReadAt(now, true);
    if (readAt > now) return scheduleSnipe(readAt - now);
    if (tradeRequest?.aba === 'item' && tradeRequest.expires > now) return scheduleSnipe(tradeRequest.expires - now);
    if (snipeRequest?.expires > now) return scheduleSnipe(snipeRequest.expires - now);
    const choice = choices[snipeCursor++ % choices.length];
    const seq = ++marketSequence;
    snipeRequest = {...choice, seq, expires: now + 8000};
    if (!sendTradeRead({t: 'market.item', itemId: choice.itemId, moeda: choice.currency, seq}, now, true)) snipeRequest = undefined;
    scheduleSnipe(8000);
  }

  function receiveSnipeOffers(packet, task) {
    if (!snipe.enabled || tradeProtection?.compra || !Array.isArray(packet.linhas)
      || trade?.orders.some(order => order.phase === 'buying')) return;
    const target = snipeTargets().find(target => target.id === task.itemId);
    const rule = snipe.rules.find(rule => rule.itemId === task.itemId);
    if (!target || !rule) return;
    const now = Date.now();
    const currency = task.currency;
    const cap = currency === 'gold' ? rule.coinCap : rule.gemCap;
    const balance = currency === 'gold' ? wallet?.coins : wallet?.gems;
    const remaining = rule.quantity == null ? Infinity : rule.quantity - rule.confirmed - reserveSnipe(rule);
    const offer = packet.linhas.filter(line => {
      const recent = outgoingPurchases.get(Number(line.id));
      const kind = line.tipo ?? 'item';
      const expires = marketTimestamp(line.expiraEm, Infinity);
      return ['item', target.kind].includes(kind) && (line.itemId == null || Number(line.itemId) === task.itemId)
        && (line.moeda ?? currency) === currency && positiveInteger(line.id) && positiveInteger(line.preco)
        && line.preco <= cap && line.preco <= balance && clean(line.vendedor) && clean(line.vendedor) !== trainer.name
        && (!line.estado || line.estado === 'aberto') && !line.leilao && !line.ficha?.leilao && !line.contaBanida
        && (!expires || expires + serverOffset > now) && (tradeOfferUnlock(line) ?? 0) + serverOffset <= now
        && !(recent && now - recent.time <= snipeTimeout) && !snipe.log.some(entry => entry.id === Number(line.id));
    }).sort((a, b) => a.preco - b.preco)[0];
    if (!offer || remaining < 1) return;
    const id = Number(offer.id);
    const price = Number(offer.preco);
    const quantity = Math.min(remaining, target.kind === 'fragmento' ? positiveInteger(offer.qtd) ?? 1 : 1,
      Math.floor(balance / price));
    const instanceId = positiveInteger(offer.casaId ?? offer.bicicletaId ?? offer.ficha?.casaId ?? offer.ficha?.bicicletaId);
    const icon = gameIcon(offer.ficha?.icone ?? offer.ficha?.icon) ?? target.icon;
    const entry = {id, itemId: target.id, ruleAt: rule.createdAt, name: target.name, icon,
      kind: target.kind, instanceId, currency, price, quantity, status: 'attempt', at: now};
    const finiteRules = snipe.rules.filter(rule => rule.quantity != null);
    const kept = snipe.log.filter((entry, index) => index < 99 || !entry.released && snipePending.has(entry.status)
      && finiteRules.some(rule => rule.itemId === entry.itemId && rule.createdAt === entry.ruleAt));
    if (!saveSnipe({...snipe, log: [entry, ...kept]})) return;
    const order = {t: 'market.comprar', id, qtd: quantity, preco: price, moeda: currency, sorteioUi: 1};
    rememberPurchase(order);
    if (!tradeSend(order)) {
      outgoingPurchases.delete(id);
      updateSnipeAttempt(entry, {status: 'failed', reason: 'Falha ao enviar a tentativa', changedAt: Date.now()});
    }
  }

  function canTradePokemon(pokemon, allowCollection = false) {
    if (!pokemon) return false;
    const location = pokemonLocation(pokemon);
    return (!location || (allowCollection && location === 'Coleção')) && !pokemon.starter && !pokemon.heldItemId && !pokemon.skinId && !pokemon.skin
      && !assistantListedPokemon.has(pokemon.id)
      && !houses?.lista?.some(house => house.postos?.some(value => Number(value) === pokemon.id));
  }

  function tradeStock(id) {
    return (inventory?.[id] ?? 0) - (inventoryLocks?.[id] ?? 0);
  }

  function tradeTotals() {
    const spent = {gold: 0n, orb: 0n};
    const profit = {gold: 0n, orb: 0n};
    for (const order of trade.orders) {
      if (!Object.hasOwn(spent, order.currency)) continue;
      const costCurrency = order.costCurrency ?? order.currency;
      const cost = BigInt(order.cost ?? 0);
      const fee = BigInt(paidTradeDaily(order));
      if (order.acquired || fee > 0n || ['owned', 'listing', 'listed', 'sold', 'expired', 'returned'].includes(order.phase)) {
        if (!order.historical) spent[costCurrency] += cost;
        spent.gold += fee;
      }
      if (order.phase === 'sold' && Number.isSafeInteger(order.net)) {
        profit[order.currency] += BigInt(order.net);
        profit[costCurrency] -= cost;
        profit.gold -= fee;
      }
    }
    const amounts = totals => Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, String(value)]));
    return {spent: amounts(spent), profit: amounts(profit)};
  }

  function availableBudget(currency) {
    const balance = wallet?.[currency === 'gold' ? 'coins' : 'gems'];
    if (!Number.isSafeInteger(balance) || balance <= 0) return 0;
    let reserved = 0n;
    let invested = 0n;
    for (const order of trade?.orders ?? []) {
      if (order.historical || !tradeActive.has(order.phase) || order.phase === 'selected') continue;
      const cost = (order.costCurrency ?? order.currency) === currency ? BigInt(order.cost ?? 0) : 0n;
      const fee = currency === 'gold' ? BigInt(order.dailyFee ?? 0) : 0n;
      if (tradeConfirmationPending(order)) reserved += cost + fee;
      else {
        invested += cost + (order.listingId ? fee : 0n);
        if (!order.listingId) reserved += fee;
      }
    }
    const budget = (BigInt(balance) + invested) / tradeExposureDivisor - invested - reserved;
    return budget > 0n ? Number(budget) : 0;
  }

  function tradeBuyCap(currency) {
    return Math.min(availableBudget(currency), trade.buyCaps?.[currency] ?? Infinity);
  }

  function tradeHasCapacity() {
    return trade.orders.filter(entry => tradeActive.has(entry.phase) && entry.phase !== 'selected').length < 8;
  }

  function tradeConfirmationPending(order) {
    return order.phase === 'buying' || order.phase === 'unverified';
  }

  function marketLock(key) {
    return trade?.locks?.[key] ?? 0;
  }

  function lockMarket(key, until) {
    if (!trade || !key || !until || marketLock(key) >= until) return;
    const locks = Object.fromEntries(Object.entries(trade.locks ?? {}).filter(([, end]) => end > Date.now()));
    saveTrade({...trade, locks: {...locks, [key]: until}});
  }

  function assetKey(entry) {
    return entry?.pokemonId ? 'pokemon:' + entry.pokemonId : entry?.itemId ? 'item:' + entry.itemId : undefined;
  }

  function tradeVisual(pokemon) {
    const {speciesId, shiny, looktype, lookShiny} = pokemon;
    return {speciesId, shiny, looktype, lookShiny, level: number(pokemon.level ?? pokemon.nivel), nota: scoreOf(pokemon)};
  }

  function previewTrade(entry) {
    const key = assetKey(entry);
    if (!key || tradePreview?.key === key) return;
    const preview = {key, name: entry.name, icon: entry.itemId ? assistantItemIcon(entry.itemId) : undefined};
    tradePreview = preview;
    if (entry.visual) Promise.resolve(pokemonPortrait(entry.visual, tradeCatalog)).then(icon => {
      if (tradePreview === preview && icon) { preview.icon = icon; scheduleAssistant(); }
    });
    scheduleAssistant();
  }

  let tradeCycle = 0;
  let tradeCatalog;
  let tradeCatalogTask;
  let tradeCombat;
  let tradeStatus;
  let tradeStage;
  let tradeProtection;
  const tradeSeen = new Map();
  const tradeItemSeen = new Map();

  function showTradeStage(stage, status) {
    if (tradeStage === stage && tradeStatus === status) return;
    tradeStage = stage;
    tradeStatus = status;
    if (status) logTrade(stage, status);
    else scheduleAssistant();
  }

  function logTrade(stage, message) {
    if (!assistantTrainerId || !trade) return;
    const at = Date.now();
    const last = tradeActivity.at(-1);
    if (last?.stage === stage && last.message === message && at - last.at < 30_000) return;
    tradeActivity = [...tradeActivity.filter(entry => entry.at >= at - tradeLogRetention), {stage, message, at}].slice(-tradeActivityLimit);
    try { localStorage.setItem(tradeKey() + '.activity', JSON.stringify(tradeActivity)); } catch {}
    scheduleAssistant();
  }

  const tradeNumbers = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 2});
  function formatTradePrice(price, currency) {
    return tradeNumbers.format(price) + (currency === 'orb' ? ' Gemas' : ' Coins');
  }

  function tradeKey() {
    return 'idledeck.pokemon-trade.' + assistantTrainerId;
  }

  function loadTradeCatalog() {
    marketCombat ??= import('/shared/ginasios.mjs').catch(() => undefined);
    if (tradeCatalog || tradeCatalogTask) return;
    void marketCombat.then(combat => { tradeCombat = combat; });
    const pending = getScoreCatalog();
    if (!pending) return;
    tradeCatalogTask = pending.then(catalog => {
      tradeCatalogTask = undefined;
      if (!catalog) return;
      tradeCatalog = catalog;
      scheduleAssistant();
    });
  }

  function saveTrade(next) {
    try {
      localStorage.setItem(tradeKey(), JSON.stringify(next));
      trade = next;
      scheduleAssistant();
      return true;
    } catch {
      showTradeStage('paused', 'Armazenamento indisponível. Operações pausadas.');
      if (trade) trade = {...trade, enabled: false};
      scheduleAssistant();
      return false;
    }
  }

  function scheduleTrade(delay = 0) {
    clearTimeout(tradeTimer);
    if (trade?.enabled && gameSocket?.readyState === WebSocket.OPEN) tradeTimer = setTimeout(runTrade, delay);
  }

  function scheduleTradeFeed(delay = tradeScanInterval) {
    clearTimeout(tradeFeedTimer);
    if (trade?.enabled && trade.marketPokemon !== false && gameSocket?.readyState === WebSocket.OPEN) {
      tradeFeedTimer = setTimeout(scanTradeFeed, delay);
    }
  }

  function resetTradeFeed() {
    clearTimeout(tradeFeedTimer);
    tradeFeedRequest = undefined;
    tradeFeedTagged = false;
    tradeFeedPage = 0;
    tradeFeedPrevious = new Set();
    tradeFeedAnchor = undefined;
    tradeFeedObserved.clear();
    tradePokemonCandidates.clear();
  }

  function scanTradeFeed() {
    if (!trade?.enabled || trade.marketPokemon === false || gameSocket?.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    const next = nextTradeReadAt(now, true);
    if (next > now) return scheduleTradeFeed(next - now);
    scheduleTradeFeed();
    if (tradeFeedRequest?.expires > now || tradeRequest?.expires > now || tradeDeferred || marketListingRequest) return;
    if ((nextHeldTradeOffer()?.releaseAt ?? Infinity) <= now + tradeScanInterval) return;
    const page = tradeFeedPage;
    const search = {t: 'market.listar', tipo: 'pokemon', ordem: 'recentes', moeda: '', pagina: page, busca: '', criterios: [], elemento: ''};
    const seq = ++marketSequence;
    tradeFeedRequest = {seq, search, expires: now + tradeScanInterval};
    if (!sendTradeRead({...search, seq}, now, true)) tradeFeedRequest = undefined;
  }

  function tradeFeedBusy() {
    return !tradeFeedTagged && tradeFeedRequest?.expires > Date.now();
  }

  function tradeSend(message) {
    try {
      marketListingSend(JSON.stringify(message));
      return true;
    } catch { return false; }
  }

  function nextTradeReadAt(now, scan) {
    while (tradeReadTimes.length && tradeReadTimes[0] <= now - tradeReadWindow) tradeReadTimes.shift();
    const budgetAt = tradeReadTimes.length >= tradeReadLimit ? tradeReadTimes[0] + tradeReadWindow : now;
    return Math.max(budgetAt, tradeBackoffUntil, scan ? tradeLastScanAt + tradeScanInterval : now);
  }

  function sendTradeRead(message, now, scan) {
    if (!tradeSend(message)) return false;
    tradeReadTimes.push(now);
    if (scan) tradeLastScanAt = now;
    return true;
  }

  function tradeReads(message, receive, scan = false) {
    const now = Date.now();
    let next = nextTradeReadAt(now, scan);
    if (message.t === 'market.listar' && marketListingRequest) next = Math.max(next, now + 4000);
    if (message.t === 'market.item' && snipeRequest?.expires > now) next = Math.max(next, snipeRequest.expires);
    if (tradeFeedBusy()) next = Math.max(next, tradeFeedRequest.expires);
    if (next > now) {
      tradeDeferred = {message, receive, scan};
      showTradeStage('cooldown', 'Aguardando o próximo intervalo de consulta ao Mercado.');
      scheduleTrade(next - now);
      return;
    }
    const seq = ++marketSequence;
    const aba = {'market.listar': 'vitrine', 'market.item': 'item', 'market.itens': 'itens', 'market.historicoGlobal': 'historicoGlobal'}[message.t];
    tradeRequest = {seq, aba, itemId: message.itemId, currency: message.moeda, receive, expires: now + 8000};
    if (sendTradeRead({...message, seq}, now, scan)) {
      scheduleTrade(8000);
      return;
    }
    tradeRequest = undefined;
    receive({});
  }

  function tradeSales(message, receive) {
    const key = JSON.stringify(message);
    const cached = tradeSalesCache.get(key);
    if (cached?.expires > Date.now()) return receive(cached.packet);
    tradeReads(message, packet => {
      if (Array.isArray(packet.linhas)) {
        if (tradeSalesCache.size >= 120) tradeSalesCache.delete(tradeSalesCache.keys().next().value);
        tradeSalesCache.set(key, {packet, expires: Date.now() + (packet.linhas.length ? 5 * 60_000 : 30_000)});
      }
      receive(packet);
    });
  }

  function tradeSnapshot() {
    if (!trade) return;
    const cutoff = Date.now() - tradeLogRetention;
    const recent = trade.orders.filter(order => tradeActive.has(order.phase)
      || (order.phaseChangedAt ?? order.confirmedAt ?? order.timestamp) >= cutoff);
    return {enabled: trade.enabled, balance: wallet, preview: tradePreview, pokemonMargin: trade.pokemonMargin ?? 23,
      itemMargin: trade.itemMargin ?? 32, marketPokemon: trade.marketPokemon ?? trade.enabled, marketItems: trade.marketItems,
      buyCaps: trade.buyCaps, pokemonNames: trade.pokemonNames, minimumScore: trade.minimumScore ?? 3.5,
      watch: (trade.watch ?? []).filter(activeTradeWatch).map(entry => {
        const order = trade.orders.find(order => order.id === entry.id && (entry.tipo === 'pokemon'
          ? order.pokemonId === entry.ficha?.id : order.itemId === entry.itemId));
        const {name, moeda, preco, previousPrice, estimate} = entry;
        return {name, moeda, preco, previousPrice, estimate, level: entry.level ?? order?.level ?? order?.visual?.level,
          score: entry.score ?? order?.score ?? scoreOf(order?.visual),
          ...tradeWatchDecision(entry, order),
          reviewAt: entry.decision === waitForTradePrice ? entry.nextCheckAt : undefined,
          releaseAt: entry.unlockAt == null ? undefined : entry.unlockAt + serverOffset};
      }),
      collection: trade.collection, exchange: trade.exchange, status: tradeStatus, stage: tradeStage, scan: tradeScan, totals: tradeTotals(),
      evaluations: [...tradeSeen.values()].slice(-30).reverse().map(entry => entry.summary).filter(Boolean),
      orders: recent.map(order => {
        const pokemon = ownedPokemon.get(order.pokemonId) ?? assistantListedPokemon.get(order.pokemonId);
        return {
          ...order,
          icon: order.itemId ? assistantItemIcon(order.itemId) : undefined,
          look: order.pokemonId ? portraitLook(pokemon ?? {}, tradeCatalog) ?? portraitLook(order.visual ?? {}, tradeCatalog) : undefined,
          level: number(pokemon?.level ?? pokemon?.nivel) ?? order.level ?? order.visual?.level,
          score: scoreOf(pokemon) ?? order.score ?? scoreOf(order.visual)
            ?? (pokemon ? pokemonProfile(pokemon, tradeCatalog).score : undefined),
          awaitingReturn: order.phase === 'listed' && Boolean(order.pokemonId)
            && (Boolean(order.returnSignaledAt) || (assistantListingsCheckedAt >= tradeExpiry(order)
              && !assistantListedPokemon.has(order.pokemonId))),
          inInventory: ['selected', 'owned'].includes(order.phase) ? (order.pokemonId
            ? ownedPokemon.has(order.pokemonId) : tradeStock(order.itemId) >= 1) : undefined,
        };
      })};
  }

  function tradeFicha(line) {
    if (!line.ficha) return {};
    const species = tradeCatalog?.scoring.get(number(line.ficha.speciesId));
    const nome = clean(line.ficha.nome ?? species?.nome ?? species?.name);
    const nota = scoreOf(line.ficha) ?? scoreOf(line) ?? pokemonProfile(line.ficha, tradeCatalog).score;
    return {...line.ficha, nome, nota};
  }

  function comparableTradeListing(candidate, other) {
    const level = positiveInteger(other?.level ?? other?.nivel);
    const score = scoreOf(other);
    const targetLevel = positiveInteger(candidate.level ?? candidate.nivel);
    const targetScore = scoreOf(candidate);
    return pokemonMarketSpecies(other ?? {}, {speciesId: number(candidate.speciesId), name: clean(candidate.nome)})
      && Boolean(candidate.shiny) === Boolean(other?.shiny)
      && Number(candidate.potencia) === Number(other?.potencia)
      && level && targetLevel && Math.abs(Math.log(level / targetLevel)) <= Math.log(1.2)
      && score != null && targetScore != null && Math.abs(score - targetScore) <= 0.45
      && Boolean(candidate.tmAoe ?? candidate.tm_aoe) === Boolean(other.tmAoe ?? other.tm_aoe)
      && Boolean(candidate.tmElemental ?? candidate.tm_elemental) === Boolean(other.tmElemental ?? other.tm_elemental)
      && Math.abs(Number(candidate.refinoTotal ?? candidate.refino ?? 0) - Number(other.refinoTotal ?? other.refino ?? 0)) <= 1;
  }

  function tradeNet(price, currency, pokemon) {
    const gross = BigInt(price);
    if (currency === 'gold') return gross - (gross * BigInt(Math.ceil(goldFeePct * 100)) + 9999n) / 10000n;
    if (!pokemon) return gross - (gross * 1500n + 9999n) / 10000n;
    const first = gross < 500n ? gross : 500n;
    const second = gross - first < 4500n ? gross - first : 4500n;
    return gross - (first * 1300n + second * 1000n + (gross - first - second) * 750n + 9999n) / 10000n;
  }

  function paidTradeDaily(order) {
    return order?.paidDaily ?? (order?.listingId ? order.dailyFee ?? 0 : 0);
  }

  function tradeExpiry(order) {
    if (order.expires) return order.expires + serverOffset;
    if (order.pokemonId && order.sentAt) return order.sentAt + (order.days ?? 1) * pokemonMarketDay;
    return Infinity;
  }

  function tradeListingTerms() {
    const {daysMin: days, daysMax, dailyFee} = pokemonMarketRules;
    const fee = days * dailyFee;
    if (days <= daysMax && positiveInteger(fee)) return {days, dailyFee: fee};
  }

  function lowestTradePrice(minimum, maximum, profitable) {
    if (maximum < minimum || !profitable(maximum)) return;
    while (minimum < maximum) {
      const middle = minimum + Math.floor((maximum - minimum) / 2);
      if (profitable(middle)) maximum = middle;
      else minimum = middle + 1;
    }
    return minimum;
  }

  function sameTradeOrder(order, patch) {
    return saveTrade({...trade, orders: trade.orders.map(entry => entry.id === order.id
      ? {...entry, ...patch, phaseChangedAt: patch.phaseChangedAt ?? (patch.phase && patch.phase !== entry.phase ? Date.now() : entry.phaseChangedAt)}
      : entry)});
  }

  function tradeMarketOffer(line, currency) {
    const eligible = line?.tipo === 'item' ? tradeItem(line.itemId)
      : line?.tipo === 'pokemon' && positiveInteger(line.ficha?.id ?? line.pokemonId);
    return eligible && positiveInteger(line.id) && positiveInteger(line.preco)
      && line.moeda === currency && clean(line.vendedor) && clean(line.vendedor) !== trainer.name
      && (!line.estado || line.estado === 'aberto') && !line.ficha?.leilao && !line.leilao && !line.contaBanida
      && (!line.expiraEm || line.expiraEm > Date.now() - serverOffset);
  }

  function nextHeldTradeOffer() {
    let first;
    for (const entry of heldOffers.values()) {
      if (!first || entry.unlockAt < first.unlockAt) first = entry;
    }
    if (first) return {...first, releaseAt: first.unlockAt + serverOffset};
  }

  function tradeOfferUnlock(offer) {
    const explicit = marketTimestamp(offer.compravelEm, Infinity) ?? marketTimestamp(offer.compravelEmMs, Infinity);
    if (explicit != null) return explicit;
    const serverNow = Date.now() - serverOffset;
    const changedAt = marketListingDate({em: offer.editadoEm}, serverNow);
    const createdAt = marketListingDate(offer, serverNow);
    if (changedAt || createdAt) return Math.max(changedAt ?? 0, createdAt ?? 0) + tradePurchaseHold;
  }

  function tradeRate() {
    return trade.exchange || (Date.now() - tradeExchangeAt < 30 * 60_000 ? tradeExchange : undefined);
  }

  function loadTradeRate(receive) {
    tradeExchangeRequestedAt = Date.now();
    tradeReads({t: 'market.itens'}, receive);
  }

  function tradeEvaluationKey(offer) {
    return offer.moeda + ':' + (offer.tipo === 'pokemon' ? 'pokemon:' + (offer.ficha?.id ?? offer.pokemonId)
      : 'item:' + offer.itemId);
  }

  function freshTradeEvaluation(offer) {
    const entry = tradeSeen.get(tradeEvaluationKey(offer));
    if (entry?.at > Date.now() - tradeOfferReview && entry.signature === tradeOfferSignature(offer)) return entry;
  }

  function tradeOfferSignature(offer) {
    return [offer.id, offer.preco, offer.editadoEm, offer.compravelEm ?? offer.compravelEmMs].join(':');
  }

  function saveTradeEvaluation(offer, summary) {
    const key = tradeEvaluationKey(offer);
    tradeSeen.delete(key);
    tradeSeen.set(key, {at: Date.now(), signature: tradeOfferSignature(offer), summary});
    while (tradeSeen.size > 120) tradeSeen.delete(tradeSeen.keys().next().value);
    try { localStorage.setItem(tradeKey() + '.evaluated', JSON.stringify([...tradeSeen])); } catch {}
  }

  function matchesTradeRule(offer) {
    if (offer.tipo === 'item') return trade.marketItems == null || trade.marketItems.includes(offer.itemId);
    const {ficha} = offer;
    return trade.marketPokemon !== false && ficha?.speciesId && ficha.nome && !ficha.desmoralizado
      && positiveInteger(ficha.level ?? ficha.nivel) && positiveInteger(ficha.potencia) && scoreOf(ficha) >= (trade.minimumScore ?? 3.5)
      && matchesTradeName(ficha.nome)
      && (offer.moeda === 'orb' || (!ficha.shiny && !tradeCatalog?.pokemonSoEmGemas?.(ficha)));
  }

  function matchesTradeName(name) {
    const normalize = value => comparableName(value)?.replace(/^shiny\s+/, '');
    return !trade.pokemonNames?.length || trade.pokemonNames.some(value => normalize(value) === normalize(name));
  }

  function queueTradePokemon(lines, search, live = false) {
    if (!trade?.enabled || trade.marketPokemon === false) return 0;
    loadTradeCatalog();
    let added = 0;
    const changed = new Map();
    for (const line of lines) {
      const currency = line?.moeda;
      if (!['gold', 'orb'].includes(currency) || line.tipo !== 'pokemon' || !line.ficha || !tradeMarketOffer(line, currency)) continue;
      const pokemonId = positiveInteger(line.ficha.id ?? line.pokemonId);
      const id = positiveInteger(line.id);
      if (ownedPokemon.has(pokemonId) || trade.orders.some(order => order.id === id
        || (tradeActive.has(order.phase) && order.pokemonId === pokemonId))) continue;
      const offer = {...line, id, ficha: tradeFicha(line), search};
      if (!matchesTradeRule(offer)) continue;
      const signature = tradeOfferSignature(offer);
      const key = tradeEvaluationKey(offer);
      const previous = tradeFeedObserved.get(id);
      const watched = trade.watch?.find(entry => entry.key === key);
      if (live) {
        if (previous?.signature === signature) continue;
        tradeFeedObserved.delete(id);
        tradeFeedObserved.set(id, {signature, price: Number(line.preco)});
        if (tradeFeedObserved.size > 2048) tradeFeedObserved.delete(tradeFeedObserved.keys().next().value);
        if (tradePokemonCandidates.get(id)?.signature !== signature) tradePokemonCandidates.delete(id);
        if (heldOffers.has(id) && tradeOfferSignature(heldOffers.get(id).offer) !== signature) heldOffers.delete(id);
        if (watched && (watched.preco !== line.preco || watched.id !== id || watched.available === false)) {
          changed.set(key, offer);
        }
      }
      const cap = Math.min(wallet?.[currency === 'gold' ? 'coins' : 'gems'] ?? 0, Math.ceil(tradeBuyCap(currency) * 1.25));
      if (waitingForTradePrice(watched) || (line.preco > cap && !changed.has(key)) || heldOffers.has(id) || freshTradeEvaluation(offer)
        || tradePokemonCandidates.get(id)?.signature === signature) continue;
      tradePokemonCandidates.set(id, {offer, signature, live, dropped: previous?.price > Number(line.preco)
        || Number(watched?.preco) > Number(line.preco), expires: Date.now() + 60_000});
      if (tradePokemonCandidates.size > 256) tradePokemonCandidates.delete(tradePokemonCandidates.keys().next().value);
      added++;
    }
    if (changed.size) {
      const watch = trade.watch.map(entry => {
        const offer = changed.get(entry.key);
        return offer ? {...entry, id: offer.id, previousPrice: entry.preco !== offer.preco ? entry.preco : entry.previousPrice,
          preco: offer.preco, available: true, checkedAt: Date.now(), estimate: undefined,
          ...(entry.decision !== waitForTradePrice && {decision: undefined, outcome: undefined}),
          level: number(offer.ficha.level ?? offer.ficha.nivel) ?? entry.level, score: scoreOf(offer.ficha) ?? entry.score} : entry;
      });
      saveTrade({...trade, watch});
    }
    return added;
  }

  function takeTradePokemon() {
    const now = Date.now();
    let next;
    for (const [id, candidate] of tradePokemonCandidates) {
      if (candidate.expires <= now || heldOffers.has(id) || freshTradeEvaluation(candidate.offer)
        || trade.orders.some(order => order.id === id)) {
        tradePokemonCandidates.delete(id);
      } else if (!next || (candidate.dropped && !next.dropped)
        || (candidate.dropped === next.dropped && candidate.live && !next.live)) {
        next = candidate;
      }
    }
    if (!next) return false;
    tradePokemonCandidates.delete(next.offer.id);
    checkTradeOffer(next.offer, next.offer.moeda);
    return true;
  }

  function receiveTradeFeed(packet, request) {
    const lines = packet.linhas ?? packet.anuncios;
    if (!Array.isArray(lines)) return;
    const page = request.search.pagina;
    const ids = new Set(lines.map(line => positiveInteger(line?.id)).filter(Boolean));
    const more = packet.temMais === true || (page + 1) * (packet.porPagina || lines.length) < packet.total;
    const overlap = [...ids].some(id => tradeFeedPrevious.has(id));
    if (!page) {
      tradeFeedPage = tradeFeedPrevious.size && !overlap && more ? 1 : 0;
      if (tradeFeedPage) tradeFeedAnchor = ids;
      else tradeFeedPrevious = ids;
    } else if (overlap || !more || page >= 2) {
      tradeFeedPage = 0;
      tradeFeedPrevious = tradeFeedAnchor ?? ids;
      tradeFeedAnchor = undefined;
    } else {
      tradeFeedPage = page + 1;
    }
    const added = queueTradePokemon(lines, request.search, true);
    tradeScan = {kind: 'Pokémon', page: page + 1, checked: lines.length, candidates: added, queued: tradePokemonCandidates.size, live: true};
    if (added) logTrade('search-pokemon', 'Radar · página ' + (page + 1) + ' · ' + lines.length
      + ' ofertas consultadas · ' + added + ' adicionadas à fila.');
    scheduleAssistant();
    if ((added || tradeDeferred) && !tradeRequest && !trade.orders.some(order => ['buying', 'listing'].includes(order.phase))) {
      scheduleTrade();
    }
  }

  function activeTradeWatch(entry) {
    return entry.expiresAt > Date.now() && (entry.tipo === 'pokemon'
      ? trade.marketPokemon !== false && matchesTradeName(entry.name)
      : trade.marketItems == null || trade.marketItems.includes(entry.itemId));
  }

  function tradeWatchDecision(entry, order) {
    if (order?.confirmedAt || order?.acquired) return {decision: 'Comprar', outcome: 'Compra confirmada'};
    if (order?.draw === 'lost') return {decision: 'Não comprar', outcome: 'Sorteio perdido'};
    if (order?.phase === 'failed') return {decision: 'Não comprar',
      outcome: order.draw === 'rejected' ? 'Compra recusada' : 'Falha no lance'};
    if (order?.draw === 'won') return {decision: 'Comprar', outcome: 'Sorteio ganho · aguardando recibo'};
    if (order?.draw === 'pending') return {decision: 'Comprar', outcome: 'Participando do sorteio'};
    if (order?.phase === 'unverified') return {decision: 'Comprar', outcome: 'Aguardando recibo da compra'};
    if (order?.phase === 'buying') return {decision: 'Comprar', outcome: 'Lance enviado · aguardando resposta'};
    if (entry.available === false) return {decision: 'Não comprar', outcome: 'Oferta fora da vitrine consultada'};
    return {decision: entry.decision, outcome: entry.outcome};
  }

  function waitingForTradePrice(entry) {
    return entry?.decision === waitForTradePrice && entry.nextCheckAt > Date.now();
  }

  function watchTradeOffer(offer, name, ceiling, ask, saleCurrency, {decision, outcome, estimate, available = true} = {}) {
    const now = Date.now();
    const key = tradeEvaluationKey(offer);
    const existing = trade.watch?.find(entry => entry.key === key);
    const unlockAt = tradeOfferUnlock(offer);
    const pending = unlockAt > now - serverOffset;
    if (ceiling == null && !existing && !pending && !decision) return true;
    const watch = (trade.watch ?? []).filter(entry => entry.key !== key && entry.expiresAt > now);
    const {tipo, ficha, itemId, id, moeda, preco} = offer;
    watch.unshift({key, name, tipo, ficha: ficha && {id: positiveInteger(ficha.id ?? offer.pokemonId), speciesId: ficha.speciesId,
      shiny: ficha.shiny, potencia: ficha.potencia, nome: ficha.nome}, itemId, id, moeda, preco, ceiling, ask, saleCurrency,
      decision, outcome, estimate,
      level: ficha ? number(ficha.level ?? ficha.nivel) ?? existing?.level : undefined,
      score: ficha ? scoreOf(ficha) ?? existing?.score : undefined,
      available, unlockAt, previousPrice: existing?.preco !== preco ? existing?.preco : existing?.previousPrice,
      checkedAt: now, nextCheckAt: decision === waitForTradePrice ? now + tradePriceReview
        : ceiling != null || pending ? now + tradeWatchPriceInterval : undefined,
      expiresAt: existing?.expiresAt ?? now + tradeWatchLifetime});
    if (!saveTrade({...trade, watch: watch.filter((entry, index) => index < 40 || entry.decision === waitForTradePrice)})) return false;
    if (pending && (existing?.id !== id || existing?.unlockAt !== unlockAt)) {
      logTrade('offer', name + ' · oferta #' + id + ' por ' + formatTradePrice(preco, moeda)
        + ' · lance liberado às ' + new Date(unlockAt + serverOffset).toLocaleString('pt-BR') + '.');
    }
    return true;
  }

  function checkTradeOffer(offer, currency, existingOrder, recheck = false, allowExchangeLookup = true) {
    if (!trade.enabled || !trainer) return;
    const pokemon = offer.tipo === 'pokemon';
    const watchedOffer = !existingOrder && trade.watch?.find(entry => entry.key === tradeEvaluationKey(offer));
    if (waitingForTradePrice(watchedOffer)) return;
    const listed = existingOrder?.phase === 'listed';
    const selected = existingOrder?.phase === 'selected';
    const owned = existingOrder?.phase === 'owned';
    const name = pokemon ? clean(offer.ficha.nome) : itemCatalogById.get(offer.itemId)?.nome;
    const identity = pokemon ? {pokemonId: positiveInteger(offer.ficha.id ?? offer.pokemonId), visual: tradeVisual(offer.ficha)}
      : {itemId: offer.itemId};
    const costCurrency = existingOrder?.costCurrency ?? existingOrder?.currency ?? currency;
    const cost = existingOrder?.cost ?? positiveInteger(offer.preco);
    if (!existingOrder && (!matchesTradeRule(offer) || !cost)) return;
    const observedUnlock = !existingOrder && tradeOfferUnlock(offer);
    if (observedUnlock > Date.now() - serverOffset) {
      const watched = trade.watch?.find(entry => entry.key === tradeEvaluationKey(offer));
      if ((watched?.id !== offer.id || watched?.unlockAt !== observedUnlock)
        && !watchTradeOffer(offer, name, watched?.ceiling, watched?.ask, watched?.saleCurrency,
          {outcome: 'Aguardando liberação da oferta'})) return;
    }
    const paidInGems = costCurrency === 'orb' && cost > 0;
    const gemsOnly = paidInGems || (pokemon && (offer.ficha.shiny || tradeCatalog?.pokemonSoEmGemas?.(offer.ficha)));
    const firstCurrency = !listed && gemsOnly ? 'orb' : currency;
    const otherCurrency = firstCurrency === 'orb' ? 'gold' : 'orb';
    const rate = tradeRate();
    const terms = !listed && pokemon ? tradeListingTerms() : undefined;
    const dailyFee = terms?.dailyFee ?? 0;
    const totalDaily = paidTradeDaily(existingOrder) + dailyFee;

    function reportAssessment(reason, price) {
      showTradeStage('evaluation', (name ?? existingOrder?.name ?? 'Mercado') + ' · ' + reason);
      if (selected || owned) sameTradeOrder(existingOrder, {evaluation: {price, reason, at: Date.now()}});
    }

    if (pokemon && !listed && !terms) {
      reportAssessment('Duração de anúncio indisponível no Mercado.');
      return;
    }
    if (!rate && firstCurrency === 'orb' && (totalDaily || costCurrency !== firstCurrency)) {
      if (allowExchangeLookup && Date.now() - tradeExchangeRequestedAt > 5 * 60_000) {
        loadTradeRate(() => checkTradeOffer(offer, currency, existingOrder, recheck, false));
        return;
      }
      reportAssessment('Aguardando referência de câmbio para calcular o lucro.');
      return;
    }

    const currencies = !listed && !gemsOnly && rate ? [firstCurrency, otherCurrency] : [firstCurrency];
    const prices = {};
    const profile = pokemon && pokemonProfile(offer.ficha, tradeCatalog, tradeCombat);
    const filters = pokemon ? {busca: name, ...(profile.shiny && {soShiny: 1}), ...(profile.power === 5 && {soP5: 1})}
      : {itemId: offer.itemId};
    const {assessSale, assessPokemonMarket, estimatePokemonPrice} = globalThis.IdleDeckMarketPricing;
    const options = [];
    const ceilings = [];
    let current;
    let currentAt;
    let confirmCurrent;
    let incomplete = false;
    let unavailable = false;
    previewTrade({...identity, name});
    const subject = name + (offer.id > 0 ? ' · oferta #' + offer.id : '');
    showTradeStage('evaluation', (listed ? 'Reavaliando anúncio · ' : existingOrder ? 'Precificando para venda · ' : 'Analisando compra · ')
      + subject + (cost > 0 ? ' · custo de ' + formatTradePrice(cost, costCurrency) : ''));

    function finish() {
      if (!trade.enabled || !trainer) return;
      if (existingOrder && !trade.orders.some(order => order.id === existingOrder.id && order.phase === existingOrder.phase)) return;
      const best = options.reduce((best, option) => !best || option.profit > best.profit ? option : best, undefined);
      const version = pokemon && !existingOrder && tradeFeedObserved.get(positiveInteger(offer.id));
      if (version && version.signature !== tradeOfferSignature(offer)) {
        scheduleTrade();
        return;
      }
      if (!existingOrder && best && current && Date.now() - currentAt > 15_000) {
        return confirmCurrent(confirmed => {
          current = confirmed;
          currentAt = Date.now();
          unavailable = !confirmed;
          finish();
        });
      }
      const evaluatedAt = Date.now();
      const ceiling = ceilings.sort((a, b) => b.price - a.price)[0];
      const verifiedOffer = current && {...offer, ...current, id: positiveInteger(current.id), ficha: offer.ficha};
      const unlockAt = !existingOrder && (tradeOfferUnlock(current ?? offer) ?? tradeOfferUnlock(offer));
      const pending = unlockAt > evaluatedAt - serverOffset;
      const references = Object.values(prices).filter(assessment => assessment.reference);
      const qualityFailure = !existingOrder && references.length && references.every(assessment => assessment.qualityFailure)
        ? prices[currency]?.qualityFailure ?? references[0].qualityFailure : undefined;
      const wait = selected && cost === 0 && Object.values(prices).some(assessment => assessment.tone === 'wait');
      const reason = wait ? 'Aguardando a recuperação do preço para anunciar.'
        : qualityFailure ?? (references.length ? 'O preço de revenda não cobre o retorno líquido exigido.'
          : prices[currency]?.label ?? Object.values(prices)[0]?.label ?? 'Referência de mercado indisponível.');
      const quotes = Object.entries(prices).map(([denomination, assessment]) => assessment.reference
        ? assessment.source + ' de ' + formatTradePrice(assessment.reference, denomination) + ' (' + assessment.label + ')'
        : assessment.label).join(' / ');
      if (quotes) logTrade('quote', subject + ' · ' + quotes + (ceiling ? ' · teto de compra de ' + formatTradePrice(ceiling.price, currency) : ''));
      const watched = !existingOrder && trade.watch?.some(entry => entry.key === tradeEvaluationKey(offer));
      const shouldWatch = !existingOrder && (watched || (!incomplete && !unavailable
        && (pending || ceiling?.price >= Math.ceil(cost / 1.15))));
      const quote = best ?? ceiling;
      function recordWatch(decision, outcome) {
        if (existingOrder || (!shouldWatch && !decision)) return true;
        const estimate = incomplete || unavailable ? undefined : {dailyCoins: dailyFee};
        const historyCurrency = quote?.currency ?? (prices[currency]?.reference ? currency
          : Object.keys(prices).find(currency => prices[currency]?.reference));
        const history = prices[historyCurrency];
        if (estimate && history?.reference) {
          estimate.history = {average: history.reference, currency: historyCurrency, days: history.days,
            sales: history.sales, units: history.volume, confidence: history.confidence};
        }
        if (!incomplete && !unavailable && quote) {
          const net = tradeNet(quote.ask, quote.currency, pokemon);
          const unit = denomination => BigInt(denomination === 'orb' ? rate ?? 1 : 1);
          const profitCurrency = currency === 'orb' && quote.currency === 'orb' && !dailyFee ? 'orb' : 'gold';
          const profit = profitCurrency === 'orb' ? net - BigInt(cost)
            : net * unit(quote.currency) - BigInt(cost) * unit(currency) - BigInt(dailyFee);
          estimate.profit = Number(profit);
          estimate.profitCurrency = profitCurrency;
          estimate.resalePrice = quote.ask;
          estimate.resaleCurrency = quote.currency;
        }
        return watchTradeOffer(verifiedOffer ?? offer, name, ceiling?.price, quote?.ask, quote?.currency,
          {decision, outcome, estimate, available: !unavailable});
      }
      if (!existingOrder && !incomplete) {
        saveTradeEvaluation(offer, {id: offer.id, ...identity, name, phase: 'evaluated',
          timestamp: evaluatedAt, currency: best?.currency ?? currency, evaluation: {at: evaluatedAt,
            price: best?.ask, reason: unavailable ? 'A oferta mudou ou saiu da vitrine.' : best ? best.reason : reason}});
        scheduleAssistant();
      }
      if (!recheck && !existingOrder && !tradeRequest && !tradeDeferred) {
        scheduleTrade(Math.max(0, Math.min(tradePokemonCandidates.size ? 150 : 5000,
          (nextHeldTradeOffer()?.releaseAt ?? Infinity) - Date.now())));
      }
      if (!best || unavailable) {
        const priceTooHigh = !existingOrder && pokemon && !incomplete && !unavailable && ceiling?.price < cost;
        if (!recordWatch(incomplete ? undefined : priceTooHigh ? waitForTradePrice : 'Não comprar',
          incomplete ? 'Aguardando dados do Mercado' : reason)) return;
        if ((selected || owned) && !incomplete) sameTradeOrder(existingOrder, {
          nextReviewAt: evaluatedAt + (pokemon ? tradePokemonReview : tradeWatchInterval)});
        reportAssessment(incomplete ? 'Consulta incompleta. Aguardando dados do Mercado.'
          : unavailable ? 'A oferta mudou ou saiu da vitrine.'
          : reason);
        return;
      }
      const {ask, currency: saleCurrency, marginPct} = best;
      if (listed) {
        const tracked = trade.orders.find(entry => entry.id === existingOrder.id);
        const mine = assistantListings?.items.find(line => line.id === existingOrder.listingId);
        if (tracked?.phase !== 'listed' || tracked.returnSignaledAt || tradeExpiry(tracked) <= Date.now()
          || mine?.price !== offer.preco || mine.currency !== saleCurrency
          || ask === mine.price || Math.max(mine.editableAt, marketLock('edit:' + mine.id)) > Date.now()) return;
        if (tradeProtection?.anuncio) return stopTradeForSecurity();
        const nextReviewAt = Date.now() + (pokemon ? tradePokemonReview : marketWait);
        if (!sameTradeOrder(tracked, {nextReviewAt, proposedPrice: ask})) return;
        if (tradeSend({t: 'market.editar', id: mine.id, preco: ask, moeda: saleCurrency})) {
          lockMarket('edit:' + mine.id, Date.now() + marketWait);
          marketChanges.set('marketEditado', {id: mine.id, asset: mine, expires: Date.now() + 30_000});
          showTradeStage('edit', subject + ' · alteração enviada de ' + formatTradePrice(mine.price, saleCurrency)
            + ' para ' + formatTradePrice(ask, saleCurrency) + '.');
          refreshAssistantListings();
        }
        return;
      }
      const valuation = {currency: saleCurrency, costCurrency, ask, dailyFee, days: terms?.days, fee: goldFeePct};
      if (selected || owned) {
        const tracked = trade.orders.find(entry => entry.id === existingOrder.id);
        if (tracked?.phase === existingOrder.phase && sameTradeOrder(tracked, {...valuation, phase: 'owned',
          nextReviewAt: evaluatedAt + (pokemon ? tradePokemonReview : tradeWatchInterval), evaluation: {price: ask, at: evaluatedAt}})) {
          showTradeStage('preparing', subject + ' · revenda calculada em ' + formatTradePrice(ask, saleCurrency) + '.');
          scheduleTrade(1500);
        }
        return;
      }
      if (!tradeMarketOffer(current, currency)) {
        recordWatch(undefined, 'Oferta ainda não confirmada');
        return;
      }
      if (tradeProtection?.compra || snipeEntry(offer.id)
        || snipe?.log.some(entry => entry.status === 'attempt' || entry.status === 'draw')
        || trade.orders.some(entry => entry.phase === 'buying' || entry.phase === 'listing')) {
        recordWatch(undefined, tradeProtection?.compra ? 'Aguardando confirmação de segurança' : 'Aguardando outra operação');
        return;
      }
      if (pending) {
        if (!recordWatch(undefined, 'Aguardando liberação da oferta')) return;
        const releaseAt = unlockAt + serverOffset;
        heldOffers.set(verifiedOffer.id, {offer: verifiedOffer, currency, unlockAt});
        showTradeStage('offer', name + ' · compra liberada às ' + new Date(releaseAt).toLocaleTimeString('pt-BR'));
        scheduleTrade(Math.max(0, Math.min(nextHeldTradeOffer().releaseAt - Date.now(), 24_000)));
        return;
      }
      const goldNeeded = BigInt(dailyFee) + (currency === 'gold' ? BigInt(cost) : 0n);
      const balances = [['gold', goldNeeded, wallet?.coins ?? 0], ['orb', currency === 'orb' ? cost : 0, wallet?.gems ?? 0]];
      const shortfall = balances.filter(([, needed, balance]) => needed > balance);
      if (shortfall.length) {
        if (!recordWatch('Não comprar', 'Saldo insuficiente')) return;
        const details = shortfall.map(([denomination, needed, balance]) => formatTradePrice(needed, denomination)
          + ' necessários, ' + formatTradePrice(balance, denomination) + ' disponíveis').join(' · ');
        showTradeStage('funds', subject + ' · lance bloqueado por saldo insuficiente · ' + details + '.');
        return;
      }
      if (!tradeHasCapacity() || cost > tradeBuyCap(currency) || goldNeeded > availableBudget('gold')) {
        const aboveCap = pokemon && cost > tradeBuyCap(currency);
        if (!recordWatch(aboveCap ? waitForTradePrice : 'Não comprar',
          aboveCap ? 'Preço acima do teto de compra' : 'Limite de compra ou de operações')) return;
        showTradeStage('funds', subject + ' · lance bloqueado pelo limite de compra ou de operações ativas.');
        return;
      }
      const order = {id: positiveInteger(current.id), ...identity, ...valuation, name, cost, timestamp: Date.now(), phase: 'buying',
        evaluation: {price: ask, at: evaluatedAt, reason: best.reason}};
      if ((pokemon && ownedPokemon.has(order.pokemonId)) || trade.orders.some(entry => entry.id === order.id
        || (assetKey(order) === assetKey(entry) && tradeActive.has(entry.phase)))) return;
      if (!recordWatch('Comprar', 'Preparando lance')) return;
      if (!saveTrade({...trade, orders: [order, ...trade.orders]})) return;
      rememberPurchase({t: 'market.comprar', id: order.id, qtd: 1, preco: cost, moeda: currency});
      if (!tradeSend({t: 'market.comprar', id: order.id, qtd: 1, preco: cost, moeda: currency, sorteioUi: 1})) {
        sameTradeOrder(order, {phase: 'failed'});
        showTradeStage('failed', subject + ' · falha ao enviar o lance ao Mercado.');
      } else {
        showTradeStage('draw', subject + ' · lance enviado por ' + formatTradePrice(cost, currency)
          + ' · revenda estimada em ' + formatTradePrice(ask, saleCurrency) + ' · margem líquida estimada de '
          + tradeNumbers.format(marginPct) + '%.');
      }
      scheduleTrade(12_000);
    }

    function assess(index) {
      if (index >= currencies.length) return finish();
      const saleCurrency = currencies[index];
      const next = () => assess(index + 1);
      const minimum = pokemon ? (saleCurrency === 'gold' ? pokemonMarketRules.goldMinimum : pokemonMarketRules.orbMinimum) : 1;
      const exchange = rate ?? 1;
      if (!rate && (saleCurrency !== costCurrency || (saleCurrency === 'orb' && totalDaily))) return next();
      const unit = denomination => BigInt(denomination === 'orb' ? exchange : 1);
      const investment = BigInt(cost) * unit(costCurrency);
      const gain = price => tradeNet(price, saleCurrency, pokemon) * unit(saleCurrency) - BigInt(totalDaily);
      const margin = pokemon ? trade.pokemonMargin ?? 23 : trade.itemMargin ?? 32;
      const profitable = price => gain(price) > 0n && gain(price) * 100n >= investment * BigInt(100 + margin);
      function compareListings(assessment, rows) {
        const fair = assessment?.reference && Math.floor(assessment.reference);
        const verify = !existingOrder && saleCurrency === currency;
        if (!fair && !(verify && currencies.length > 1)) return next();
        const query = pokemon ? {t: 'market.listar', pagina: 0, tipo: 'pokemon', ordem: 'menor_preco',
          especieId: offer.ficha.speciesId, soShiny: Boolean(offer.ficha.shiny), soP5: offer.ficha.potencia === 5}
          : {t: 'market.item', itemId: offer.itemId};
        const message = {...query, moeda: saleCurrency};
        const matchesOffer = line => positiveInteger(line.id) === positiveInteger(offer.id)
          && positiveInteger(line.preco) === cost
          && (pokemon ? positiveInteger(line.ficha?.id ?? line.pokemonId) === identity.pokemonId : line.itemId === offer.itemId);
        const findCurrent = lines => lines?.find(line => tradeMarketOffer(line, currency) && matchesOffer(line));
        function verifyWith(query, receive) {
          tradeReads(query, packet => {
            incomplete ||= !Array.isArray(packet.linhas);
            receive(Array.isArray(packet.linhas) ? findCurrent(packet.linhas) : undefined);
          });
        }
        function comparePage(live) {
          if (!Array.isArray(live.linhas) && (verify || existingOrder)) {
            incomplete = true;
            return next();
          }
          const listings = (Array.isArray(live.linhas) ? live.linhas : [])
            .filter(line => tradeMarketOffer(line, saleCurrency) && line.tipo === offer.tipo);
          function quote() {
            if (!fair || assessment.qualityFailure) return next();
            let ask = existingOrder ? fair : assessment.purchasePrice ?? fair;
            if (existingOrder) {
              const competitors = listings.filter(line => Number(line.id) !== Number(offer.id)
                || (!pokemon && Number(line.qtd) > 1));
              const comparable = competitors.filter(line => pokemon ? comparableTradeListing(offer.ficha, tradeFicha(line))
                : line.itemId === offer.itemId);
              const lowest = Math.min(Infinity, ...comparable.map(line => Number(line.preco)));
              let competitive = lowest;
              if (pokemon && competitors.length) {
                const active = competitors.map(line => ({...pokemonProfile(tradeFicha(line), tradeCatalog, tradeCombat),
                  currency: saleCurrency, price: Number(line.preco), listedAt: marketListingDate(line, Date.now() - serverOffset)}));
                const market = assessPokemonMarket(estimatePokemonPrice(profile, rows, saleCurrency, {
                  listings: active, minimum, minimumScore: 0,
                }));
                competitive = Math.min(competitive, market.competitive ?? Infinity);
                prices[saleCurrency] = {...assessment, ...market, reference: assessment.reference};
              } else if (!pokemon && Number.isFinite(lowest)) {
                const market = assessSale({lowest, average: assessment.reference, volume: assessment.volume}, Date.now(), Date.now());
                prices[saleCurrency] = {...assessment, ...market, reference: assessment.reference};
              }
              if (selected && cost === 0 && prices[saleCurrency].tone === 'wait') return next();
              ask = Math.min(fair, competitive - 1);
            }
            if (!existingOrder && ask >= minimum && gain(ask) > 0n) {
              const ceiling = gain(ask) * 100n / (unit(costCurrency) * BigInt(100 + margin));
              ceilings.push({price: Number(ceiling > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : ceiling),
                ask, currency: saleCurrency});
            }
            if (listed && pokemon) ask = lowestTradePrice(Math.max(minimum, ask), offer.preco - 1, profitable);
            if (positiveInteger(ask) && ask >= minimum && profitable(ask)) {
              const profit = gain(ask) - investment;
              const marginPct = investment ? Number(profit * 1000n / investment) / 10 : undefined;
              options.push({ask, currency: saleCurrency, profit, marginPct, reason: assessment.opportunityReason});
            }
            next();
          }
          if (!verify) return quote();
          current = findCurrent(listings);
          currentAt = Date.now();
          confirmCurrent = receive => verifyWith(message, receive);
          if (current) return quote();
          const fallback = offer.search?.ordem === 'recentes' ? offer.search : {...message, ordem: 'recentes'};
          if (!pokemon) {
            unavailable = true;
            return finish();
          }
          confirmCurrent = receive => verifyWith(fallback, receive);
          confirmCurrent(confirmed => {
            current = confirmed;
            currentAt = Date.now();
            if (!current) {
              unavailable = !incomplete;
              return finish();
            }
            quote();
          });
        }
        const key = JSON.stringify(message);
        const cached = tradeListingsCache.get(key);
        if (!verify && !recheck && cached?.expires > Date.now()) {
          comparePage(cached.packet);
        } else {
          tradeReads(message, packet => {
            if (Array.isArray(packet.linhas)) {
              if (tradeListingsCache.size >= 80) tradeListingsCache.delete(tradeListingsCache.keys().next().value);
              tradeListingsCache.set(key, {packet, expires: Date.now() + 15_000});
            }
            comparePage(packet);
          });
        }
      }
      const sold = new Map();
      let quoteRequested = false;
      const cutoff = Date.now() - 90 * pokemonMarketDay;
      const minimumSales = pokemon ? 2 : 3;
      const liquidPokemonSales = 5;
      function receiveSales(packet, page) {
        if (!Array.isArray(packet.linhas)) {
          incomplete = true;
          packet = {linhas: []};
        }
        for (const line of packet.linhas) {
          const values = listingValues(line);
          const price = pokemon ? positiveInteger(line.bruto) : values.unitPrice
            ?? (values.quantity && values.price ? values.price / values.quantity : undefined);
          const time = marketTimestamp(line.em);
          const now = Date.now();
          if ((line.moeda ?? 'gold') !== saleCurrency || line.tipo !== offer.tipo || !price || !time
            || time > now || time < cutoff || line.ficha?.leilao || line.leilao || line.contaBanida) continue;
          const key = line.id ?? [time, price, line.ficha?.id ?? values.quantity].join('/');
          if (pokemon) {
            if (!line.ficha || !pokemonMarketSpecies(line.ficha, profile) || Boolean(line.ficha.shiny) !== profile.shiny) continue;
            const ficha = tradeFicha(line);
            ficha.nota = scoreOf(line) ?? ficha.nota;
            const comparable = pokemonProfile(ficha, tradeCatalog, tradeCombat);
            if (!Number.isFinite(comparable.score) || !positiveInteger(comparable.level)
              || (profile.power != null && comparable.power != null && (profile.power === 5) !== (comparable.power === 5))) continue;
            sold.set(key, {...comparable, price, time, currency: saleCurrency, sameSpecies: true});
          } else {
            const id = line.itemId ?? line.ficha?.itemId;
            const description = comparableName(clean(line.descricao));
            if (id != null ? Number(id) === offer.itemId : description === comparableName(name)) {
              const quantity = values.quantity ?? 1;
              sold.set(key, {unitPrice: price, quantity, total: values.price ?? price * quantity, time});
            }
          }
        }
        const rows = [...sold.values()];
        const now = Date.now();
        const more = packet.temMais === true || (page + 1) * (packet.porPagina || 24) < packet.total;
        const recent = rows.filter(row => row.time >= now - 7 * pokemonMarketDay);
        const stillFindingRecent = pokemon && recent.length < liquidPokemonSales
          && packet.linhas.some(line => marketTimestamp(line.em) >= now - 7 * pokemonMarketDay);
        if ((recent.length < minimumSales || stillFindingRecent) && more && page < (pokemon ? 9 : 4)
          && (!packet.linhas.length || packet.linhas.some(line => marketTimestamp(line.em) >= cutoff))) return readHistory(page + 1);
        const cached = tradeItemQuotes;
        const quote = !pokemon && now - (cached?.time ?? 0) <= 60 * 60_000
          ? itemMarketQuote(cached.summary, cached.averages, offer.itemId, saleCurrency) : undefined;
        const sample = recent.length >= minimumSales ? recent : rows;
        const days = sample === recent ? 7 : 90;
        let assessment = {label: pokemon ? 'Poucas vendas da mesma espécie em 90 dias' : 'Poucas vendas do mesmo item em 90 dias'};
        if (!pokemon && days === 90 && quote?.average && quote.volume >= 7) {
          assessment = {reference: quote.average, volume: quote.volume, label: tradeNumbers.format(quote.volume) + ' un. vendidas',
            source: 'Média por unidade do Mercado em 7 dias', days: 7};
        } else if (sample.length >= minimumSales) {
          if (pokemon) {
            const model = estimatePokemonPrice(profile, sample, saleCurrency, {now, minimum, minimumScore: 0});
            const matched = model.rows.filter(row => row.sameSpecies && row.compatible);
            if (matched.length >= minimumSales) {
              const mean = value => matched.reduce((sum, row) => sum + value(row), 0) / matched.length;
              const reference = Math.min(Number.MAX_SAFE_INTEGER, Math.round(mean(row => Math.exp(row.adjusted))));
              const score = mean(row => row.score);
              const level = mean(row => row.level);
              const display = value => value.toLocaleString('pt-BR', {maximumFractionDigits: 3});
              const qualityFailure = !existingOrder ? [
                profile.score + 1e-9 < score && 'Nota ' + display(profile.score) + ' abaixo da média ' + display(score),
                profile.level < level && 'Nível ' + display(profile.level) + ' abaixo da média ' + display(level),
              ].filter(Boolean).join(' · ') : undefined;
              const conservative = Math.min(reference, model.lower ?? reference);
              const liquidOpportunity = qualityFailure && days === 7 && model.soldCount >= liquidPokemonSales
                && model.confidence !== 'Baixa' && conservative >= minimum && profitable(conservative);
              const purchasePrice = liquidOpportunity || days === 90 ? conservative : Math.min(reference, model.suggested ?? reference);
              assessment = {reference, purchasePrice, days, sales: matched.length, confidence: model.confidence,
                source: 'Média ajustada da mesma espécie em ' + days + ' dias',
                label: matched.length + ' vendas · nota média ' + display(score) + ' · nível médio ' + display(level),
                qualityFailure: liquidOpportunity ? undefined : qualityFailure,
                opportunityReason: liquidOpportunity ? 'Margem estimada preservada no cenário conservador com ' + model.soldCount
                  + ' vendas comparáveis em 7 dias.' : undefined};
            }
          } else {
            const volume = sample.reduce((sum, row) => sum + row.quantity, 0);
            const reference = sample.reduce((sum, row) => sum + row.total, 0) / volume;
            const unitPrices = sample.map(row => row.unitPrice).sort((a, b) => a - b);
            const central = (unitPrices[Math.floor((unitPrices.length - 1) / 2)] + unitPrices[Math.floor(unitPrices.length / 2)]) / 2;
            const purchasePrice = Math.floor(Math.min(reference, central));
            assessment = {reference, volume, source: 'Média por unidade do mesmo item em ' + days + ' dias',
              label: sample.length + ' vendas', purchasePrice, days, sales: sample.length};
          }
        }
        if (!pokemon && !assessment.reference && !quoteRequested && existingOrder && (!cached || now - cached.time > 60 * 60_000)) {
          quoteRequested = true;
          return tradeReads({t: 'market.itens'}, () => receiveSales({linhas: []}, page));
        }
        prices[saleCurrency] = assessment;
        compareListings(assessment, rows);
      }
      function readHistory(page) {
        tradeSales({t: 'market.historicoGlobal', pagina: page, tipo: offer.tipo, moeda: saleCurrency, ...filters},
          packet => receiveSales(packet, page));
      }
      readHistory(0);
    }

    if (Number.isFinite(goldFeePct)) assess(0);
  }

  function checkTradeWatch(entry) {
    const now = Date.now();
    const search = entry.tipo === 'pokemon' ? {t: 'market.listar', tipo: 'pokemon', moeda: entry.moeda, pagina: 0,
      especieId: entry.ficha.speciesId, soShiny: Boolean(entry.ficha.shiny), soP5: Number(entry.ficha.potencia) === 5, ordem: 'menor_preco'}
      : {t: 'market.item', itemId: entry.itemId, moeda: entry.moeda};
    tradeWatchAt = now;
    showTradeStage('evaluation', 'Acompanhando preço de ' + entry.name + '.');
    tradeReads(search, packet => {
      const offers = packet.linhas?.filter(line => tradeMarketOffer(line, entry.moeda) && line.tipo === entry.tipo
        && (entry.tipo === 'pokemon' ? Number(line.ficha?.id ?? line.pokemonId) === entry.ficha.id : line.itemId === entry.itemId));
      const line = offers?.sort((a, b) => a.preco - b.preco)[0];
      const watch = trade.watch.map(current => current.key === entry.key ? {...current, nextCheckAt: now + tradeWatchPriceInterval,
        ...(offers && {checkedAt: Date.now(), available: Boolean(line), id: line?.id ?? current.id, preco: line?.preco ?? current.preco,
          unlockAt: line && tradeOfferUnlock(line),
          ...(line && {level: number(line.ficha?.level ?? line.ficha?.nivel) ?? current.level,
            score: scoreOf(line.ficha) ?? scoreOf(line) ?? current.score}),
          ...(line && current.decision === waitForTradePrice && {decision: undefined, outcome: 'Reavaliando a oferta'}),
          ...(line && (line.id !== current.id || line.preco !== current.preco)
            && {estimate: undefined}),
          previousPrice: line && line.preco !== current.preco ? current.preco : current.previousPrice})} : current);
      if (!saveTrade({...trade, watch})) return;
      if (line && line.preco !== entry.preco) logTrade('quote', entry.name + ' · preço alterado de '
        + formatTradePrice(entry.preco, entry.moeda) + ' para ' + formatTradePrice(line.preco, entry.moeda) + '.');
      if (offers && !line && entry.available !== false) logTrade('evaluation', entry.name + ' · oferta #' + entry.id + ' fora da vitrine consultada.');
      if (line && !heldOffers.has(line.id)) {
        const offer = {...line, ficha: line.tipo === 'pokemon' ? tradeFicha(line) : line.ficha, search};
        if (!freshTradeEvaluation(offer)) return checkTradeOffer(offer, entry.moeda);
      }
      scheduleTrade(1500);
    });
  }

  function runTrade() {
    if (!trainer || !trade?.enabled || gameSocket?.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    if (now < tradeBackoffUntil) return scheduleTrade(tradeBackoffUntil - now);
    if (tradeRequest?.expires > now) {
      scheduleTrade(tradeRequest.expires - now);
      return;
    }
    const expired = tradeRequest;
    tradeRequest = undefined;
    scheduleTrade(24_000);
    if (expired) {
      expired.receive({});
      if (tradeRequest || tradeDeferred) return;
    }
    const pending = trade.orders.find(entry => ['buying', 'listing'].includes(entry.phase));
    const terms = tradeListingTerms();
    const ownsAsset = entry => entry.pokemonId ? canTradePokemon(ownedPokemon.get(entry.pokemonId), true) : tradeStock(entry.itemId) >= 1;
    const stale = entry => !entry.ask || (entry.currency === 'gold' && goldFeePct !== entry.fee)
      || (entry.pokemonId && ((entry.days ?? 1) !== terms?.days || entry.dailyFee !== terms?.dailyFee
        || (entry.evaluation?.at ?? entry.timestamp) <= now - tradePokemonReview));
    const ready = trade.orders.find(entry => entry.phase === 'owned' && !stale(entry) && assistantListings
      && ownsAsset(entry) && (!entry.dailyFee || wallet?.coins >= entry.dailyFee)
      && assistantListings.count < 20 && (!entry.itemId || assistantListings.count <= assistantListings.items.length)
      && Math.max(entry.readyAt ?? entry.timestamp + marketWait, marketLock(assetKey(entry))) <= now);
    const reviewing = trade.orders.find(entry => entry.phase === 'listed' && now >= (entry.nextReviewAt ?? 0));
    const order = pending ?? ready ?? reviewing;
    if (order) previewTrade({...order, visual: order.visual ?? ownedPokemon.get(order.pokemonId)});
    if (order?.phase === 'buying' || order?.phase === 'listing') {
      if (order.phase === 'listing') refreshAssistantListings();
      else requestMarketHistory('purchases');
      if (now - (order.sentAt ?? order.timestamp) > 90_000) {
        if (order.phase === 'buying') sameTradeOrder(order, {phase: 'unverified'});
        showTradeStage(order.phase === 'buying' ? 'draw' : 'listing', order.name
          + (order.phase === 'buying' ? ' · aguardando o recibo da oferta #' + order.id + '.' : ' · anúncio ainda sem confirmação do Mercado.'));
      }
      return;
    }
    if (trade.orders.some(entry => entry.phase === 'unverified') && now - tradeLastReceiptCheck >= 60_000) {
      tradeLastReceiptCheck = now;
      requestMarketHistory('purchases');
    }
    if (order?.phase === 'owned') {
      if (tradeProtection?.anuncio) return stopTradeForSecurity(order);
      showTradeStage('listing', order.name + ' · enviando anúncio por ' + formatTradePrice(order.ask, order.currency)
        + (order.days ? ' por ' + order.days + (order.days === 1 ? ' dia' : ' dias') : '') + '.');
      const existing = order.itemId ? assistantListings.items.filter(line => line.itemId === order.itemId).map(line => line.id) : undefined;
      if (!sameTradeOrder(order, {phase: 'listing', existing, sentAt: Date.now()})) return;
      if (!tradeSend({t: 'market.criar', tipo: order.itemId ? 'item' : 'pokemon', itemId: order.itemId, pokemonId: order.pokemonId,
        casaId: null, bicicletaId: null, qtd: 1, preco: order.ask, moeda: order.currency, dias: order.itemId ? null : (order.days ?? 1)})) {
        sameTradeOrder(order, {phase: 'owned'});
        showTradeStage('failed', order.name + ' · falha ao enviar o anúncio ao Mercado.');
      }
      return;
    }
    const heldOffer = nextHeldTradeOffer();
    if (tradeDeferred?.scan && (heldOffer?.releaseAt ?? Infinity) <= now + tradeScanInterval) {
      if (heldOffer.releaseAt > now) return scheduleTrade(heldOffer.releaseAt - now);
      tradeDeferred = undefined;
    }
    if (tradeDeferred) {
      const {message, receive, scan} = tradeDeferred;
      tradeDeferred = undefined;
      tradeReads(message, receive, scan);
      return;
    }
    if (order?.phase === 'listed' && now - assistantListingRequest >= 5000) {
      refreshAssistantListings();
      scheduleTrade(4000);
      return;
    }
    if (!assistantListings && trade.orders.some(entry => entry.phase === 'owned')) refreshAssistantListings();
    const waiting = trade.orders.filter(entry => entry.phase === 'owned' && entry.ask)
      .map(entry => Math.max(entry.readyAt ?? entry.timestamp + marketWait, marketLock(assetKey(entry)))).filter(end => end > now);
    if (heldOffer?.releaseAt > now) waiting.push(heldOffer.releaseAt);
    if (waiting.length) scheduleTrade(Math.min(24_000, Math.min(...waiting) - now));
    const selectedOrder = trade.orders.find(entry => (entry.phase === 'selected' || (entry.phase === 'owned' && stale(entry)))
      && now >= (entry.nextReviewAt ?? 0) && ownsAsset(entry));
    const scanning = (trade.marketPokemon !== false || trade.marketItems?.length) && ['gold', 'orb'].some(availableBudget)
      && tradeHasCapacity();
    if (selectedOrder && (tradeSelectionTurn || !scanning) && !marketListingRequest && !(heldOffer?.releaseAt <= now)) {
      tradeSelectionTurn = false;
      const pokemon = ownedPokemon.get(selectedOrder.pokemonId);
      if (!sameTradeOrder(selectedOrder, {ask: undefined, nextReviewAt: now + tradeWatchInterval})) return;
      if (pokemon || selectedOrder.itemId) {
        loadTradeCatalog();
        const ficha = pokemon && tradeFicha({ficha: pokemon});
        if (!pokemon || (scoreOf(ficha) != null && ficha.speciesId && clean(ficha.nome))) {
          const gemsOnly = pokemon && (ficha.shiny || tradeCatalog?.pokemonSoEmGemas?.(ficha));
          checkTradeOffer({tipo: pokemon ? 'pokemon' : 'item', ficha, itemId: selectedOrder.itemId},
            gemsOnly && !selectedOrder.cost ? 'orb' : selectedOrder.currency, selectedOrder);
          return;
        }
        sameTradeOrder(selectedOrder, {evaluation: {reason: 'Aguardando os dados do Pokémon para comparar preços.', at: now}});
      }
    }
    if (trade.marketPokemon === false && !trade.marketItems?.length) return;
    if (tradeProtection?.compra) return stopTradeForSecurity();
    if (marketListingRequest) {
      scheduleTrade(4000);
      return;
    }
    if (heldOffer && now >= heldOffer.releaseAt) {
      const {offer, currency} = heldOffer;
      heldOffers.delete(offer.id);
      logTrade('offer', 'Oferta #' + offer.id + ' · horário de liberação atingido · reconfirmando preço e condições do lance.');
      checkTradeOffer(offer, currency, undefined, true);
      return;
    }
    if (waiting.some(deadline => deadline - now <= 8000)) return;
    const watched = now - tradeWatchAt >= 12_000 && (trade.watch ?? []).filter(entry => activeTradeWatch(entry)
      && entry.nextCheckAt <= now && !heldOffers.has(entry.id)
      && !trade.orders.some(order => tradeActive.has(order.phase)
        && (entry.tipo === 'pokemon' ? order.pokemonId === entry.ficha.id : order.itemId === entry.itemId)))
      .sort((a, b) => Number(b.decision === waitForTradePrice) - Number(a.decision === waitForTradePrice)
        || a.nextCheckAt - b.nextCheckAt)[0];
    if (watched?.decision === waitForTradePrice) return checkTradeWatch(watched);
    if (tradeHasCapacity() && takeTradePokemon()) return;
    if (watched) return checkTradeWatch(watched);
    if (!tradeHasCapacity()) return;
    if (tradeCandidates.length) {
      tradeCandidates.shift()();
      return;
    }
    const currencies = ['gold', 'orb'].filter(currency => availableBudget(currency) > 0);
    if (!currencies.length) return;
    tradeSelectionTurn = true;
    if (!tradeRate() && tradeCycle >= 2 && itemCatalogById.size && trade.marketItems?.length === 0
      && now - tradeExchangeRequestedAt > 5 * 60_000) {
      loadTradeRate(() => scheduleTrade(1000));
      return;
    }
    loadTradeCatalog();
    const cycle = tradeCycle++;
    const currency = currencies[cycle % currencies.length];
    const cap = Math.min(wallet?.[currency === 'gold' ? 'coins' : 'gems'] ?? 0,
      Math.ceil(tradeBuyCap(currency) * 1.25));
    tradePreview = undefined;
    const currencyLabel = currency === 'gold' ? 'Coins' : 'Gemas';
    if (trade.marketItems?.length !== 0 && itemCatalogById.size
      && (trade.marketPokemon === false || Math.floor(cycle / currencies.length) % 2)) {
      showTradeStage('search-items', 'Consultando itens da vitrine em ' + currencyLabel + '.');
      tradeReads({t: 'market.itens'}, packet => {
        const summaries = Object.entries(packet.resumo ?? {});
        const choices = summaries.map(([id, row]) => {
          const price = row[currency === 'gold' ? 'minGold' : 'minOrb'];
          const average = packet.medias?.[id]?.[currency];
          return {id: Number(id), price, ratio: (average?.media ?? 0) / price, volume: average?.unidades ?? 0};
        }).filter(item => tradeItem(item.id) && (!trade.marketItems || trade.marketItems.includes(item.id))
          && positiveInteger(item.price) && item.price <= cap
          && ((tradeItemSeen.get(currency + ':' + item.id)?.at ?? 0) < Date.now() - tradeWatchInterval
            || tradeItemSeen.get(currency + ':' + item.id)?.price !== item.price))
          .sort((a, b) => b.ratio - a.ratio || b.volume - a.volume);
        tradeScan = {kind: 'itens', checked: summaries.length, candidates: choices.length};
        logTrade('search-items', currencyLabel + ' · ' + summaries.length + ' itens consultados · '
          + choices.length + ' candidatos dentro do orçamento.');
        scheduleAssistant();
        if (!choices.length) return;
        tradeCandidates = choices.slice(0, 2).map(({id: itemId, price}) => () => {
          tradeItemSeen.set(currency + ':' + itemId, {at: Date.now(), price});
          if (tradeItemSeen.size > 100) tradeItemSeen.delete(tradeItemSeen.keys().next().value);
          tradeReads({t: 'market.item', moeda: currency, itemId}, page => {
            const offer = (page.linhas ?? []).filter(line => line.itemId === itemId && tradeMarketOffer(line, currency)
              && line.preco <= cap).sort((a, b) => a.preco - b.preco)[0];
            if (offer && !freshTradeEvaluation(offer)) checkTradeOffer(offer, currency);
          });
        });
        tradeCandidates.shift()?.();
      }, true);
      return;
    }
    if (trade.marketPokemon === false) return;
    showTradeStage('search-pokemon', 'Consultando Pokémon da vitrine em ' + currencyLabel + '.');
    const searchIndex = tradePages.get(currency) ?? 0;
    const names = trade.pokemonNames ?? [];
    const name = names.length ? names[searchIndex % names.length] : undefined;
    const scope = currency + ':' + (name ?? '');
    const lastPage = tradeLastPages.get(scope) ?? 2;
    const rotation = Math.floor(searchIndex / (names.length || 1));
    const step = rotation % 5;
    const middle = lastPage > 1 ? 1 + ((Math.ceil(lastPage / 2) - 1 + Math.floor(rotation / 5)) % (lastPage - 1)) : lastPage;
    const page = [0, 0, middle, 0, lastPage][step];
    const sort = step === 1 || step === 3 ? 'menor_preco' : 'recentes';
    tradePages.set(currency, searchIndex + 1);
    const search = {t: 'market.listar', tipo: 'pokemon', pagina: page, moeda: currency, ordem: sort,
      ...(name && {busca: name})};
    tradeReads(search, packet => {
      if (!Array.isArray(packet.linhas)) return;
      const total = positiveInteger(packet.total);
      if (!page && total && packet.linhas.length) tradeLastPages.set(scope, Math.ceil(total / packet.linhas.length) - 1);
      const added = queueTradePokemon(packet.linhas, search);
      tradeScan = {kind: 'Pokémon', page: page + 1, checked: packet.linhas.length, candidates: added, queued: tradePokemonCandidates.size};
      logTrade('search-pokemon', currencyLabel + ' · página ' + (page + 1) + ' · ' + packet.linhas.length
        + ' ofertas consultadas · ' + added + ' adicionadas à fila.');
      scheduleAssistant();
      takeTradePokemon();
    }, true);
  }

  function reconcileTradeReturns() {
    if (!trade || !assistantListingsCheckedAt) return;
    for (const order of trade.orders) {
      if (order.phase !== 'listed' || !order.pokemonId || assistantListedPokemon.has(order.pokemonId)) continue;
      if (assistantListingsCheckedAt < (order.returnSignaledAt ?? tradeExpiry(order))) continue;
      const pokemon = ownedPokemon.get(order.pokemonId);
      if (!pokemon) continue;
      const returnedLocation = pokemonLocation(pokemon) ?? 'Reserva';
      const phase = order.returnReason === 'marketDevolvido' || order.returnReason === 'marketDevolvidoColecao' ? 'returned' : 'expired';
      if (sameTradeOrder(order, {phase, returnedLocation, proposedPrice: undefined})) {
        showTradeStage('returned', order.name + ' · devolução confirmada em ' + returnedLocation + '.');
        scheduleTrade(1500);
      }
    }
  }

  function reconcileTradeListings() {
    if (!trade) return;
    const order = trade.orders.find(entry => entry.phase === 'listing');
    const listing = order && assistantListings?.items.find(line => (order.pokemonId ? line.pokemonId === order.pokemonId
      : line.itemId === order.itemId && !order.existing?.includes(line.id))
      && line.price === order.ask && line.currency === order.currency);
    if (listing && sameTradeOrder(order, {phase: 'listed', listedAt: Date.now(), listingId: listing.id, expires: listing.expires,
      paidDaily: paidTradeDaily(order) + order.dailyFee, returnSignaledAt: undefined, returnReason: undefined,
      nextReviewAt: Math.max(listing.editableAt ?? 0, Date.now() + (order.pokemonId ? tradePokemonReview : marketWait))})) {
      showTradeStage('sale', order.name + ' · anúncio #' + listing.id + ' confirmado por ' + formatTradePrice(listing.price, listing.currency) + '.');
      scheduleTrade(24_000);
    }
    reconcileTradeReturns();
    for (const entry of trade.orders) {
      if (entry.phase === 'listed' && entry.pokemonId && !entry.returnSignaledAt) {
        const expires = assistantListings?.items.find(line => line.id === entry.listingId)?.expires;
        if (expires && expires !== entry.expires) sameTradeOrder(entry, {expires});
      }
      if (entry.phase === 'listed' && Date.now() >= (entry.nextReviewAt ?? 0)
        && !assistantListings?.items.some(line => line.id === entry.listingId)) {
        sameTradeOrder(entry, {nextReviewAt: Date.now() + 5 * 60_000});
        requestMarketHistory('sales');
      }
    }
    const listed = trade.orders.find(entry => entry.phase === 'listed' && !entry.returnSignaledAt && tradeExpiry(entry) > Date.now()
      && assistantListings?.items.some(line =>
      line.id === entry.listingId && (line.price !== entry.ask || Date.now() >= (entry.nextReviewAt ?? 0))));
    if (listed) {
      const mine = assistantListings?.items.find(line => line.id === listed.listingId && line.currency === listed.currency);
      if (!mine) return;
      if (mine.price !== listed.ask || listed.proposedPrice === mine.price) {
        if (sameTradeOrder(listed, {ask: mine.price, proposedPrice: undefined})) {
          logTrade('edit', listed.name + ' · anúncio #' + mine.id + ' confirmado a ' + formatTradePrice(mine.price, mine.currency) + '.');
        }
      }
      if (!trade.enabled || tradeRequest || tradeDeferred || marketListingRequest || Date.now() < Math.max(listed.nextReviewAt ?? 0,
        mine.editableAt ?? 0, marketLock('edit:' + mine.id))) return;
      if (!sameTradeOrder(listed, {nextReviewAt: Date.now() + (listed.pokemonId ? tradePokemonReview : marketWait)})) return;
      const ficha = listed.pokemonId ? assistantListedPokemon.get(listed.pokemonId) : undefined;
      if (listed.pokemonId && !ficha) return;
      checkTradeOffer({tipo: ficha ? 'pokemon' : 'item', ficha, itemId: listed.itemId,
        id: mine.id, preco: mine.price}, listed.currency, listed);
      return;
    }
  }

  function confirmTradePurchase(id, pokemonId, {timestamp = Date.now(), draw = false, evidence = 'event'} = {}) {
    const pending = trade?.orders.filter(tradeConfirmationPending) ?? [];
    const order = pending.find(entry => id === entry.id)
      ?? (pokemonId && pending.find(entry => pokemonId === entry.pokemonId));
    if (order && sameTradeOrder(order, {phase: 'owned', acquired: true, confirmedAt: timestamp, purchaseEvidence: evidence,
      draw: draw || order.draw ? 'won' : undefined, readyAt: timestamp + marketWait})) {
      showTradeStage('bought', order.name + ' · oferta #' + order.id + ' comprada por '
        + formatTradePrice(order.cost, order.costCurrency ?? order.currency) + '.');
      scheduleTrade(1500);
    }
  }

  function reconcileTradeDraw(event) {
    const id = positiveInteger(event.anuncioId ?? event.id);
    const order = trade?.orders.find(entry => entry.id === id
      && (tradeConfirmationPending(entry) || ['owned', 'listing', 'listed', 'sold'].includes(entry.phase)));
    if (!order) return;
    if (event.fase === 'entrou') {
      if (tradeConfirmationPending(order) && !order.draw && sameTradeOrder(order, {draw: 'pending'})) {
        showTradeStage('draw', order.name + ' · participação confirmada no sorteio da oferta #' + id + '.');
      }
      return;
    }
    if (event.fase !== 'fim') return;
    if (event.ok) {
      if (order.draw !== 'won' && sameTradeOrder(order, {draw: 'won'}) && tradeConfirmationPending(order)) {
        showTradeStage('draw', order.name + ' · sorteio da oferta #' + id + ' ganho · aguardando recibo.');
        requestMarketHistory('purchases');
      }
      return;
    }
    if (tradeConfirmationPending(order) && order.draw !== 'won'
      && sameTradeOrder(order, {phase: 'failed', draw: event.perdeu ? 'lost' : 'rejected'})) {
      showTradeStage('failed', order.name + ' · oferta #' + id + (event.perdeu ? ' · sorteio perdido.' : ' · compra recusada pelo Mercado.'));
      scheduleTrade(24_000);
    }
  }

  function confirmTradeSale(id, pokemonId, net, timestamp = Date.now()) {
    const order = trade?.orders.find(entry => entry.phase === 'listed'
      && ((id && id === entry.listingId) || (pokemonId && pokemonId === entry.pokemonId)));
    if (order && sameTradeOrder(order, {phase: 'sold', net: positiveInteger(net), phaseChangedAt: timestamp})) {
      showTradeStage('sold', order.name + ' · venda confirmada no anúncio #' + order.listingId
        + (positiveInteger(net) ? ' · líquido de ' + formatTradePrice(net, order.currency) : '') + '.');
      scheduleTrade(24_000);
    }
  }

  function stopTradeForSecurity(order) {
    resetTradeFeed();
    showTradeStage('paused', 'A confirmação de segurança do PokéIdle exige uma ação pessoal no jogo.');
    saveTrade({...trade, enabled: false, orders: order
      ? trade.orders.map(entry => entry.id === order.id ? {...entry, phase: 'owned'} : entry) : trade.orders});
    scheduleTrade();
  }

  function removeTradePokemon(order) {
    const orders = trade.orders.map(entry => entry === order ? {...entry, phase: 'closed', phaseChangedAt: Date.now(),
      paidDaily: paidTradeDaily(entry), proposedPrice: undefined, removedFromTrade: true} : entry);
    if (!saveTrade({...trade, orders, collection: (trade.collection ?? []).filter(id => id !== order.pokemonId)})) return;
    showTradeStage(trade.enabled ? 'idle' : 'paused', order.name + ' · removido da automação.');
    if (!tradeRequest && !tradeDeferred) scheduleTrade();
  }

  function tradeCommand(command) {
    if (!trade) return;
    if (command.action === 'tradeRemovePokemon') {
      const id = positiveInteger(command.id);
      const order = id && trade.orders.find(entry => entry.pokemonId === id && ['selected', 'owned', 'listed'].includes(entry.phase));
      if (order) removeTradePokemon(order);
      return;
    }
    if (command.action === 'tradeStop') {
      resetTradeFeed();
      heldOffers.clear();
      tradeRequest = tradeDeferred = undefined;
      tradeCandidates = [];
      tradeScan = undefined;
      if (saveTrade({...trade, enabled: false})) showTradeStage('paused', 'Trade Automático pausado.');
      scheduleTrade();
      return;
    }
    if (command.action === 'tradeResolve') {
      const order = trade.orders.find(entry => tradeActive.has(entry.phase));
      if (trade.enabled || !order) return;
      if (sameTradeOrder(order, {phase: 'closed'})) showTradeStage('paused', order.name + ' · operação encerrada pelo usuário.');
      return;
    }
    const {exchange} = command;
    const pokemonMargin = command.pokemonMargin ?? Math.max(23, command.margin ?? 23);
    const itemMargin = command.itemMargin ?? Math.max(32, command.margin ?? 32);
    const minimumScore = command.minimumScore ?? 3.5;
    const buyCaps = {gold: command.coinCap ?? undefined, orb: command.gemCap ?? undefined};
    if (!Number.isSafeInteger(pokemonMargin) || pokemonMargin < 0 || pokemonMargin > 10000
      || !Number.isSafeInteger(itemMargin) || itemMargin < 0 || itemMargin > 10000
      || !Number.isFinite(minimumScore) || minimumScore < 0 || minimumScore > 10
      || Object.values(buyCaps).some(value => value != null && !positiveInteger(value))
      || (exchange != null && !positiveInteger(exchange))) return;
    const pokemonNames = [...new Set((Array.isArray(command.pokemonNames) ? command.pokemonNames : [])
      .slice(0, 40).map(value => clean(typeof value === 'string' ? value.slice(0, 70) : '')).filter(Boolean))];
    const ids = values => Array.isArray(values) ? [...new Set(values.filter(id => positiveInteger(id)))].slice(0, 500) : [];
    const marketItems = Array.isArray(command.marketItems) ? ids(command.marketItems).filter(tradeItem) : undefined;
    const marketPokemon = command.marketPokemon !== false;
    const collection = ids(command.collection);
    const orders = [...trade.orders];
    const importReceipt = receipt => {
      if (!receipt || (receipt.pokemonId && orders.some(order => order.pokemonId === receipt.pokemonId && tradeActive.has(order.phase)))) return;
      const previous = orders.findIndex(order => receipt.pokemonId && order.pokemonId === receipt.pokemonId
        && order.phase === 'closed' && order.removedFromTrade);
      if (previous >= 0 && canTradePokemon(ownedPokemon.get(receipt.pokemonId), true)) {
        orders[previous] = {...orders[previous], phase: 'selected', phaseChangedAt: Date.now(), listingId: undefined,
          expires: undefined, returnSignaledAt: undefined, returnReason: undefined, removedFromTrade: undefined,
          ask: undefined, nextReviewAt: 0};
        return;
      }
      if (orders.some(order => order.id === receipt.id || order.id === receipt.sourceId
        || (receipt.itemId && order.itemId === receipt.itemId && tradeActive.has(order.phase)))) return;
      orders.unshift({...receipt, phase: 'selected', historical: true, readyAt: receipt.timestamp + marketWait});
    };
    for (const key of Array.isArray(command.receipts) ? command.receipts.slice(0, 120) : []) importReceipt(tradeReceipts.get(key));
    for (const pokemonId of collection) {
      const entry = ownedPokemon.get(pokemonId);
      if (!canTradePokemon(entry, true)) continue;
      const receipt = [...tradeReceipts.values()].filter(row => row.pokemonId === pokemonId).sort((a, b) => b.timestamp - a.timestamp)[0];
      importReceipt(receipt ?? {id: 'collection:' + pokemonId, pokemonId, name: clean(entry.nome), cost: 0,
        currency: entry.shiny || tradeCatalog?.pokemonSoEmGemas?.(entry) ? 'orb' : 'gold', timestamp: Date.now() - marketWait,
        visual: tradeVisual(entry)});
    }
    heldOffers.clear();
    resetTradeFeed();
    tradeRequest = tradeDeferred = undefined;
    tradeCandidates = [];
    if (saveTrade({...trade, pokemonMargin, itemMargin, exchange, marketItems, marketPokemon, collection, orders,
      buyCaps, pokemonNames, minimumScore, enabled: true})) {
      showTradeStage('idle', 'Trade Automático ativado · margem líquida mínima de ' + pokemonMargin + '% para Pokémon e ' + itemMargin + '% para itens.');
      scheduleTrade();
      scheduleTradeFeed();
    }
  }

  function updateRotom(event) {
    if (event.source !== window || event.data?.source !== 'ROTOM_POPUP') return;
    const data = event.data;
    if (data.type === 'INIT_SNIPER') {
      rotomState = {enabled: data.enabled === true, rules: Array.isArray(data.rules) ? data.rules : [], config: data.globalConfig};
    } else if (rotomState && data.type === 'SET_SNIPER_ENABLED') {
      rotomState.enabled = data.enabled === true;
    } else if (rotomState && data.type === 'UPDATE_SNIPER_RULES' && Array.isArray(data.rules)) {
      rotomState.rules = data.rules;
    } else if (rotomState && data.type === 'UPDATE_SNIPER_CONFIG') {
      rotomState.config = {...rotomState.config, ...data.config};
    } else return;
    report('rotom', {running: rotomState.enabled});
    if (data.type === 'INIT_SNIPER') {
      syncRotomAccount(true);
      publishRotomVip();
      publishRotomCatalog();
      refreshAssistantListings();
    }
    scheduleAssistant();
  }
  window.addEventListener('message', updateRotom);

  let rotomVip;
  let rotomWalletAt = 0;

  function syncRotomAccount(force = false) {
    if (!rotomState || !trainer) return;
    const ultra = document.documentElement.classList.contains('modo-ultra');
    if (wallet && (force || Date.now() - rotomWalletAt > 2500)) {
      rotomWalletAt = Date.now();
      window.postMessage({source: 'ROTOM_SNIPER', type: 'BALANCE_UPDATE',
        gold: wallet.coins, orbs: wallet.gems, diamonds: wallet.diamonds}, location.origin);
    }
    if (wallet && ultra) {
      for (const [id, value] of [['tr-gold', wallet.coins], ['tr-gemas', wallet.gems], ['tr-diamantes', wallet.diamonds]]) {
        const node = document.getElementById(id);
        if (node && value != null && Number(node.textContent.replace(/[^\d]/g, '')) !== value) {
          node.textContent = formatUltra.format(value);
        }
      }
    }
  }

  function publishRotomCatalog() {
    if (!rotomState || !itemCatalogById.size) return;
    const items = [...itemCatalogById.values()].map(item => ({
      id: item.id, nome: item.nome ?? item.name, icone: item.icone ?? item.icon,
      categoria: item.categoria ?? item.category, tipo: item.tipo ?? null, npc: Number(item.npc) || 0,
    }));
    window.postMessage({source: 'ROTOM_SNIPER', type: 'RMT_CATALOG', items}, location.origin);
  }

  function updateRotomVip(state, full = false) {
    if (!full && !Object.hasOwn(state ?? {}, 'loja')) return;
    rotomVip = state?.loja;
    if (rotomState) publishRotomVip();
  }

  function publishRotomVip() {
    if (!rotomVip) return;
    const isVip = rotomVip.vip === true || Number(rotomVip.vipAte) > Date.now() - serverOffset;
    const root = document.documentElement;
    const existing = document.getElementById('idledeck-rotom-vip');
    if (isVip && !existing) {
      const marker = document.createElement('span');
      marker.id = 'idledeck-rotom-vip';
      marker.className = 'selo-vip';
      marker.hidden = true;
      root.append(marker);
    } else if (!isVip) existing?.remove();
    window.postMessage({source: 'ROTOM_SNIPER', type: 'VIP_STATUS_UPDATE', isVip}, location.origin);
  }

  function scheduleAssistant() {
    if (assistantScheduled || !trainer || !assistantTrainerId) return;
    assistantScheduled = setTimeout(() => {
      assistantScheduled = undefined;
      if (!trainer || !assistantTrainerId || gameSocket?.readyState !== WebSocket.OPEN) return;
      const targets = new Map();
      for (const rule of (rotomState?.rules ?? [])) {
        const id = positiveInteger(rule?.targetId);
        const name = clean(rule?.targetName);
        if (!name) continue;
        const pokemon = rule.targetType === 'pokemon';
        const item = pokemon ? undefined : itemCatalogById.get(id);
        const key = (pokemon ? 'pokemon:' : 'item:') + (id ?? name);
        const caps = {
          coins: positiveInteger(rule.maxPriceGold),
          gems: positiveInteger(rule.maxPriceGems ?? rule.maxPriceDiamonds),
        };
        const previous = targets.get(key);
        const active = rotomState.enabled && rule.active === true
          && (!(rule.maxQty > 0) || (rule.totalBought || 0) < rule.maxQty)
          && Boolean(caps.coins || caps.gems);
        const stock = pokemon ? undefined : verifiedQuantity(inventory?.[id] ?? 0);
        const locked = pokemon ? undefined : verifiedQuantity(inventoryLocks?.[id] ?? 0);
        const blocked = !id ? 'Identificador do alvo indisponível'
          : pokemon ? undefined
          : !item || id === 5 || ['casa', 'bicicleta'].includes(item.categoria) ? 'Fora da seleção de itens negociáveis'
          : item.categoria === 'stone' ? 'Pedras compradas ficam presas à conta'
          : stock > 0 && stock === locked ? 'Todas as unidades estão presas no jogo' : undefined;
        const summary = assistantMarketQuote?.[id];
        targets.set(key, {
          key, id, name: clean(item?.nome) ?? name, active: Boolean(active || previous?.active),
          caps: {coins: Math.max(caps.coins ?? 0, previous?.caps.coins ?? 0) || undefined,
            gems: Math.max(caps.gems ?? 0, previous?.caps.gems ?? 0) || undefined},
          stock, locked, blocked,
          quotes: summary ? {coins: {lowest: positiveInteger(summary.minGold), time: assistantQuoteTime},
            gems: {lowest: positiveInteger(summary.minOrb), time: assistantQuoteTime}} : undefined,
        });
      }
      const marketItems = Array.from(itemCatalogById.keys()).flatMap(id => {
        const name = tradeItem(id);
        return name ? [{id, name}] : [];
      }).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      const itemIds = new Set([...Object.keys(inventory ?? {}).map(Number), ...marketItems.map(item => item.id),
        ...[...targets.values()].map(target => target.id)]);
      for (const id of itemIds) {
        const item = itemCatalogById.get(id);
        if (!item) continue;
        const key = 'item:' + id;
        const stock = verifiedQuantity(inventory?.[id] ?? 0);
        if (!targets.has(key) && !stock && !tradeItem(id)) continue;
        const locked = verifiedQuantity(inventoryLocks?.[id] ?? 0);
        const name = clean(item.nome);
        if (!name) continue;
        const previous = targets.get(key);
        const summary = assistantMarketQuote?.[id];
        targets.set(key, {key, id, name, caps: {}, stock, locked, ...previous,
          icon: assistantItemIcon(id),
          quotes: summary ? {coins: {lowest: positiveInteger(summary.minGold), time: assistantQuoteTime},
            gems: {lowest: positiveInteger(summary.minOrb), time: assistantQuoteTime}} : previous?.quotes,
          blocked: previous?.blocked ?? (['casa', 'bicicleta'].includes(item.categoria) ? 'Ativo individual do jogo'
            : stock > 0 && stock === locked ? 'Todas as unidades estão presas no jogo' : undefined)});
      }
      const pokemon = [];
      const pokemonStats = new Map();
      for (const entry of ownedPokemon.values()) {
        const id = positiveInteger(entry.id);
        const name = clean(entry.nome);
        if (!id || !name) continue;
        const location = pokemonLocation(entry) ?? 'Reserva';
        const key = 'owned:' + id;
        const speciesId = positiveInteger(entry.speciesId);
        const listed = assistantListedPokemon.has(id);
        const inHouse = houses?.lista?.some(house => house.postos?.some(value => Number(value) === id));
        const blocked = listed ? 'Já anunciado'
          : location !== 'Reserva' ? location + ' protegida'
          : entry.starter || entry.heldItemId || entry.skinId || entry.skin || inHouse ? 'Pokémon protegido ou em uso' : undefined;
        const tradeEligible = canTradePokemon(entry, true);
        const level = number(entry.level ?? entry.nivel);
        const score = scoreOf(entry) ?? (tradeEligible ? pokemonProfile(entry, tradeCatalog).score : undefined);
        if (tradeEligible && score == null) loadTradeCatalog();
        pokemonStats.set(id, {level, score});
        pokemon.push({key, id, speciesId, name, caps: {}, pokemon: true, location, blocked, tradeEligible,
          gemsOnly: Boolean(entry.shiny), level, score});
      }
      const config = rotomState?.config;
      for (const [field, flag, label] of [['Shiny', 'snipeAnyShiny', 'Radar Shiny'], ['P5', 'snipeAnyP5', 'Radar P5'],
        ['Note', 'snipeByNote', 'Radar por nota']]) {
        if (!config?.[flag]) continue;
        const coins = positiveInteger(config['maxPrice' + field + 'Gold']);
        const gems = positiveInteger(config['maxPrice' + field + 'Gems'] ?? config['maxPrice' + field + 'Diamonds']);
        const key = 'radar:' + field;
        targets.set(key, {key, name: label, active: rotomState.enabled && Boolean(coins || gems),
          caps: {coins, gems}, blocked: 'Radar amplo sem espécie autorizada'});
      }
      const snapshot = {trainer: trainer.name, trainer_id: assistantTrainerId, initialized: Boolean(rotomState), marketItems,
        tradeReceipts: [...tradeReceipts.values()].filter(entry => (entry.pokemonId
          ? canTradePokemon(ownedPokemon.get(entry.pokemonId), true) : tradeStock(entry.itemId) >= 1)
          && !trade?.orders.some(order => order.id === entry.id || order.id === entry.sourceId))
          .sort((a, b) => b.timestamp - a.timestamp).slice(0, 80).map(entry => {
            if (!entry.pokemonId) return entry;
            const stats = pokemonStats.get(entry.pokemonId);
            return {...entry, level: stats?.level ?? entry.level, score: stats?.score ?? entry.score};
          }),
        enabled: rotomState?.enabled === true, targets: [...targets.values()], listingActionStatus,
        listings: assistantListings && {...assistantListings, items: assistantListings.items.map(entry => {
          if (!entry.pokemonId || entry.score != null) return entry;
          const ficha = assistantListedPokemon.get(entry.pokemonId);
          const score = pokemonStats.get(entry.pokemonId)?.score ?? (ficha && pokemonProfile(ficha, tradeCatalog).score);
          return {...entry, score};
        })},
        daily_fee: pokemonMarketRules?.dailyFee, gold_fee_pct: goldFeePct,
        trade: tradeSnapshot(), snipe: snipeSnapshot(),
        minimums: {coins: pokemonMarketRules?.goldMinimum, gems: pokemonMarketRules?.orbMinimum}};
      const signature = JSON.stringify([snapshot, pokemon]);
      if (signature === assistantSignature) return;
      assistantSignature = signature;
      report('assistant', {snapshot: {...snapshot, pokemon}});
    }, 350);
  }
  function assistantItemIcon(id) {
    const item = itemCatalogById.get(id);
    return gameIcon(assistantIcons?.[id]) ?? gameIcon(itemIcons.get(id)) ?? gameIcon(item?.icon ?? item?.icone);
  }

  function marketItemIcon(line, id) {
    const ficha = line.ficha;
    const kind = line.casaId || ficha?.casaId || line.tipo === 'casa' ? 'casa'
      : line.bicicletaId || ficha?.bicicletaId || line.tipo === 'bicicleta' ? 'bicicleta' : undefined;
    const rarity = ficha?.casaRaridade ?? ficha?.bicicletaRaridade ?? ficha?.raridade ?? line.raridade;
    return gameIcon(ficha?.icone ?? ficha?.icon ?? line.icone ?? line.icon) ?? assistantItemIcon(id)
      ?? (kind && '/img/itens/' + kind + '-' + (assetRarities.includes(rarity) ? rarity : 'comum') + '.png');
  }

  function marketItemIdByName(name) {
    const matches = [...itemCatalogById].filter(([, entry]) => clean(entry.nome ?? entry.name) === name);
    return matches.length === 1 ? matches[0][0] : undefined;
  }

  function refreshAssistantListings(force = false) {
    if (gameSocket?.readyState !== WebSocket.OPEN || (!force && Date.now() - assistantListingRequest < 2500)) return;
    assistantListingRequest = Date.now();
    try { gameSocket.send(JSON.stringify({t: 'market.meus'})); } catch {}
  }

  function openCommunity() {
    const button = document.querySelector('[data-modal="community"]');
    const market = document.querySelector('#cm-meus');
    if (!market?.getClientRects().length) button?.click();
    return document.querySelector('#cm-meus');
  }

  function setMarketInput(input, value) {
    if (!input || input.disabled || !Number.isSafeInteger(value) || value < Number(input.min) || value > Number(input.max)) return false;
    input.value = String(value);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    return input.valueAsNumber === value;
  }

  function prepareMarketPrice(command) {
    const price = document.querySelector('.cm-folha #cm-preco');
    const currency = document.querySelector('.cm-folha .cm-moedas [data-moeda="' + command.currency + '"]');
    if (!price || !currency || currency.disabled) return;
    currency.click();
    const quantity = document.querySelector('.cm-folha #qtd-num');
    if ((quantity && !setMarketInput(quantity, command.quantity)) || (!quantity && command.quantity > 1)
      || !setMarketInput(price, command.price)) return;
    if (command.action !== 'prepare' || !command.pokemon) return;
    const confirmPrice = document.querySelector('.cm-folha #cm-publicar');
    if (!confirmPrice) return;
    confirmPrice.addEventListener('click', () => watchMarketDays(command.days), {once: true});
  }

  function watchMarketDays(duration) {
    const apply = () => setMarketInput(document.querySelector('.cm-folha #cm-dias, #cm-dias'), duration);
    if (apply()) return;
    const observer = new MutationObserver(() => {
      if (!apply()) return;
      observer.disconnect();
      clearTimeout(timeout);
    });
    const timeout = setTimeout(() => observer.disconnect(), 15_000);
    observer.observe(document.body, {childList: true, subtree: true});
  }

  let pendingListingAction;
  let listingActionStatus;

  Object.defineProperty(window, 'idleDeckAssistantMarket', {
    value(trainerId, command) {
      if (!trainer || assistantTrainerId !== trainerId || gameSocket?.readyState !== WebSocket.OPEN) return;
      if (['tradeStart', 'tradeStop', 'tradeResolve', 'tradeRemovePokemon'].includes(command.action)) return tradeCommand(command);
      if (snipe && ['snipeSave', 'snipeStart', 'snipePause', 'snipeRemove', 'snipeDismiss'].includes(command.action)) {
        return snipeCommand(command);
      }
      if (command.action === 'refresh') return refreshAssistantListings();
      if (!positiveInteger(command.id)) return;
      if (command.action === 'prepare' && marketLock((command.pokemon ? 'pokemon:' : 'item:') + command.id) > Date.now()) return;
      if (command.action === 'edit' || command.action === 'prepare') {
        if (!['gold', 'orb'].includes(command.currency) || !positiveInteger(command.price)) return;
      }
      if (command.action === 'edit' || command.action === 'remove') {
        if (pendingListingAction?.expires > Date.now()) return;
        pendingListingAction = {command, trainerId, socket: gameSocket, expires: Date.now() + 8000};
        refreshAssistantListings(true);
        return;
      }
      if (command.action !== 'prepare' || !positiveInteger(command.quantity)) return;
      if (command.pokemon) {
        const pokemon = ownedPokemon.get(command.id);
        if (!pokemon || pokemonLocation(pokemon) || pokemon.starter || pokemon.heldItemId || pokemon.skinId || pokemon.skin
          || houses?.lista?.some(house => house.postos?.some(value => Number(value) === command.id))
          || assistantListings?.items.some(entry => entry.pokemonId === command.id)) return;
      } else {
        const stock = verifiedQuantity(inventory?.[command.id]);
        const locked = verifiedQuantity(inventoryLocks?.[command.id] ?? 0);
        if (stock == null || locked == null || command.quantity > stock - Math.max(locked, command.reserve ?? 0)) return;
      }
      if (!openCommunity()) return;
      document.querySelector('#cm-anunciar')?.click();
      document.querySelector('.cm-folha [data-tipo="' + (command.pokemon ? 'pokemon' : 'item') + '"]')?.click();
      const selector = command.pokemon ? '[data-chave="cm-sel' + command.id + '"]'
        : 'button[data-id="' + command.id + '"]:not(.todo-preso)';
      const grade = document.querySelector(command.pokemon ? '#cm-pks' : '#cm-itens');
      if (!grade) return;
      const pick = () => {
        if (assistantTrainerId !== trainerId || !grade.isConnected) return false;
        const target = grade.querySelector(selector);
        if (!target) return false;
        target.click();
        prepareMarketPrice(command);
        return true;
      };
      if (pick()) return;
      const observer = new MutationObserver(() => { if (pick() || !grade.isConnected) observer.disconnect(); });
      observer.observe(grade, {childList: true, subtree: true});
      setTimeout(() => observer.disconnect(), 3500);
    },
  });

  function runListingAction(lines) {
    const task = pendingListingAction;
    pendingListingAction = undefined;
    if (!task || task.trainerId !== assistantTrainerId || task.socket !== gameSocket || task.expires < Date.now()) return;
    const {command} = task;
    const listing = lines.find(line => line.id === command.id && ['item', 'pokemon'].includes(line.tipo)
      && (!line.estado || line.estado === 'aberto'));
    if (!listing || listing.moeda !== command.currency || (command.action === 'edit' &&
      (Math.max(marketLock('edit:' + command.id), listing.editavelEm ? listing.editavelEm + serverOffset : 0) > Date.now()
        || tradeProtection?.anuncio))) {
      listingActionStatus = 'O anúncio mudou, está bloqueado ou exige confirmação no jogo.';
      scheduleAssistant();
      return;
    }
    const action = command.action === 'remove' ? {t: 'market.cancelar', id: command.id}
      : {t: 'market.editar', id: command.id, preco: command.price, moeda: listing.moeda};
    try {
      gameSocket.send(JSON.stringify(action));
      if (command.action === 'remove') {
        const pending = marketChanges.get('marketCancelado');
        if (pending?.id === command.id) pending.closeTrade = true;
      }
      listingActionStatus = 'Alteração enviada · aguardando confirmação do Mercado.';
    } catch {
      listingActionStatus = 'Falha ao enviar a alteração.';
    }
    scheduleAssistant();
  }
  let gameSocket;
  let inventory;
  let inventoryLocks;
  let houses;
  let bicycles;
  const assetRarities = ['comum', 'incomum', 'rara', 'mitica', 'lendaria'];
  let marketCatalog;
  let itemCatalogById = new Map();
  let serverOffset = 0;
  let eventSignature;
  let seasonalSignature;
  let activePokemonRequest;
  let marketQuoteQuery;
  let pokemonMarketQuery;
  const outgoingPurchases = new Map();
  let marketListingSend;
  let marketListingRequest;
  let pokemonMarketReady = false;
  let collectionIds = new Set();
  let itemIcons = new Map();
  let itemIconCatalog;
  let itemIconNormalizer;
  let goldFeePct;
  let shinyLooks;
  let shinyLooksOutland;
  const ownedPokemon = new Map();
  const pokemonPortraits = new Map();
  let lastCombat = 0;
  let combatTimer;
  let contextSignature;
  let encounter;
  let ultraRequested = false;
  let scoreCatalog;
  let retryCatalogAfter = 0;
  let nextCatalogId = Math.floor(Math.random() * 0x100000000);
  const catalogReplies = new Map();
  let wallet;
  let matchupCatalog;
  let matchupRequest;
  let matchupSignature;
  let activeId;
  let ultraStats = {};
  let bestCapture;
  let ultraFrame;
  let ultraView;
  const team = new Map();
  const matchupsAttribute = 'data-idledeck-matchups';
  const trainerAttribute = 'data-idledeck-trainer';

  const report = (kind, data) => bridge.postMessage('idledeck:' + JSON.stringify({kind, ...data}));

  function publishGlobalEvent(state, full = false) {
    if (Number.isSafeInteger(state?.servidorAgora) && state.servidorAgora > 0) {
      serverOffset = Date.now() - state.servidorAgora;
    }
    if (!trainer || (!full && !Object.hasOwn(state ?? {}, 'evento'))) return;
    const source = state?.evento;
    const endsAt = Number(source?.terminaEm) + serverOffset;
    const pct = value => Math.max(-100_000, Math.min(100_000, Math.round(Number(value) || 0)));
    const event = Number.isSafeInteger(endsAt) && endsAt > Date.now() ? {
      ends_at: endsAt, trainer_xp: pct(source.xpTreinadorPct),
      pokemon_xp: pct(source.xpPokemonPct), farm: pct(source.farmPct),
    } : null;
    const signature = event ? JSON.stringify([source.terminaEm, event.trainer_xp, event.pokemon_xp, event.farm]) : "";
    if (eventSignature === signature) return;
    eventSignature = signature;
    report('global_event', {event});
  }

  function publishSeasonalDay(state, full = false) {
    if (!trainer || (!full && !Object.hasOwn(state ?? {}, 'diaSazonal'))) return;
    const source = state?.diaSazonal;
    const endsAt = Number(source?.fim) + serverOffset;
    const day = /^[A-Z]{3,8}$/.test(source?.tipo)
      && Number.isSafeInteger(endsAt) && endsAt > Date.now() ? {type: source.tipo, ends_at: endsAt} : null;
    const signature = JSON.stringify(day);
    if (seasonalSignature === signature) return;
    seasonalSignature = signature;
    report('seasonal_day', {day});
  }
  const clean = value => typeof value === 'string' ? value.trim().slice(0, 96) || undefined : undefined;
  function number(value) {
    const text = String(value ?? '').trim();
    if (!/^\d+$|^\d{1,3}(?:[.,\s]\d{3})+$/.test(text)) return;
    const parsed = Number(text.replace(/\D/g, ''));
    if (parsed > 0 && parsed <= 0xFFFFFFFF) return parsed;
  }
  function scoreOf(pokemon) {
    const value = pokemon?.nota;
    if (typeof value !== 'number' && !/^\d(?:[.,]\d{1,3})?$|^10(?:[.,]0+)?$/.test(value ?? '')) return;
    const score = Number(String(value).replace(',', '.'));
    if (Number.isFinite(score) && score >= 0 && score <= 10) return score;
  }

  async function loadScoreCatalog() {
    const sources = ['creatures', 'creatures-novos', 'creatures-outland-novos', 'creatures-formas',
      'creatures-audit-overrides'];
    const data = Promise.all(sources.map(async (name, index) => {
      try {
        const response = await fetch('/assets/' + name + '.json', {credentials: 'omit'});
        if (!response.ok) throw new Error('Catálogo indisponível');
        return await response.json();
      } catch (error) {
        if (!index) throw error;
        return {};
      }
    }));
    const [note, lineage, outland, inherited, evolution, branches, mega, catalogs, mystic] = await Promise.all([
      import('/shared/nota-pokemon.mjs'), import('/shared/linhagem-nota.mjs'),
      import('/shared/outland.mjs'), import('/shared/herdar-base-outland.mjs'),
      import('/shared/evolucoes-cruzadas.mjs'), import('/shared/evolucoes-ramificadas.mjs'),
      import('/shared/megas.mjs'), data, import('/shared/mistico.mjs').catch(() => undefined),
    ]);
    const species = catalogs.slice(0, -1).flatMap(catalog => catalog.creatures ?? []);
    const baseStats = ['baseHp', 'baseAtk', 'baseDef', 'baseSpAtk', 'baseSpDef', 'baseSpeed'];
    outland.aplicarRemapOutlandLista(species);
    const full = new Map(species.map(entry => [entry.pokeId, entry]));
    const overrides = catalogs.at(-1).overrides ?? [];
    for (const override of overrides) {
      const entry = full.get(override.pokeId);
      if (!entry) continue;
      for (const stat of baseStats) {
        if (typeof override[stat] === 'number') entry[stat] = override[stat];
      }
    }
    inherited.herdarBaseOutland(species);
    evolution.aplicarCadeiasTruncadas(species);
    evolution.normalizarEvolveLevel600(species);
    for (const entry of species) {
      if (outland.isEspelhoFantasmaPokeId(entry.pokeId)) full.delete(entry.pokeId);
      if (outland.isOutlandPokeId(entry.pokeId)) {
        entry.evolvesToId = 0;
        entry.evolveLevel = 0;
      }
    }
    evolution.aplicarEvolucoesEntreGeracoes(species);
    branches.alinharNivelPadraoRamificado(species);
    evolution.corrigirNiveisDeEvolucao(species);
    for (const entry of mega.criarEspeciesMega(species)) {
      species.push(entry);
      full.set(entry.pokeId, entry);
    }
    lineage.anotarLinhagemDaNota(species, id => full.get(id), mega.elosMegaDaNota(species));
    const scoring = new Map();
    for (const [id, entry] of full) {
      scoring.set(Number(id), {
        pokeId: entry.pokeId, name: entry.name, notaAncestrais: entry.notaAncestrais,
        rarity: mega.isMegaPokeId?.(id) ? 'mega' : outland.isOutlandPokeId(id) ? 'outland'
          : mystic?.ehLendarioOuMitico?.(id) ? 'legendary' : 'normal',
        type1: entry.type1, type2: entry.type2, looktype: entry.looktype,
        ...Object.fromEntries(baseStats.map(stat => [stat, entry[stat]])),
      });
    }
    const potential = import('/shared/potencial-nota.mjs')
      .then(({criarNotaPotencial}) => criarNotaPotencial(id => full.get(Number(id))))
      .catch(() => undefined);
    return {scoring, combatSpecies: full, potential, notaDePokemon: note.notaDePokemon, pokemonSoEmGemas: note.pokemonSoEmGemas};
  }

  function getScoreCatalog() {
    if (!scoreCatalog && Date.now() >= retryCatalogAfter) {
      scoreCatalog = loadScoreCatalog().catch(() => {
        scoreCatalog = undefined;
        retryCatalogAfter = Date.now() + 30_000;
      });
    }
    return scoreCatalog;
  }

  function postCatalog(message) {
    bridge.postMessage('idledeck-catalog:' + JSON.stringify(message));
  }

  function askCatalog(task) {
    if (catalogReplies.size >= 24) return Promise.resolve({retry: true});
    const id = ++nextCatalogId;
    return new Promise(resolve => {
      const complete = detail => {
        clearTimeout(timeout);
        catalogReplies.delete(id);
        resolve(detail);
      };
      const timeout = setTimeout(() => complete({retry: true}), 20_000);
      catalogReplies.set(id, complete);
      try { postCatalog({kind: 'request', id, task}); }
      catch { complete({retry: true}); }
    });
  }

  async function sharedCatalog(task) {
    let reply = await askCatalog(task);
    if (reply.retry) reply = await askCatalog(task);
    return reply.retry ? runCatalogTask(task) : reply.value;
  }

  async function runCatalogTask(task) {
    const catalog = await getScoreCatalog();
    if (!catalog) return;
    if (task.operation === 'score') {
      const pokemon = task.pokemon;
      const species = catalog.scoring.get(Number(pokemon.speciesId));
      if (species) return scoreOf({nota: catalog.notaDePokemon(pokemon, species)});
      return;
    }
    if (task.operation !== 'matchups') return;
    const species = catalog.scoring.get(task.species_id);
    const types = task.types.length ? task.types : [species?.type1, species?.type2].filter(Boolean);
    const ranks = Object.create(null);
    if (!types.length) return ranks;
    const analyser = await import('/hunt-analyser.mjs');
    for (const [slug, ids] of task.hunts) {
      let rank = 2;
      for (const id of ids) {
        const wild = catalog.scoring.get(id);
        if (!wild?.type1) continue;
        const multiplier = analyser.melhorEfetividadeContra(types, wild.type1, wild.type2, task.chart);
        if (multiplier >= 4) { rank = 0; break; }
        if (multiplier >= 2) rank = 1;
        else if (multiplier <= 0.5 && rank === 2) rank = 3;
      }
      if (rank !== 2) ranks[slug] = rank;
    }
    return ranks;
  }

  window.addEventListener('idledeck-catalog-job', async ({detail}) => {
    if (!detail?.task || !Number.isSafeInteger(detail.ticket)) return;
    let value;
    try { value = await runCatalogTask(detail.task); }
    catch {}
    postCatalog({kind: 'result', ticket: detail.ticket, value: value ?? null});
  });
  window.addEventListener('idledeck-catalog-reply', ({detail}) => {
    catalogReplies.get(detail?.id)?.(detail);
  });

  function calculateScore(pokemon) {
    if (!pokemon?.ivs || !Number.isFinite(Number(pokemon.speciesId))) return;
    const {speciesId, iv, ivTotal, ivs, quality, qualidade, potencia, shiny, refino} = pokemon;
    const input = {speciesId, iv, ivTotal, ivs, quality, qualidade, potencia, shiny, refino};
    return sharedCatalog({operation: 'score', pokemon: input}).then(nota => scoreOf({nota})).catch(() => undefined);
  }

  function publishBalances(state, initial = false) {
    if (!trainer || !state) return;
    const next = {...(initial ? {coins: null, gems: 0, diamonds: 0} : wallet)};
    for (const [source, field] of [['gold', 'coins'], ['orbs', 'gems'], ['diamonds', 'diamonds']]) {
      const value = state[source];
      if (Number.isSafeInteger(value) && value >= 0) next[field] = value;
    }
    if (next.coins === undefined || (wallet && Object.keys(next).every(key => next[key] === wallet[key]))) return;
    wallet = next;
    report('balances', {balances: wallet});
    syncRotomAccount(initial);
    scheduleAssistant();
  }

  const formatUltra = new Intl.NumberFormat('pt-BR');
  const formatUltraScore = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 3});
  const verifiedQuantity = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;

  let lastUltraPaint = 0;
  let ultraPaintTimer;

  function updateUltraStats(state, initial = false) {
    if (!state) return;
    if (initial) ultraStats = {};
    ultraStats.xp = verifiedQuantity(state.xp) ?? ultraStats.xp;
    ultraStats.nextXp = verifiedQuantity(state.xpProximo) ?? ultraStats.nextXp;
    ultraStats.balls = verifiedQuantity(state.balls?.[4]) ?? ultraStats.balls;
    ultraStats.potions = verifiedQuantity(state.items?.[70070]) ?? ultraStats.potions;
    if (initial) {
      if (state.balls) ultraStats.balls ??= 0;
      if (state.items) ultraStats.potions ??= 0;
      scheduleUltra();
    }
  }

  function scheduleUltra() {
    if (ultraFrame != null || ultraPaintTimer != null || document.hidden || !document.documentElement?.classList.contains('modo-ultra')) return;
    const delay = 450 - (performance.now() - lastUltraPaint);
    if (delay > 0) {
      ultraPaintTimer = setTimeout(() => {
        ultraPaintTimer = undefined;
        scheduleUltra();
      }, delay);
      return;
    }
    ultraFrame = requestAnimationFrame(() => {
      ultraFrame = undefined;
      if (document.hidden || !document.documentElement.classList.contains('modo-ultra')) return;
      lastUltraPaint = performance.now();
      renderUltra();
    });
  }

  function renderUltra() {
    const panel = document.querySelector('#ultra[aria-hidden="false"] .ultra-caixa');
    const status = panel?.querySelector('.ultra-status');
    if (!status) return;
    if (ultraView?.panel !== panel) {
      const card = document.createElement('section');
      card.className = 'idledeck-ultra-card';
      card.setAttribute('aria-label', 'Resumo da conta');
      card.innerHTML = `<div class="idledeck-ultra-identity"><strong></strong><span>ULTRA</span><small></small></div>
        <div class="idledeck-ultra-progress" hidden><progress aria-label="XP do treinador"></progress><small></small></div>
        <dl class="idledeck-ultra-metrics">
          <div><dt>Coins</dt><dd></dd></div><div><dt>Gemas</dt><dd></dd></div>
          <div><dt>Ultraballs</dt><dd></dd></div><div><dt>Poções Golden</dt><dd></dd></div>
          <div><dt>Capturas</dt><dd></dd></div><div><dt>Diamantes</dt><dd></dd></div>
        </dl>
        <div class="idledeck-ultra-hunt" hidden><small>Hunt atual</small><strong></strong><span></span></div>
        <div class="idledeck-ultra-best" hidden><small>Melhor captura no Deck</small><strong></strong></div>`;
      status.before(card);
      ultraView = {
        panel, card, name: card.querySelector('.idledeck-ultra-identity strong'),
        level: card.querySelector('.idledeck-ultra-identity small'),
        xp: card.querySelector('.idledeck-ultra-progress'), metrics: card.querySelectorAll('dd'),
        hunt: card.querySelector('.idledeck-ultra-hunt'), best: card.querySelector('.idledeck-ultra-best'),
      };
    }
    const {card, name, level, xp, metrics, hunt, best} = ultraView;
    card.hidden = !trainer;
    if (!trainer) return;
    const setText = (element, value) => { if (element.textContent !== value) element.textContent = value; };
    const formatted = value => value == null ? '—' : formatUltra.format(value);
    setText(name, trainer.name);
    setText(level, 'Nv ' + formatted(trainer.level));
    const {xp: earned, nextXp, balls, potions} = ultraStats;
    xp.hidden = earned == null || !(nextXp > 0);
    if (!xp.hidden) {
      const bar = xp.firstElementChild;
      if (bar.max !== nextXp) bar.max = nextXp;
      const progress = Math.min(earned, nextXp);
      if (bar.value !== progress || !bar.hasAttribute('value')) bar.value = progress;
      setText(xp.lastElementChild, formatted(earned) + ' / ' + formatted(nextXp) + ' XP');
    }
    let captures;
    try {
      const data = JSON.parse(localStorage.getItem('sessao-hunt:' + trainer.name.toLowerCase()) ?? 'null');
      if (Number.isSafeInteger(data?.capturas) && data.capturas >= 0) captures = data.capturas;
    } catch {}
    const values = [wallet?.coins, wallet?.gems, balls, potions, captures, wallet?.diamonds];
    metrics.forEach((metric, index) => setText(metric, formatted(values[index])));
    const location = place();
    hunt.hidden = !location.hunt && !location.map;
    setText(hunt.querySelector('strong'), location.hunt ?? location.map ?? '');
    const target = encounter?.pokemon && Date.now() - lastCombat < 30000 ? encounter : null;
    setText(hunt.lastElementChild, [location.hunt && location.map,
      target && target.pokemon !== location.hunt && target.pokemon,
      target?.level && 'Nv ' + formatted(target.level)].filter(Boolean).join(' · '));
    best.hidden = bestCapture?.trainer !== trainer.name;
    if (!best.hidden) {
      const {details, score} = bestCapture;
      setText(best.lastElementChild, [details.pokemon, details.level && 'Nv ' + formatted(details.level),
        'Nota ' + formatUltraScore.format(score)].filter(Boolean).join(' · '));
    }
  }

  function publishMatchups() {
    const root = document.documentElement;
    if (!matchupCatalog || !root || (!root.hasAttribute(matchupsAttribute)
        && !root.hasAttribute('data-idledeck-pokecatch') && !root.hasAttribute('data-idledeck-catching'))) return;
    const pokemon = team.get(activeId);
    const signature = pokemon && JSON.stringify([activeId, pokemon.speciesId, pokemon.tipos]);
    if (signature === matchupSignature) return;
    matchupSignature = signature;
    const request = {catalog: matchupCatalog, signature};
    matchupRequest = request;
    if (!pokemon) {
      root.removeAttribute(matchupsAttribute);
      return;
    }
    root.setAttribute(matchupsAttribute, 'pending');
    sharedCatalog({operation: 'matchups', species_id: Number(pokemon.speciesId), types: pokemon.tipos ?? [],
      chart: request.catalog.chart, hunts: request.catalog.hunts}).then(ranks => {
      if (matchupRequest !== request) return;
      if (!ranks) {
        matchupSignature = undefined;
        root.removeAttribute(matchupsAttribute);
        return;
      }
      root.setAttribute(matchupsAttribute, JSON.stringify({active: signature, ranks}));
    }).catch(() => {
      if (matchupRequest !== request) return;
      matchupSignature = undefined;
      root.removeAttribute(matchupsAttribute);
    });
  }

  function updateTeam(state) {
    if (!state) return;
    if (Object.hasOwn(state, 'activeId')) activeId = state.activeId;
    if (state.cheio || state.pokemons) team.clear();
    for (const pokemon of state.pokemons ?? state.pkMud ?? []) {
      if (pokemon.slot == null && pokemon.id !== activeId) team.delete(pokemon.id);
      else team.set(pokemon.id, {speciesId: pokemon.speciesId, tipos: pokemon.tipos});
    }
    for (const id of state.pkFora ?? []) team.delete(id);
    publishMatchups();
  }

  function identify(name, level) {
    name = clean(name);
    level = number(level);
    if (!name || name === '—' || !level || (name === trainer?.name && level === trainer?.level)) return;
    if (name !== trainer?.name) wallet = undefined;
    trainer = {name, level};
    document.documentElement?.setAttribute(trainerAttribute, name);
    report('trainer', trainer);
    scheduleUltra();
  }

  function huntMap(entry) {
    if (entry.area === 'outland' || entry.regiao === 'outland') return 'Outland';
    const region = clean(entry.regiao);
    return region ? region[0].toUpperCase() + region.slice(1)
      : regions.find(([minimum]) => entry.nivel >= minimum)?.[1];
  }

  function place() {
    if (position.boss?.arena) return {map: 'Arena de Boss', hunt: clean(position.boss.arena.nome ?? position.boss.arena.key)};
    if (position.mistico) return {map: 'Arena Mística', hunt: clean(position.mistico.nome)};
    if (position.safari?.dentro) return {map: 'Safari'};
    if (position.casa?.dentro) return {map: 'Casa'};
    if (position.noCentro) return {map: 'Cerulean'};
    const current = hunts.get(position.huntSlug);
    if (current?.map === 'Outland') {
      let tier = number(position.outlandTier) ?? 1;
      const chosen = outlandTiers.get(tier);
      if (chosen?.level > trainer?.level) {
        tier = 1;
        for (const [candidate, entry] of outlandTiers) {
          if (entry.level <= trainer.level && candidate > tier) tier = candidate;
        }
      }
      return {hunt: current.nome, map: outlandTiers.get(tier)?.label ?? 'Outland ' + tier};
    }
    const map = current?.map;
    return {hunt: current?.nome ?? clean(position.huntSlug)?.replaceAll('-', ' '), map};
  }

  function publishContext() {
    const location = place();
    const hunting = Boolean(trainer && (location.hunt || position.safari?.dentro)
      && Date.now() - lastCombat < 30000);
    const root = document.documentElement;
    if (!root) return;
    const ultra = root.classList.contains('modo-ultra');
    const economy = root.classList.contains('modo-economia');
    const optimized = preferences?.otimizadoLigado() ?? firstLoad;
    if (performanceMode !== optimized) {
      performanceMode = optimized;
      root.classList.toggle('idledeck-performance', optimized);
    }
    const target = hunting && encounter?.pokemon ? {pokemon: encounter.pokemon, level: encounter.level} : undefined;
    const signature = JSON.stringify([location.hunt, location.map, hunting, ultra, economy, optimized, target]);
    if (contextSignature === signature) return;
    contextSignature = signature;
    report('context', {...location, hunting, ultra, economy, optimized, target});
  }

  function markCombat() {
    lastCombat = Date.now();
    if (combatTimer != null) return;
    publishContext();
    function check() {
      const remaining = 30000 - (Date.now() - lastCombat);
      if (remaining > 0) combatTimer = setTimeout(check, remaining);
      else {
        combatTimer = undefined;
        publishContext();
      }
    }
    combatTimer = setTimeout(check, 30000);
  }

  function updatePosition(state) {
    if (!state || typeof state !== 'object') return;
    const original = place();
    for (const field of huntFields) {
      if (!Object.hasOwn(state, field)) continue;
      const value = state[field];
      if (field === 'casa' || field === 'safari') position[field] = value?.dentro ? {dentro: true} : null;
      else if (field === 'boss') position.boss = value?.arena
        ? {arena: {nome: clean(value.arena.nome ?? value.arena.key)}} : null;
      else if (field === 'mistico') position.mistico = value ? {nome: clean(value.nome)} : null;
      else position[field] = value;
    }
    const next = place();
    if (next.map !== original.map || next.hunt !== original.hunt) {
      sightings.clear();
      fieldMobs.clear();
      encounter = undefined;
    }
    publishContext();
    publishActivePokemon();
  }

  function log(event, data, where = place()) {
    if (trainer) report('event', {event, ...where, ...data});
  }

  function trackEncounter(pokemon, level, slot) {
    pokemon = clean(pokemon);
    if (!trainer || position.noCentro || (!pokemon && slot == null)) return;
    const sameSlot = slot == null || encounter?.slot == null || String(slot) === String(encounter.slot);
    const previous = sameSlot && (!pokemon || !encounter?.pokemon || encounter.pokemon === pokemon)
      ? encounter : undefined;
    encounter = {pokemon: pokemon ?? previous?.pokemon, level: number(level) ?? previous?.level,
      slot: slot ?? previous?.slot};
    publishContext();
  }

  function seen(slot, mob) {
    const name = clean(mob.n);
    if (!name || !trainer || position.noCentro) return;
    const key = slot == null ? null : String(slot);
    if (sightings.get(key) === name) return;
    if (sightings.size >= 128) sightings.delete(sightings.keys().next().value);
    sightings.set(key, name);
    logPokemon('shiny_seen', {pokemon: name, level: number(mob.nv), timestamp: Date.now()},
      {nome: name, speciesId: mob.speciesId ?? mob.pokeId ?? mob.sid,
        lookShiny: mob.lt ?? mob.lookShiny ?? mob.looktype ?? mob.look, shiny: true}, place());
  }

  function updateFieldMob(slot, changes, combat = false) {
    const key = slot == null ? null : String(slot);
    const prior = fieldMobs.get(key);
    const respawned = prior?.x && (changes.x === false || changes.x === 0);
    const mob = respawned ? changes : {...prior, ...changes};
    if (respawned) sightings.delete(key);
    if (!prior && fieldMobs.size >= 128) fieldMobs.delete(fieldMobs.keys().next().value);
    fieldMobs.set(key, mob);
    if (mob.tr || mob.dn || mob.bn || mob.ti != null) return;
    if (mob.sh === false || mob.sh === 0) sightings.delete(key);
    if (mob.sh && (!mob.x || combat)) seen(key, mob);
    return mob;
  }

  function finishShiny(item, mob) {
    if (!mob?.sh || !mob.n) return;
    const slot = item.slot ?? encounter?.slot;
    if (slot == null || sightings.get(String(slot)) !== mob.n) return;
    sightings.delete(String(slot));
    logPokemon('shiny_missed', {pokemon: mob.n, level: number(mob.nv), timestamp: Date.now()},
      {nome: mob.n, speciesId: mob.speciesId ?? mob.pokeId ?? mob.sid,
        lookShiny: mob.lt ?? mob.lookShiny ?? mob.looktype ?? mob.look, shiny: true}, place());
  }

  function battleMob(item, pokemon) {
    const name = clean(item.nome ?? pokemon?.nome);
    const terminal = ['morte', 'fugiu', 'capturado'].includes(item.k);
    const slot = item.slot ?? (terminal && name && (!encounter?.pokemon || name === encounter.pokemon)
      ? encounter?.slot : undefined);
    const matching = slot != null && String(slot) === String(encounter?.slot) ? encounter : undefined;
    const level = item.levelSelvagem ?? item.level ?? item.nivel ?? item.nv;
    const shiny = item.shiny ?? pokemon?.shiny;
    const changes = {};
    if (name ?? matching?.pokemon) changes.n = name ?? matching.pokemon;
    if (level != null || matching?.level != null) changes.nv = level ?? matching.level;
    if (shiny != null) changes.sh = shiny;
    if (pokemon?.speciesId != null) changes.speciesId = pokemon.speciesId;
    if (pokemon?.looktype != null) changes.looktype = pokemon.looktype;
    if (pokemon?.lookShiny != null) changes.lookShiny = pokemon.lookShiny;
    changes.speciesId ??= item.speciesId ?? item.pokeId;
    changes.looktype ??= item.looktype ?? item.look;
    changes.lookShiny ??= item.lookShiny;
    for (const field of ['speciesId', 'looktype', 'lookShiny']) {
      if (changes[field] == null) delete changes[field];
    }
    const mob = updateFieldMob(slot, changes, true);
    if (terminal) {
      fieldMobs.delete(null);
      sightings.delete(null);
    }
    return mob;
  }

  function finishCapture(pending, score) {
    if (score != null && trainer && (bestCapture?.trainer !== trainer.name || score > bestCapture.score)) {
      bestCapture = {trainer: trainer.name, details: pending.details, score};
      scheduleUltra();
    }
    if (pending.shiny || score >= 3.5) {
      logPokemon(pending.shiny ? 'shiny_captured' : 'capture',
        {...pending.details, score, timestamp: pending.at}, pending.appearance, pending.where);
    }
  }

  function capture(item) {
    const pokemon = item.pokemon;
    const name = clean(pokemon?.nome);
    if (!name || !trainer) return;
    const details = {pokemon: name, level: number(pokemon.level ?? item.levelSelvagem)};
    const {speciesId, looktype, lookShiny, shiny} = pokemon;
    const appearance = {nome: name, speciesId, looktype, lookShiny, shiny};
    const pending = {details, appearance, where: place(), shiny: Boolean(shiny), at: Date.now()};
    const score = scoreOf(pokemon) ?? scoreOf(item);
    if (score != null) {
      finishCapture(pending, score);
      return;
    }
    const key = pokemon.id == null ? undefined : String(pokemon.id);
    const calculation = calculateScore(pokemon);
    if (key != null && (!pending.shiny || calculation)) {
      if (pendingScores.size >= 24) pendingScores.delete(pendingScores.keys().next().value);
      pendingScores.set(key, pending);
    }
    if (!calculation) {
      if (pending.shiny) finishCapture(pending);
      return;
    }
    const player = trainer.name;
    calculation.then(fallback => {
      if (trainer?.name !== player || (key != null && pendingScores.get(key) !== pending)) return;
      if (key != null && (fallback != null || pending.shiny)) pendingScores.delete(key);
      if (fallback != null || pending.shiny) finishCapture(pending, fallback);
    });
  }

  function resolveScores(state) {
    if (!pendingScores.size || !Array.isArray(state?.pokemons)) return;
    for (const pokemon of state.pokemons) {
      const key = String(pokemon.id);
      const pending = pendingScores.get(key);
      const score = scoreOf(pokemon);
      if (!pending || score == null) continue;
      pendingScores.delete(key);
      if (Date.now() - pending.at < 60000) finishCapture(pending, score);
    }
  }

  function rareDrops(item) {
    if (item.quem !== 'selvagem' || hunts.get(position.huntSlug)?.map !== 'Outland'
      || position.noCentro || position.boss?.arena || position.mistico || position.safari?.dentro
      || position.casa?.dentro || !Array.isArray(item.drops)) return;
    for (const drop of item.drops) {
      const name = clean(drop.nome);
      const known = outlandItems.get(Number(drop.itemId));
      if (!known && !customDrop.test(name ?? '') && !/^(?:raro|lend[aá]ri[oa]|m[ií]tic[oa]|rare|legendary|mythical)$/i.test(drop.raridade ?? '')) continue;
      const pokemon = clean(item.nome);
      const matched = pokemon && encounter?.pokemon === pokemon;
      const id = Number(drop.itemId);
      const catalogItem = itemCatalogById.get(id);
      const visual = gameIcon(itemIcons.get(id) ?? drop.icon ?? catalogItem?.icon ?? catalogItem?.icone);
      const data = {item: name ?? known, quantity: number(drop.qtd), pokemon,
        level: number(item.level ?? item.nivel ?? item.nv) ?? (matched ? encounter.level : undefined), timestamp: Date.now()};
      const where = place();
      if (visual || !Number.isSafeInteger(id)) log('outland_drop', {...data, visual}, where);
      else void logDropWithIcon(id, data, where);
    }
  }

  function activateUltra() {
    if (!ultraRequested || !trainer) return;
    if (document.documentElement.classList.contains('modo-ultra')) {
      ultraRequested = false;
      return;
    }
    const settings = document.getElementById('btn-config');
    if (!settings) return;
    const alreadyOpen = Boolean(document.getElementById('cfg-corpo'));
    if (!alreadyOpen) settings.click();
    document.querySelector('#cfg-corpo [data-cfg-cat="desempenho"]')?.click();
    const toggle = document.getElementById('cfg-ultra');
    if (toggle && toggle.getAttribute('aria-checked') !== 'true') toggle.click();
    if (!toggle || toggle.getAttribute('aria-checked') === 'true') {
      if (!alreadyOpen) document.getElementById('modal-fechar')?.click();
    }
    if (toggle) ultraRequested = false;
  }

  function requestMarketHistory(history, page = 0, received = 0, queued = false) {
    if (!trainer || gameSocket?.readyState !== WebSocket.OPEN) return;
    const previous = marketSync.get(history);
    if (page === 0 && previous && Date.now() < previous.deadline) {
      previous.queued = true;
      return;
    }
    const sync = {page, received, queued, seq: ++marketSequence, deadline: Date.now() + 12_000};
    marketSync.set(history, sync);
    try {
      gameSocket.send(JSON.stringify({t: marketRequests.get(history), pagina: page, seq: sync.seq}));
    } catch {
      marketSync.delete(history);
    }
  }

  function positiveInteger(value) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }

  function marketTimestamp(raw, latest = Date.now() + 300_000) {
    if (raw == null || raw === '') return;
    const value = Number(raw);
    const time = Number.isFinite(value) ? (value < 1_000_000_000_000 ? value * 1000 : value) : Date.parse(raw);
    if (Number.isSafeInteger(time) && time >= 1_000_000_000_000 && time <= latest) return time;
  }

  function listingValues(line) {
    const price = positiveInteger(line.bruto);
    const quantity = ['pokemon', 'casa', 'bicicleta'].includes(line.tipo) || line.casaId || line.bicicletaId
      || line.ficha?.casaId || line.ficha?.bicicletaId ? 1 : positiveInteger(line.qtd ?? line.quantidade ?? line.ficha?.qtd);
    const unitPrice = positiveInteger(line.precoUnitario)
      ?? (quantity && price && price % quantity === 0 ? price / quantity : undefined);
    return {price, quantity, unitPrice};
  }

  function rememberPurchase(order) {
    const id = positiveInteger(order.id);
    const unit = positiveInteger(order.preco);
    const quantity = positiveInteger(order.qtd) ?? 1;
    if (!id || order.t !== 'market.comprar' || !unit || !['gold', 'orb'].includes(order.moeda)) return;
    if (outgoingPurchases.size >= 80) outgoingPurchases.delete(outgoingPurchases.keys().next().value);
    outgoingPurchases.set(id, {price: unit * quantity, unit, quantity, currency: order.moeda, time: Date.now()});
  }

  function recordConfirmedPurchase(event) {
    const id = positiveInteger(event.anuncioId ?? event.id);
    const remembered = outgoingPurchases.get(id);
    const order = remembered && Date.now() - remembered.time <= 120_000 ? remembered : undefined;
    const quantity = positiveInteger(event.qtd) ?? order?.quantity ?? 1;
    const price = positiveInteger(event.total ?? event.bruto) ?? order?.price;
    const currency = event.moeda ?? order?.currency;
    const tracked = trade?.orders.find(entry => entry.id === id);
    const sniped = snipeEntry(id);
    let itemId = positiveInteger(event.itemId) ?? tracked?.itemId ?? sniped?.itemId;
    const item = clean(event.descricao) ?? clean(itemCatalogById.get(itemId)?.nome) ?? tracked?.name ?? sniped?.name;
    if (!id || !positiveInteger(price) || !item || !['gold','orb'].includes(currency)) return;
    outgoingPurchases.delete(id);
    const pokemonId = positiveInteger(event.pokemonId ?? event.ficha?.id)
      ?? tracked?.pokemonId;
    if (!pokemonId) itemId ??= marketItemIdByName(item);
    const ficha = {...tracked?.visual, ...event.ficha};
    ficha.shiny ??= event.shiny;
    const score = pokemonId ? scoreOf(ficha) ?? scoreOf(event) ?? tracked?.score : undefined;
    const look = pokemonId ? portraitLook(ficha, tradeCatalog) : undefined;
    report('market_history', {history: 'purchases', trainer: trainer.name, rows: [{
      id: 'offer:' + id, item, price, currency: currency === 'orb' ? 'gems' : 'coins', timestamp: Date.now(),
      pokemon_id: pokemonId, item_id: itemId, quantity, unit_price: order?.unit, score, look,
      icon: !pokemonId ? sniped?.icon ?? marketItemIcon(event, itemId) : undefined,
      instance_id: positiveInteger(event.casaId ?? event.bicicletaId) ?? sniped?.instanceId,
      level: pokemonId ? number(ficha.level ?? ficha.nivel) : undefined,
      shiny: Boolean(ficha.shiny),
    }]});
  }

  function receiveMarketHistory(packet) {
    const history = packet.aba === 'historico' ? 'sales' : packet.aba === 'historicoCompras' ? 'purchases' : undefined;
    if (!history || !Array.isArray(packet.linhas) || !trainer) return;
    const sync = marketSync.get(history);
    const requested = sync && (packet.seq === sync.seq || packet.seq == null) && (packet.pagina ?? 0) === sync.page;
    if (packet.seq >= 1_000_000_000 && !requested) return;
    const incomplete = [];
    const rows = packet.linhas.slice(0, 120).flatMap(line => {
      const description = clean(line.descricao);
      const pokemon = line.tipo === 'pokemon';
      const levelText = pokemon && description?.match(/\s+(?:nv|lv|lvl|nível|level)\.?\s*(\d[\d.,]*)/i);
      const item = (pokemon && (clean(line.ficha?.nome) ?? (levelText && clean(description.slice(0, levelText.index))))) || description;
      const level = pokemon ? number(line.ficha?.level ?? line.ficha?.nivel ?? levelText?.[1]) : undefined;
      const {price, quantity, unitPrice} = listingValues(line);
      const currency = line.moeda === 'orb' ? 'gems' : line.moeda === 'gold' || line.moeda == null ? 'coins' : undefined;
      const timestamp = marketTimestamp(line.em);
      if (!item || !currency || !Number.isSafeInteger(price) || price < 1 || !Number.isSafeInteger(timestamp) || timestamp < 1) return [];
      const id = line.id == null ? undefined : clean(String(line.id));
      const pokemonId = pokemon ? positiveInteger(line.pokemonId ?? line.ficha?.id) : undefined;
      const speciesId = pokemon ? positiveInteger(line.ficha?.speciesId) : undefined;
      const score = pokemon ? scoreOf(line.ficha) ?? scoreOf(line) : undefined;
      const look = pokemon ? portraitLook(line.ficha ?? {}, tradeCatalog) : undefined;
      const itemId = !pokemon ? positiveInteger(line.itemId ?? line.ficha?.itemId) ?? marketItemIdByName(item) : undefined;
      const icon = !pokemon ? marketItemIcon(line, itemId) : undefined;
      const instanceId = !pokemon ? positiveInteger(line.casaId ?? line.bicicletaId ?? line.ficha?.casaId ?? line.ficha?.bicicletaId) : undefined;
      if (!pokemon && history === 'purchases') {
        const entry = snipeEntry(positiveInteger(line.anuncioId ?? line.listingId ?? line.id));
        if (entry && (!itemId || entry.itemId === itemId) && (!instanceId || entry.instanceId === instanceId)
          && entry.currency === line.moeda && timestamp >= entry.at - 5000
          && quantity && entry.price * quantity === price) confirmSnipePurchase(entry, quantity, timestamp, 'history');
      }
      if (history === 'purchases' && id && !instanceId && (pokemonId || (tradeItem(itemId) && quantity === 1))) {
        const key = JSON.stringify([id, timestamp]);
        tradeReceipts.set(key, {key, id: 'receipt:' + key, pokemonId, itemId, name: item, cost: price, timestamp,
          visual: pokemonId && line.ficha ? tradeVisual(line.ficha) : undefined,
          level, score,
          sourceId: positiveInteger(line.anuncioId ?? line.listingId ?? line.id), currency: currency === 'gems' ? 'orb' : 'gold'});
        if (tradeReceipts.size > 160) tradeReceipts.delete(tradeReceipts.keys().next().value);
      }
      if (history === 'purchases' && timestamp + marketWait > Date.now()) lockMarket(assetKey({pokemonId, itemId}), timestamp + marketWait);
      if (itemId && trade && history === 'purchases') {
        const order = trade.orders.find(entry => tradeConfirmationPending(entry) && entry.id === Number(line.anuncioId ?? id)
          && entry.itemId === itemId && entry.cost === price && (entry.costCurrency ?? entry.currency) === line.moeda && timestamp >= entry.timestamp - 5000);
        if (order) confirmTradePurchase(order.id, undefined, {timestamp, evidence: 'history'});
      }
      if (itemId && trade && history === 'sales') confirmTradeSale(Number(id), undefined, line.liquido, timestamp);
      if (pokemonId && trade) {
        if (history === 'purchases' && trade.orders.some(order => tradeConfirmationPending(order)
          && order.pokemonId === pokemonId && timestamp >= order.timestamp - 5000
          && order.cost === price && (order.costCurrency ?? order.currency) === line.moeda)) confirmTradePurchase(undefined, pokemonId, {timestamp, evidence: 'history'});
        if (history === 'sales' && trade.orders.some(order => order.phase === 'listed'
          && order.pokemonId === pokemonId && timestamp >= order.timestamp && order.currency === line.moeda)) {
          confirmTradeSale(undefined, pokemonId, line.liquido, timestamp);
        }
      }
      const row = {id, item, level, score, look, icon, shiny: Boolean(pokemon && line.ficha?.shiny), price, currency, timestamp,
        pokemon_id: pokemonId, species_id: speciesId, item_id: itemId, instance_id: instanceId, quantity, unit_price: unitPrice};
      if (speciesId && (score == null || !look)) incomplete.push({row, ficha: line.ficha});
      return [row];
    });
    if (history === 'purchases' && rows.length) scheduleAssistant();
    if (rows.length) report('market_history', {history, trainer: trainer.name, rows});
    if (incomplete.length) {
      const socket = gameSocket;
      const name = trainer.name;
      void Promise.resolve(tradeCatalog ?? getScoreCatalog()).then(catalog => {
        if (!catalog || socket !== gameSocket || trainer?.name !== name) return;
        const rows = incomplete.flatMap(({row, ficha}) => {
          const score = row.score ?? pokemonProfile(ficha, catalog).score;
          const look = row.look ?? portraitLook(ficha, catalog);
          return score !== row.score || look !== row.look ? [{...row, score, look}] : [];
        });
        if (rows.length) report('market_history', {history, trainer: name, rows, enriched: true});
      });
    }
    if (!requested) return;
    const received = sync.received + packet.linhas.length;
    if (packet.linhas.length && received < 120 && sync.page < 7
      && (packet.temMais === true || received < Number(packet.total))) {
      requestMarketHistory(history, sync.page + 1, received, sync.queued);
    } else {
      marketSync.delete(history);
      if (sync.queued) requestMarketHistory(history);
    }
  }

  window.addEventListener('idledeck-refresh-market', ({detail}) => {
    if (marketRequests.has(detail)) requestMarketHistory(detail);
  });

  Object.defineProperty(window, 'idleDeckMarketQuotes', {
    value(requestId, cancel) {
      if (cancel) {
        if (marketQuoteQuery?.requestId === requestId) marketQuoteQuery.requestId = null;
        return true;
      }
      if (!inventory || !trainer || !Array.isArray(marketCatalog) || gameSocket?.readyState !== WebSocket.OPEN) return false;
      const items = marketItems();
      report('market_quotes', {requestId, pending: Boolean(items.length), updated: null, items});
      if (!items.length) return true;
      if (marketQuoteQuery?.deadline > Date.now()) {
        marketQuoteQuery.requestId = requestId;
        return true;
      }
      marketQuoteQuery = {requestId, deadline: Date.now() + 10_000};
      try {
        gameSocket.send(JSON.stringify({t: 'market.itens'}));
        return true;
      } catch {
        marketQuoteQuery = undefined;
        report('market_quotes', {requestId, error: 'Não foi possível consultar as cotações do PokéIdle.'});
        return true;
      }
    },
  });

  function gameIcon(path) {
    if (typeof path !== 'string') return;
    const value = path.trim().replace(/^img:/, '');
    const relative = value.startsWith('https://pokeidle.io/') ? value.slice('https://pokeidle.io'.length)
      : value.startsWith('/') ? value : /^(?:assets|img)\//i.test(value) ? '/' + value : '/assets/' + value;
    if (/^\/(?:assets|img)\/(?:[\w%.-]+\/)*[\w%.-]+\.(?:png|webp|gif|jpe?g|svg)$/i.test(relative)
      && !relative.split('/').some(part => part === '.' || part === '..')) return relative;
  }

  function updateMarketFee(state) {
    const value = state?.economia?.taxaMercadoGoldPct;
    if (Number.isFinite(value) && value >= 0 && value <= 100) goldFeePct = value;
  }

  function loadItemIcons() {
    itemIconCatalog ??= fetch('/assets/items-icons.json', {credentials: 'omit', cache: 'force-cache'})
      .then(response => {
        if (!response.ok) throw new Error('Catálogo de sprites indisponível.');
        return response.json();
      })
      .catch(() => {
        itemIconCatalog = undefined;
        return undefined;
      });
    return itemIconCatalog;
  }

  async function logDropWithIcon(id, data, where) {
    const socket = gameSocket;
    const icons = await marketBudget(loadItemIcons(), 1000);
    if (socket === gameSocket) log('outland_drop', {...data, visual: gameIcon(icons?.[id])}, where);
  }

  function updateOwnedPokemon(state) {
    if (!state) return;
    if (state.cheio || Array.isArray(state.pokemons)) ownedPokemon.clear();
    if (Array.isArray(state.automation?.pokemonTravado)) {
      collectionIds = new Set(state.automation.pokemonTravado.map(Number));
    } else if (state.cheio || Object.hasOwn(state, 'automation')) {
      collectionIds.clear();
    }
    for (const pokemon of state.pokemons ?? state.pkMud ?? []) {
      const id = number(pokemon?.id);
      if (!id) continue;
      const previous = ownedPokemon.get(id) ?? {};
      for (const field of ['id', 'speciesId', 'nome', 'apelido', 'level', 'nivel', 'slot', 'shiny',
        'potencia', 'quality', 'qualidade', 'ivs', 'iv', 'ivTotal', 'nota', 'refino', 'refinoTotal',
        'starter', 'heldItemId', 'skinId', 'skin', 'tmAoe', 'tm_aoe', 'tmElemental', 'tm_elemental', 'tmFisico', 'ginasio', 'looktype', 'lookShiny', 'notaPotencial']) {
        if (Object.hasOwn(pokemon, field)) previous[field] = pokemon[field];
      }
      ownedPokemon.set(id, previous);
    }
    for (const id of state.pkFora ?? []) ownedPokemon.delete(Number(id));
  }

  function pokemonLocation(pokemon) {
    if (Number(pokemon.id) === Number(activeId)) return position.noCentro ? 'Equipe' : 'Em campo';
    if (pokemon.slot != null) return 'Equipe';
    if (collectionIds.has(Number(pokemon.id))) return 'Coleção';
  }

  function pokemonProfile(pokemon, catalog, combat) {
    const speciesId = number(pokemon.speciesId);
    const species = catalog?.scoring.get(speciesId);
    const bounded = (value, min, max) => {
      const parsed = Number(String(value ?? '').replace(',', '.'));
      if (value != null && value !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) return parsed;
    };
    const iv = pokemon.iv ?? pokemon.ivTotal ?? (pokemon.ivs && Object.values(pokemon.ivs)
      .reduce((sum, value) => sum + (Number(value) || 0), 0));
    const aoe = pokemon.tmAoe ?? pokemon.tm_aoe;
    const zMove = pokemon.tmElemental ?? pokemon.tm_elemental;
    const level = number(pokemon.level ?? pokemon.nivel);
    const combatSpecies = catalog?.combatSpecies.get(speciesId);
    let pvePower;
    let pvpPower = bounded(pokemon.ginasio?.poder, 1, Number.MAX_SAFE_INTEGER);
    if (combat && combatSpecies && pokemon.ivs && level) {
      try {
        const fighter = {...pokemon, level, tmElemental: zMove};
        pvePower = bounded(combat.poderNoNivel(fighter, combatSpecies, level), 1, Number.MAX_SAFE_INTEGER);
        pvpPower ??= bounded(combat.poderNoGinasio(fighter, combatSpecies), 1, Number.MAX_SAFE_INTEGER);
      } catch {}
    }
    let score = scoreOf(pokemon);
    if (score == null && species) {
      try { score = scoreOf({nota: catalog.notaDePokemon(pokemon, species)}); } catch {}
    }
    return {
      id: number(pokemon.id), speciesId, level, pvePower, pvpPower,
      name: clean(pokemon.nome ?? species?.nome ?? species?.name), nickname: clean(pokemon.apelido),
      shiny: Boolean(pokemon.shiny), power: bounded(pokemon.potencia, 1, 5), rarity: species?.rarity,
      quality: bounded(pokemon.quality ?? pokemon.qualidade, 0.1, 4),
      iv: bounded(iv, 0, 192), score, potential: scoreOf({nota: pokemon.notaPotencial}),
      refinement: bounded(pokemon.refinoTotal ?? pokemon.refino, 0, 100),
      aoe: aoe == null ? undefined : Number(Boolean(aoe)), zMove: zMove == null ? undefined : Number(Boolean(zMove)),
    };
  }

  function portraitLook(pokemon, catalog) {
    const speciesId = Number(pokemon.speciesId);
    const species = catalog?.scoring.get(speciesId);
    const base = pokemon.looktype ?? species?.looktype;
    const dex = species?.dex ?? species?.dexNumber;
    return number(pokemon.shiny
      ? pokemon.lookShiny ?? shinyLooksOutland?.[speciesId] ?? shinyLooks?.[dex] ?? shinyLooks?.[speciesId] ?? base : base);
  }

  function pokemonPortrait(pokemon, catalog) {
    const look = portraitLook(pokemon, catalog);
    if (!look) return;
    if (!pokemonPortraits.has(look)) {
      if (pokemonPortraits.size >= 96) pokemonPortraits.delete(pokemonPortraits.keys().next().value);
      pokemonPortraits.set(look, renderPokemonPortrait(look).then(portrait => {
        if (!portrait) pokemonPortraits.delete(look);
        return portrait;
      }));
    }
    return pokemonPortraits.get(look);
  }

  function publishActivePokemon() {
    if (!trainer) return;
    const pokemon = !position.noCentro && ownedPokemon.get(number(activeId));
    const signature = pokemon ? JSON.stringify(pokemon) : '';
    if (activePokemonRequest?.signature === signature && Date.now() < activePokemonRequest.retryAt) return;
    const samePokemon = activePokemonRequest?.id === pokemon?.id;
    const request = {signature, id: pokemon?.id, retryAt: Infinity};
    activePokemonRequest = request;
    if (!pokemon) {
      report('active_pokemon', {pokemon: null});
      return;
    }
    const snapshot = {...pokemon};
    const send = (profile, portrait) => {
      report('active_pokemon', {pokemon: profile.name ? {
        name: profile.name, level: profile.level, shiny: profile.shiny, portrait,
        score_millis: profile.score == null ? undefined : Math.round(profile.score * 1000),
      } : null});
    };
    const profile = pokemonProfile(snapshot);
    const portrait = pokemonPortrait(snapshot);
    const catalog = !profile.name || profile.score == null || !portrait ? getScoreCatalog() : undefined;
    if (!samePokemon || !portrait || !profile.name) send(profile);
    void (async () => {
      const knownSprite = await portrait;
      if (activePokemonRequest !== request) return;
      if (catalog && knownSprite && profile.name) send(profile, knownSprite);
      const details = await catalog;
      if (activePokemonRequest !== request) return;
      const resolved = details ? pokemonProfile(snapshot, details) : profile;
      const sprite = knownSprite ?? await pokemonPortrait(snapshot, details);
      if (activePokemonRequest !== request) return;
      send(resolved, sprite);
      if (!resolved.name || resolved.score == null || !sprite) request.retryAt = Date.now() + 30_000;
    })();
  }

  async function renderPokemonPortrait(look) {
    try {
      const {carregarOutfit, quadrosDe} = await import('/sprites.mjs');
      const sprite = await carregarOutfit(look);
      const frame = sprite && quadrosDe(sprite, 3)?.[0];
      const page = frame && sprite.imagens?.[frame.pagina];
      if (!page || !frame.w || !frame.h) return;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 56;
      const context = canvas.getContext('2d');
      const scale = Math.min(1, 56 / frame.w, 56 / frame.h);
      const width = Math.max(1, Math.round(frame.w * scale));
      const height = Math.max(1, Math.round(frame.h * scale));
      context.imageSmoothingEnabled = false;
      context.drawImage(page, frame.x, frame.y, frame.w, frame.h, (56 - width) >> 1, (56 - height) >> 1, width, height);
      return canvas.toDataURL('image/png');
    } catch {}
  }

  async function logPokemon(event, data, pokemon, where) {
    const name = trainer?.name;
    const socket = gameSocket;
    let work = pokemonPortrait(pokemon);
    if (!work || event === 'shiny_seen' && !pokemon.lookShiny && !pokemon.speciesId) {
      const catalog = await marketBudget(getScoreCatalog(), 2800);
      if (catalog && !pokemon.speciesId) {
        const key = comparableName(pokemon.nome).replace(/^shiny\s+/, '');
        const species = [...catalog.scoring.values()].find(entry => comparableName(entry.name ?? entry.nome) === key);
        if (species) pokemon = {...pokemon, speciesId: species.pokeId};
      }
      work = pokemonPortrait(pokemon, catalog) ?? work;
    }
    const visual = await marketBudget(work, 4500);
    if (name === trainer?.name && socket === gameSocket) log(event, {...data, visual}, where);
  }

  const pokemonMarketDay = 86_400_000;
  const comparableName = name => name?.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();

  function pokemonMarketBounds({level, score}) {
    return {
      nivelMin: level ? Math.max(1, Math.floor(level * 0.8)) : undefined,
      nivelMax: level ? Math.max(1, Math.ceil(level * 1.2)) : undefined,
      notaMin: score == null ? undefined : Math.max(0, Math.round((score - 1.2) * 1000) / 1000),
      notaMax: score == null ? undefined : Math.min(10, Math.round((score + 1.2) * 1000) / 1000),
    };
  }

  function pokemonMarketSpecies(ficha, current) {
    const speciesId = number(ficha.speciesId);
    return speciesId && current.speciesId ? speciesId === current.speciesId
      : comparableName(clean(ficha.nome)) === comparableName(current.name);
  }

  function marketListingDate(line, now) {
    const raw = line.criadoEm ?? line.publicadoEm ?? line.anunciadoEm ?? line.listadoEm ?? line.createdAt ?? line.em;
    return marketTimestamp(raw, now);
  }

  function completePokemonMarket(query) {
    if (!query.pending.size && !query.listingPending) void finishPokemonMarket(query);
  }

  function finishMarketListings(query, incomplete = false) {
    if (marketListingRequest?.query === query) {
      clearTimeout(marketListingRequest.timeout);
      marketListingRequest = undefined;
    }
    query.listingsIncomplete ||= incomplete;
    query.listingPending = false;
    completePokemonMarket(query);
  }

  function sendMarketListings(query) {
    if (pokemonMarketQuery !== query || !query.listingPending) return;
    if (!query.listingPages.length) return finishMarketListings(query);
    if ((tradeRequest?.aba === 'vitrine' && tradeRequest.expires > Date.now()) || tradeFeedBusy()) {
      setTimeout(() => sendMarketListings(query), 300);
      return;
    }
    const {page, scope, filters} = query.listingPages.shift();
    const exact = scope === 'species';
    const seq = ++marketSequence;
    marketListingRequest = {query, seq, page, scope, filters, timeout: setTimeout(() => {
      if (marketListingRequest?.seq !== seq) return;
      marketListingRequest = undefined;
      query.listingsIncomplete = true;
      sendMarketListings(query);
    }, 3000)};
    try {
      marketListingSend(JSON.stringify({
        t: 'market.listar', seq, pagina: page, tipo: 'pokemon', moeda: '', ordem: 'recentes',
        busca: exact && !query.profile.speciesId ? query.pokemon.nome : '',
        especieId: exact ? query.profile.speciesId ?? 0 : 0,
        soShiny: query.profile.shiny, soP5: query.profile.power === 5, ...filters,
      }));
    } catch {
      clearTimeout(marketListingRequest?.timeout);
      marketListingRequest = undefined;
      finishMarketListings(query, true);
    }
  }

  function receiveMarketListings(packet, event) {
    const request = marketListingRequest;
    if (!request) return;
    const tagged = packet.seq === request.seq;
    if (!tagged && (packet.seq != null || (packet.pagina ?? 0) !== request.page)) return;
    if (!tagged && request.scope === 'species' && packet.linhas?.length
      && !packet.linhas.some(line => line.ficha && pokemonMarketSpecies(line.ficha, request.query.profile))) return;
    if (tagged) event.stopImmediatePropagation();
    clearTimeout(request.timeout);
    marketListingRequest = undefined;
    const {query, page, scope, filters} = request;
    if (pokemonMarketQuery !== query || !query.listingPending) return;
    if (!Array.isArray(packet.linhas)) {
      query.listingsIncomplete = true;
      return sendMarketListings(query);
    }
    const now = Date.now() - serverOffset;
    for (const line of packet.linhas) {
      const {ficha, moeda: currency} = line;
      const price = positiveInteger(line.preco);
      if (line.tipo !== 'pokemon' || !ficha || !price || !['gold', 'orb'].includes(currency)
        || ficha.leilao || line.leilao || line.contaBanida || (line.estado && line.estado !== 'aberto')
        || (line.expiraEm > 0 && line.expiraEm <= now)
        || line.vendedor === trainer.name || number(ficha.id) === query.profile.id) continue;
      const sameSpecies = pokemonMarketSpecies(ficha, query.profile);
      if (scope === 'species' && !sameSpecies) continue;
      if (Boolean(ficha.shiny) !== query.profile.shiny) continue;
      const key = currency + '/' + String(line.id ?? [ficha.id, price].join('/'));
      if (query.listingsSeen.has(key)) continue;
      query.listingsSeen.add(key);
      query.listings.push({ficha: {...ficha, nota: scoreOf(ficha) ?? scoreOf(line)},
        currency, price, sameSpecies, listedAt: marketListingDate(line, now)});
    }
    const more = packet.temMais === true || (page + 1) * (packet.porPagina || 24) < packet.total;
    if (more && tagged && page < 1) query.listingPages.push({scope, filters, page: page + 1});
    sendMarketListings(query);
  }

  function sendPokemonMarketPage(query, currency, page) {
    const seq = ++marketSequence;
    query.pending.set(seq, {currency, page});
    try {
      gameSocket.send(JSON.stringify({
        t: 'market.historicoGlobal', seq, pagina: page, moeda: currency,
        ...(query.itemId ? {tipo: 'item', itemId: query.itemId} : {
          tipo: 'pokemon', busca: query.pokemon.nome, ...(query.pokemon.shiny ? {soShiny: 1} : {}), ...(Number(query.pokemon.potencia) === 5 ? {soP5: 1} : {}),
        }),
      }));
    } catch {
      query.pending.delete(seq);
      query.failed.add(currency);
    }
  }

  async function marketBudget(work, time) {
    let timeout;
    try {
      return await Promise.race([work, new Promise(resolve => { timeout = setTimeout(resolve, time); })]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async function finishPokemonMarket(query) {
    clearTimeout(query.timeout);
    if (query.itemId) {
      pokemonMarketQuery = undefined;
      report('pokemon_market', {requestId: query.requestId, itemId: query.itemId,
        sales: query.sales, quotes: assistantMarketQuote?.[query.itemId] && {
          coins: {lowest: positiveInteger(assistantMarketQuote[query.itemId].minGold), time: assistantQuoteTime},
          gems: {lowest: positiveInteger(assistantMarketQuote[query.itemId].minOrb), time: assistantQuoteTime},
        }, incomplete: [...query.failed]});
      return;
    }
    const catalog = query.catalog ?? await marketBudget(getScoreCatalog(), 1800);
    if (pokemonMarketQuery !== query) return;
    marketCombat ??= import('/shared/ginasios.mjs').catch(() => undefined);
    const [portrait, potential, combat] = await Promise.all([
      marketBudget(pokemonPortrait(query.pokemon, catalog), 1200),
      marketBudget(catalog?.potential, 800),
      marketBudget(marketCombat, 1200),
    ]);
    if (pokemonMarketQuery !== query) return;
    const profileOf = pokemon => {
      const profile = pokemonProfile(pokemon, catalog, combat);
      profile.look = portraitLook(pokemon, catalog);
      if (potential && profile.potential == null) {
        try { profile.potential = scoreOf({nota: potential(pokemon)}); } catch {}
      }
      return profile;
    };
    const profile = profileOf(query.pokemon);
    profile.gemsOnly = profile.shiny || Boolean(catalog?.pokemonSoEmGemas?.(query.pokemon));
    profile.location = pokemonLocation(query.pokemon) ?? (query.ownListing ? 'Anunciado' : 'Reserva');
    pokemonMarketQuery = undefined;
    const sales = query.sales.map(({ficha, ...line}) => ({...profileOf(ficha), ...line}));
    const listings = query.listings.map(({ficha, ...line}) => ({...profileOf(ficha), ...line}));
    report('pokemon_market', {requestId: query.requestId, profile, portrait, sales, listings, rules: {...pokemonMarketRules, goldFeePct},
      ownListing: query.ownListing, bounds: query.bounds ?? pokemonMarketBounds(profile), listingsIncomplete: query.listingsIncomplete, incomplete: [...query.failed]});
  }

  function receivePokemonMarket(packet) {
    const query = pokemonMarketQuery;
    const request = query?.pending?.get(packet.seq);
    if (!request || request.page !== (packet.pagina ?? 0)) return;
    const {currency, page} = request;
    query.pending.delete(packet.seq);
    if (!Array.isArray(packet.linhas)) {
      query.failed.add(currency);
    } else {
      const now = Date.now();
      const cutoff = now - (query.itemId ? 30 : 90) * pokemonMarketDay;
      const current = query.profile;
      for (const line of packet.linhas) {
        const ficha = line.ficha;
        const {price, quantity, unitPrice} = listingValues(line);
        const time = marketTimestamp(line.em);
        if ((line.moeda ?? 'gold') !== currency || !price
          || !Number.isSafeInteger(time) || time < cutoff || time > now) continue;
        if (query.itemId) {
          if (line.tipo !== 'item' || (line.itemId != null && Number(line.itemId) !== query.itemId)) continue;
          const id = line.id == null ? undefined : [currency, line.id, time].join('/');
          if (id && query.seen.has(id)) continue;
          if (id) query.seen.add(id);
          query.sales.push({currency, price, time, quantity, unitPrice});
          continue;
        }
        if (line.tipo !== 'pokemon' || !ficha || ficha.leilao || line.contaBanida
          || Boolean(ficha.shiny) !== current.shiny || !pokemonMarketSpecies(ficha, current)) continue;
        const key = currency + '/' + String(line.id ?? [time, price, ficha.id].join('/'));
        if (query.seen.has(key)) continue;
        query.seen.add(key);
        query.sales.push({ficha: {...ficha, nota: scoreOf(line) ?? ficha.nota},
          currency, price, time, sameSpecies: true});
      }
      const withinWindow = packet.linhas.some(line => marketTimestamp(line.em) >= cutoff);
      const count = query.sales.filter(sale => sale.currency === currency).length;
      if (packet.temMais && page < (query.itemId ? 4 : 9) && count < (query.itemId ? 45 : 80)
        && (withinWindow || (!query.itemId && !packet.linhas.length))) sendPokemonMarketPage(query, currency, page + 1);
    }
    completePokemonMarket(query);
  }

  function sendPokemonSelection(requestId) {
    const pokemon = [];
    for (const entry of ownedPokemon.values()) {
      const location = assistantListings?.items.some(listing => listing.pokemonId === entry.id)
        ? 'Anunciado' : pokemonLocation(entry);
      if (!clean(entry.nome)) continue;
      const {id, name, nickname, level, shiny, score} = pokemonProfile(entry);
      pokemon.push({id, name, nickname, level, shiny, score, location: location ?? 'Reserva'});
    }
    for (const {pokemonId, name, level, shiny} of assistantListings?.items ?? []) {
      if (pokemonId && !ownedPokemon.has(pokemonId)) pokemon.push({id: pokemonId, name, level, shiny, location: 'Anunciado'});
    }
    report('pokemon_market', {requestId, pokemon});
    if (pokemon.some(entry => entry.score == null)) {
      const socket = gameSocket;
      void getScoreCatalog()?.then(catalog => {
        if (!catalog || socket !== gameSocket || gameSocket?.readyState !== WebSocket.OPEN) return;
        const scores = pokemon.filter(entry => entry.score == null).flatMap(({id}) => {
          const entry = ownedPokemon.get(id);
          const score = entry && pokemonProfile(entry, catalog).score;
          return score == null ? [] : [{id, score}];
        });
        if (scores.length) report('pokemon_market', {requestId, scores});
      });
    }
  }

  async function sendPokemonPortraits(requestId, ids, byLook) {
    const socket = gameSocket;
    let catalog;
    const portraits = await Promise.all(ids.map(async id => {
      const entry = byLook ? {looktype: id} : ownedPokemon.get(id);
      if (!entry) return {id};
      let work = pokemonPortrait(entry);
      if (!work) {
        catalog ??= marketBudget(getScoreCatalog(), 1800);
        work = pokemonPortrait(entry, await catalog);
      }
      const portrait = await marketBudget(work, 3500);
      return {id, portrait};
    }));
    if (socket === gameSocket && socket.readyState === WebSocket.OPEN) {
      report('pokemon_market', {requestId, portraits});
    }
  }

  Object.defineProperty(window, 'idleDeckPokemonMarket', {
    value(requestId, pokemonId, cancel, portraitIds, itemId, byLook) {
      if (cancel) {
        if (pokemonMarketQuery?.requestId === requestId) {
          clearTimeout(pokemonMarketQuery.timeout);
          if (marketListingRequest?.query === pokemonMarketQuery) {
            clearTimeout(marketListingRequest.timeout);
            marketListingRequest = undefined;
          }
          pokemonMarketQuery = undefined;
        }
        return true;
      }
      if (!pokemonMarketReady || !trainer || gameSocket?.readyState !== WebSocket.OPEN) return false;
      if (Array.isArray(portraitIds)) {
        void sendPokemonPortraits(requestId, portraitIds, byLook);
        return true;
      }
      clearTimeout(pokemonMarketQuery?.timeout);
      pokemonMarketQuery = undefined;
      if (pokemonId == null && itemId == null) {
        sendPokemonSelection(requestId);
        return true;
      }
      const ownListing = assistantListings?.items.find(entry => entry.pokemonId === pokemonId);
      const pokemon = ownListing && assistantListedPokemon.get(pokemonId) || ownedPokemon.get(pokemonId);
      if (itemId != null ? !itemCatalogById.has(itemId) : !pokemon || !clean(pokemon.nome)) {
        report('pokemon_market', {requestId, error: itemId == null
          ? 'Este Pokémon saiu da lista de ativos da conta.' : 'Este item saiu do catálogo do Mercado.'});
        return true;
      }
      if (itemId != null && Date.now() - assistantQuoteTime > 60_000) {
        try { gameSocket.send(JSON.stringify({t: 'market.itens'})); } catch {}
      }
      const query = {requestId, itemId, ownListing, pokemon: pokemon && {...pokemon}, profile: pokemon && pokemonProfile(pokemon),
        pending: new Map(), sales: [], seen: new Set(), failed: new Set(),
        listingPending: itemId == null, listings: [], listingsSeen: new Set()};
      pokemonMarketQuery = query;
      if (query.listingPending) {
        void marketBudget(getScoreCatalog(), 1800).then(catalog => {
          if (pokemonMarketQuery !== query || !query.listingPending) return;
          query.catalog = catalog;
          query.profile = pokemonProfile(query.pokemon, catalog);
          query.bounds = pokemonMarketBounds(query.profile);
          const {notaMin, notaMax, nivelMin, nivelMax} = query.bounds;
          query.listingPages = [{scope: 'species', page: 0}];
          if (notaMin != null) query.listingPages.push({scope: 'score', page: 0,
            filters: {notaMin: String(notaMin), notaMax: String(notaMax)}});
          if (nivelMin != null) query.listingPages.push({scope: 'level', page: 0,
            filters: {nivelMin: String(nivelMin), nivelMax: String(nivelMax)}});
          sendMarketListings(query);
        });
      }
      for (const currency of ['gold', 'orb']) sendPokemonMarketPage(query, currency, 0);
      if (!query.pending.size && !query.listingPending) completePokemonMarket(query);
      else query.timeout = setTimeout(() => {
        for (const {currency} of query.pending.values()) query.failed.add(currency);
        query.pending.clear();
        if (query.listingPending) finishMarketListings(query, true);
        else completePokemonMarket(query);
      }, 9_000);
      return true;
    },
  });

  async function receiveMarketQuotes(packet) {
    const query = marketQuoteQuery;
    marketQuoteQuery = undefined;
    if (query?.requestId == null || !inventory || !marketCatalog) return;
    const summary = packet.resumo;
    const averages = packet.medias;
    const isRecord = value => value != null && typeof value === 'object' && !Array.isArray(value);
    if ((!isRecord(summary) && summary != null) || (!isRecord(averages) && averages != null)
      || (!Object.hasOwn(packet, 'resumo') && !Object.hasOwn(packet, 'medias'))) {
      report('market_quotes', {requestId: query.requestId, error: 'O Mercado do PokéIdle retornou uma resposta inválida.'});
      return;
    }
    const catalog = marketCatalog;
    itemIconNormalizer ??= import('/shared/icone-item.mjs').then(module => module.caminhoIconeRel).catch(() => undefined);
    const [icons, normalizeIcon] = await marketBudget(Promise.all([loadItemIcons(), itemIconNormalizer]), 700)
      ?? [undefined, undefined];
    if (catalog !== marketCatalog) return;
    report('market_quotes', {requestId: query.requestId, updated: Date.now(), goldFeePct, items: marketItems(summary, averages, icons, normalizeIcon)});
  }

  function itemMarketQuote(summary, averages, id, currency) {
    const positive = value => Number.isFinite(value) && value > 0 ? value : null;
    const lowest = positive(summary?.[id]?.[currency === 'gold' ? 'minGold' : 'minOrb']);
    const average = positive(averages?.[id]?.[currency]?.media);
    const volume = positive(averages?.[id]?.[currency]?.unidades);
    return lowest || average ? {lowest, average, volume} : null;
  }

  function marketItems(summary, averages, icons, normalizeIcon) {
    const items = [];
    const iconPaths = (id, item) => [...new Set([icons?.[id], itemIcons.get(id), item?.icon, item?.icone]
      .flatMap(path => {
        if (typeof path !== 'string') return [];
        return [gameIcon(path), gameIcon(normalizeIcon?.(path))].filter(Boolean);
      }))];
    for (const [id, item] of itemCatalogById) {
      if (item.categoria === 'casa' || item.categoria === 'bicicleta' ||
        (item.id >= 70040 && item.id <= 70044) || (item.id >= 70080 && item.id <= 70084)) continue;
      const stock = inventory[item.id];
      if (!Number.isSafeInteger(stock) || stock <= 0) continue;
      const locked = verifiedQuantity(inventoryLocks?.[item.id]) ?? 0;
      const quantity = Math.max(0, stock - locked);
      const name = clean(item.nome);
      if (quantity && name) items.push({
        id, name, quantity, icons: iconPaths(id, item),
        gold: itemMarketQuote(summary, averages, id, 'gold'), orb: itemMarketQuote(summary, averages, id, 'orb'),
      });
    }
    for (const [category, state, base, label] of [
      ['casa', houses, 70040, 'Casa'], ['bicicleta', bicycles, 70080, 'Bicicleta'],
    ]) {
      const entries = Array.isArray(state?.lista) ? [...state.lista] : [];
      if (category === 'bicicleta' && state?.equipada != null && !entries.some(entry => entry?.id === state.equipada)) {
        entries.push({id: state.equipada, rar: state.equipadaRar});
      }
      for (const entry of entries) {
        const instanceId = number(entry?.id);
        const rarity = assetRarities.indexOf(entry?.rar);
        if (!instanceId || rarity === -1) continue;
        const id = base + rarity;
        const item = itemCatalogById.get(id);
        const type = clean(item?.nome) ?? label + ' ' + ['comum', 'incomum', 'rara', 'mítica', 'lendária'][rarity];
        const note = entry.anunciada ? 'Anunciada' : category === 'casa'
          ? (entry.emUso !== false || instanceId === Number(state.dentro) ? 'Em uso' : undefined)
          : (instanceId === Number(state.equipada) ? 'Equipada' : undefined);
        const icons = [...iconPaths(id, item), '/img/itens/' + category + '-' + entry.rar + '.png'];
        items.push({id, instanceId, name: type + ' #' + instanceId, quantity: 1, icons, note,
          gold: itemMarketQuote(summary, averages, id, 'gold'), orb: itemMarketQuote(summary, averages, id, 'orb')});
      }
    }
    return items;
  }

  function updateMarketInventory(state, full = state?.cheio) {
    if (!state) return;
    if (full || Object.hasOwn(state, 'items')) inventory = state.items ?? {};
    if (full || Object.hasOwn(state, 'automation')) inventoryLocks = state.automation?.itensPresos;
    if (full || Object.hasOwn(state, 'casa')) houses = state.casa;
    if (full || Object.hasOwn(state, 'bicicleta')) bicycles = state.bicicleta;
  }

  function receive(event) {
    const text = event.data;
    if (typeof text !== 'string' || text.length > 6_000_000) return;
    const firstKind = /^\s*\{\s*"t"\s*:\s*"([\w.]+)"/.exec(text)?.[1];
    const kind = firstKind ?? /"t"\s*:\s*"(batalha|campo(?:\.init)?|estado|welcome|market|erro)"/.exec(text)?.[1];
    if (!/^(batalha|campo(?:\.init)?|estado|welcome|market|erro)$/.test(kind)) return;
    if (kind === 'erro' && !trade?.enabled && !snipe?.enabled && !snipe?.log.some(entry => snipePending.has(entry.status))) return;
    if (kind === 'batalha') {
      markCombat();
      if (!/"(?:hunt|levelup|capturado|spawn|bola|morte|fugiu|market(?:Vendido|Comprado(?:Lote)?|Criado|Cancelado|Editado|Estendido|Expirou|Devolvido(?:Colecao)?)|mktSorteio|tfaPedir|evento|diaSazonal)"/.test(text)) return;
    }
    if (kind === 'market' && !tradeRequest && !tradeFeedRequest && !snipeRequest && !/"aba"\s*:\s*"(?:historico(?:Compras)?|meus|criado)"/.test(text)
      && (!(marketQuoteQuery || (pokemonMarketQuery?.itemId || Date.now() - assistantQuoteTime >= 60_000))
        || !/"aba"\s*:\s*"itens"/.test(text))
      && (!marketListingRequest || !/"aba"\s*:\s*"vitrine"/.test(text))
      && (!pokemonMarketQuery || !/"aba"\s*:\s*"historicoGlobal"/.test(text))) return;
    const needsEncounterDetails = encounter?.slot != null && (!encounter.pokemon || encounter.level == null);
    if (kind === 'campo' && !/"(?:mobs|fora|centro)"\s*:/.test(text)) return;
    if (kind === 'estado' && !/"(?:cheio|huntSlug|noCentro|casa|bicicleta|boss|safari|mistico|activeId|pkMud|pkFora|pokemons|gold|orbs|diamonds|nick|xp|xpProximo|balls|items|automation|economia|tfa|loja|evento|diaSazonal|servidorAgora)"\s*:/.test(text)
      && (!pendingScores.size || !text.includes('"pokemons"'))) return;
    let packet;
    try { packet = JSON.parse(text); } catch { return; }
    if (packet.t !== kind) return;
    if (Number.isSafeInteger(packet.servidorAgora) && packet.servidorAgora > 0) serverOffset = Date.now() - packet.servidorAgora;
    if (kind === 'erro') {
      const message = String(packet.chave ?? packet.msg ?? '');
      if (/devagar|flood|rate.?limit|too many requests/i.test(message + ' ' + (packet.msg ?? ''))) {
        const now = Date.now();
        tradeBackoff = now < tradeBackoffUntil + 5 * 60_000 ? Math.min(tradeBackoff * 2, 120_000) : 30_000;
        tradeBackoff = Math.max(30_000, tradeBackoff);
        tradeBackoffUntil = now + tradeBackoff;
        showTradeStage('cooldown', 'O Mercado pediu um intervalo entre consultas.');
        scheduleTrade(tradeBackoff);
        scheduleTradeFeed(tradeBackoff);
        scheduleSnipe(tradeBackoff);
      } else if (message.startsWith('market.sorteio')) {
        const id = positiveInteger(packet.anuncioId ?? packet.id);
        if (id && !/SemCoins|SemGemas/.test(message)) {
          const draw = {id, fase: message === 'market.sorteioPerdeu' ? 'fim' : 'entrou',
            perdeu: message === 'market.sorteioPerdeu'};
          reconcileTradeDraw(draw);
          reconcileSnipeDraw(draw);
        } else if (id && snipeEntry(id)) {
          updateSnipeAttempt(snipeEntry(id), {status: 'failed', reason: 'Saldo recusado pelo Mercado', changedAt: Date.now()});
          scheduleSnipe();
        }
      }
      return;
    }
    if (kind === 'welcome') {
      const state = packet.estado;
      updateMarketInventory(state, true);
      marketCatalog = packet.mercado?.catalogo;
      const purchaseHold = packet.mercado?.cooldownCompraMs;
      tradePurchaseHold = Number.isSafeInteger(purchaseHold) && purchaseHold >= 0 ? purchaseHold : 120_000;
      goldFeePct = packet.mercado?.taxaGoldPct ?? 15;
      pokemonMarketRules = {goldMinimum: positiveInteger(packet.mercado?.precoMinGold) ?? 2,
        orbMinimum: positiveInteger(packet.mercado?.precoMinOrb) ?? 2, dailyFee: positiveInteger(packet.mercado?.taxaDiaria) ?? 100_000,
        daysMin: positiveInteger(packet.mercado?.diasMin) ?? 1, daysMax: positiveInteger(packet.mercado?.diasMax) ?? 30};
      updateMarketFee(state);
      itemCatalogById = new Map((Array.isArray(marketCatalog) ? marketCatalog : [])
        .filter(item => Number.isInteger(item?.id) && item.id > 0).map(item => [item.id, item]));
      itemIcons = new Map((packet.itensNossos ?? []).map(item => [item.id, item.icon]));
      publishRotomCatalog();
      shinyLooks = packet.shinyLooks;
      shinyLooksOutland = packet.shinyLooksOutland;
      ownedPokemon.clear();
      collectionIds.clear();
      updateOwnedPokemon(state);
      pokemonMarketReady = Boolean(state);
      clearTimeout(pokemonMarketQuery?.timeout);
      pokemonMarketQuery = undefined;
      marketQuoteQuery = undefined;
      assistantTrainerId = positiveInteger(state?.id);
      heldOffers.clear();
      tradeRequest = tradeStatus = tradeStage = tradePreview = tradeExchange = undefined;
      tradeCycle = 0;
      tradeExchangeAt = tradeExchangeRequestedAt = 0;
      tradeSelectionTurn = true;
      tradeLastReceiptCheck = 0;
      tradeWatchAt = 0;
      resetTradeFeed();
      marketChanges.clear();
      tradeReceipts.clear();
      tradePages.clear();
      tradeLastPages.clear();
      tradeSalesCache.clear();
      tradeListingsCache.clear();
      tradeDeferred = undefined;
      tradeCandidates = [];
      tradeScan = undefined;
      pendingListingAction = listingActionStatus = undefined;
      tradeProtection = state?.tfa?.pedir;
      tradeSeen.clear();
      tradeItemSeen.clear();
      tradeActivity = [];
      trade = undefined;
      if (assistantTrainerId) {
        try {
          trade = JSON.parse(localStorage.getItem(tradeKey()) ?? 'null');
          for (const [key, entry] of JSON.parse(localStorage.getItem(tradeKey() + '.evaluated') ?? '[]').slice(-120)) {
            if (entry?.at > Date.now() - tradeLogRetention) tradeSeen.set(key, entry);
          }
        } catch {}
        if (!Array.isArray(trade?.orders)) trade = {enabled: false, orders: []};
        if (Number.isSafeInteger(trade.margin) && trade.margin >= 0 && trade.margin <= 10_000) {
          trade.pokemonMargin ??= trade.margin;
          trade.itemMargin ??= trade.margin;
        }
        try {
          const entries = JSON.parse(localStorage.getItem(tradeKey() + '.activity') ?? '[]');
          if (Array.isArray(entries)) tradeActivity = entries.filter(entry => typeof entry?.message === 'string'
            && typeof entry.stage === 'string' && entry.at >= Date.now() - tradeLogRetention).slice(-tradeActivityLimit);
        } catch {}
        if (trade.orders.some(order => order.pokemonId)) loadTradeCatalog();
        scheduleTrade(6000);
        scheduleTradeFeed();
      }
      assistantSignature = undefined;
      assistantMarketQuote = undefined;
      tradeItemQuotes = undefined;
      assistantListings = undefined;
      assistantListingsCheckedAt = undefined;
      assistantQuoteTime = 0;
      assistantListingRequest = 0;
      assistantListedPokemon.clear();
      void loadItemIcons().then(icons => {
        assistantIcons = icons;
        scheduleAssistant();
      });
      identify(state?.nick, state?.level);
      snipeFragments = new Set([packet.casas?.fragmento?.itemId, packet.bicicletas?.fragmento?.itemId, packet.shinyStone?.fragmentoId]
        .map(positiveInteger).filter(Boolean));
      loadSnipe();
      scheduleAssistant();
      if (trainer) report('connected', {name: trainer.name});
      eventSignature = undefined;
      publishGlobalEvent(state, true);
      seasonalSignature = activePokemonRequest = undefined;
      publishSeasonalDay(state, true);
      marketSync.clear();
      setTimeout(() => {
        refreshAssistantListings();
        for (const history of marketRequests.keys()) requestMarketHistory(history);
      }, 0);
      publishBalances(state, true);
      updateRotomVip(state, true);
      updateUltraStats(state, true);
      activeId = undefined;
      team.clear();
      matchupSignature = undefined;
      matchupRequest = undefined;
      document.documentElement?.removeAttribute(matchupsAttribute);
      matchupCatalog = packet.tabelaTipos && {
        chart: packet.tabelaTipos,
        hunts: (packet.hunts ?? []).map(hunt => [hunt.slug, (hunt.especies ?? []).map(entry => Number(entry.pokeId))]),
      };
      updateTeam(state);
      hunts = new Map((packet.hunts ?? []).map(entry => [entry.slug, {nome: clean(entry.nome), map: huntMap(entry)}]));
      outlandTiers = new Map((Array.isArray(packet.outlandTiers) ? packet.outlandTiers : [])
        .map(entry => [number(entry.tier), {label: clean(entry.rotulo), level: number(entry.nivel)}]));
      for (const [id, title] of [
        [packet.casas?.fragmento?.itemId, 'Fragmento de Chave'],
        [packet.shinyStone?.fragmentoId, 'Fragmento de Pedra Brilhante'],
        [packet.bicicletas?.fragmento?.itemId, 'Fragmento de Bicicleta'],
      ]) {
        if (Number.isInteger(id)) outlandItems.set(id, title);
      }
      position = {};
      sightings.clear();
      fieldMobs.clear();
      pendingScores.clear();
      updatePosition(state);
      publishContext();
      report('catch', {running: document.documentElement.hasAttribute('data-idledeck-catching')});
      if (ultraRequested) setTimeout(activateUltra, 0);
    } else if (kind === 'market') {
      if (packet.aba === 'item' && snipeRequest?.expires >= Date.now()
        && (packet.seq === snipeRequest.seq || (packet.seq == null && tradeRequest?.aba !== 'item'
          && Number(packet.itemId) === snipeRequest.itemId && packet.moeda === snipeRequest.currency))) {
        const task = snipeRequest;
        snipeRequest = undefined;
        receiveSnipeOffers(packet, task);
        scheduleSnipe();
        if (packet.seq != null) {
          event.stopImmediatePropagation();
          return;
        }
      }
      if (packet.aba === 'vitrine' && tradeFeedRequest && (packet.seq === tradeFeedRequest.seq
        || (packet.seq == null && tradeFeedBusy() && tradeRequest?.aba !== 'vitrine' && !marketListingRequest
          && (packet.pagina == null || packet.pagina === tradeFeedRequest.search.pagina)))) {
        const request = tradeFeedRequest;
        tradeFeedRequest = undefined;
        if (packet.seq != null) {
          tradeFeedTagged = true;
          event.stopImmediatePropagation();
        }
        if (Date.now() >= tradeBackoffUntil) receiveTradeFeed(packet, request);
        if (packet.seq != null) return;
      }
      if (packet.aba === 'itens' && (packet.resumo || packet.medias)) {
        tradeItemQuotes = {summary: packet.resumo, averages: packet.medias, time: Date.now()};
      }
      if (packet.aba === 'itens' && packet.resumo && typeof packet.resumo === 'object') {
        assistantMarketQuote = packet.resumo;
        assistantQuoteTime = Date.now();
        scheduleAssistant();
      }
      if (packet.aba === 'itens' && packet.medias) {
        const ratios = Object.values(packet.medias).filter(pair => pair?.gold?.unidades >= 3 && pair.orb?.unidades >= 3)
          .map(pair => Math.floor(pair.gold.media / pair.orb.media)).filter(positiveInteger).sort((a, b) => a - b);
        if (ratios.length >= 3) {
          tradeExchange = ratios[Math.floor((ratios.length - 1) / 4)];
          tradeExchangeAt = Date.now();
        }
      }
      if (tradeRequest?.aba === packet.aba && tradeRequest.expires > Date.now() &&
        (packet.seq === tradeRequest.seq || (packet.seq == null && (['vitrine', 'itens'].includes(packet.aba)
          || (packet.aba === 'item' && packet.itemId === tradeRequest.itemId && packet.moeda === tradeRequest.currency))))) {
        const {receive: reply} = tradeRequest;
        tradeRequest = undefined;
        if (packet.seq != null) event.stopImmediatePropagation();
        if (packet.aba === 'item') packet = {...packet, linhas: packet.linhas?.map(line => ({
          tipo: 'item', itemId: packet.itemId, moeda: packet.moeda, ...line}))};
        if (trade?.enabled && Date.now() >= tradeBackoffUntil) {
          scheduleTrade(Math.max(0, Math.min(24_000, (nextHeldTradeOffer()?.releaseAt ?? Infinity) - Date.now())));
          reply(packet);
          const now = Date.now();
          const selectionWaiting = trade.orders.some(order => order.phase === 'selected' && now >= (order.nextReviewAt ?? 0)
            && (order.pokemonId ? canTradePokemon(ownedPokemon.get(order.pokemonId), true) : tradeStock(order.itemId) >= 1));
          if ((tradePokemonCandidates.size || tradeCandidates.length || selectionWaiting) && !tradeRequest && !tradeDeferred
            && !trade.orders.some(order => ['buying', 'listing'].includes(order.phase))) {
            scheduleTrade(Math.max(0, Math.min(tradePokemonCandidates.size ? 150 : 5000, (nextHeldTradeOffer()?.releaseAt ?? Infinity) - now)));
          }
        }
        if (packet.seq != null) return;
      }
      if (packet.aba === 'itens') receiveMarketQuotes(packet);
      else if (packet.aba === 'meus' && Array.isArray(packet.linhas)) {
        runListingAction(packet.linhas);
        assistantListedPokemon.clear();
        assistantListings = {count: verifiedQuantity(packet.total) ?? packet.linhas.length,
          items: packet.linhas.slice(0, 25).flatMap(line => {
            const id = positiveInteger(line.id);
            const itemId = line.tipo === 'item' && positiveInteger(line.itemId);
            const pokemonId = line.tipo === 'pokemon' && positiveInteger(line.pokemonId ?? line.ficha?.id);
            if (!id || (!itemId && !pokemonId) || (line.estado && line.estado !== 'aberto')) return [];
            const ficha = line.ficha ?? {};
            const name = clean(ficha.nome ?? ficha.name ?? itemCatalogById.get(itemId)?.nome) ?? 'Anúncio #' + id;
            const score = pokemonId ? scoreOf(ficha) ?? scoreOf(line) : undefined;
            if (pokemonId) {
              assistantListedPokemon.set(pokemonId, {...ficha, id: pokemonId, nome: name});
              if (score == null && ficha.speciesId) loadTradeCatalog();
            }
            return [{id, itemId, pokemonId, name, score, shiny: Boolean(ficha.shiny), level: number(ficha.level ?? ficha.nivel),
              remaining: positiveInteger(line.qtd) ?? 1, price: positiveInteger(line.preco),
              currency: line.moeda, editableAt: Math.max(line.editavelEm ? line.editavelEm + serverOffset : 0, marketLock('edit:' + id)),
              expires: positiveInteger(line.expiraEm), icon: assistantItemIcon(itemId)}];
          })};
        assistantListingsCheckedAt = assistantListings.count <= Math.min(packet.linhas.length, 25) ? Date.now() : undefined;
        reconcileTradeListings();
        scheduleAssistant();
      }
      else if (packet.aba === 'criado') refreshAssistantListings();
      else if (packet.aba === 'vitrine') receiveMarketListings(packet, event);
      else if (packet.aba === 'historicoGlobal') receivePokemonMarket(packet);
      else receiveMarketHistory(packet);
    } else if (kind === 'estado') {
      updateMarketInventory(packet.estado);
      if (Object.hasOwn(packet.estado ?? {}, 'tfa')) tradeProtection = packet.estado.tfa?.pedir;

      identify(packet.estado?.nick ?? trainer?.name, packet.estado?.level ?? trainer?.level);

      updateMarketFee(packet.estado);
      publishGlobalEvent(packet.estado);
      publishSeasonalDay(packet.estado, Boolean(packet.estado?.cheio));
      publishBalances(packet.estado);
      updateRotomVip(packet.estado);
      updateUltraStats(packet.estado);
      updateTeam(packet.estado);
      updateOwnedPokemon(packet.estado);
      if (packet.estado?.pkMud || packet.estado?.pokemons || packet.estado?.automation) reconcileTradeReturns();
      if (['items', 'automation', 'activeId', 'pokemons', 'pkMud', 'pkFora', 'casa'].some(key => Object.hasOwn(packet.estado ?? {}, key))) scheduleAssistant();
      updatePosition(packet.estado);
      resolveScores(packet.estado);
    } else if (kind === 'campo' || kind === 'campo.init') {
      if (packet.centro || (kind === 'campo.init' && packet.casa)) {
        updatePosition({noCentro: Boolean(packet.centro), casa: packet.casa ? {dentro: true} : null,
          boss: null, safari: null, mistico: null});
        return;
      }
      if (kind === 'campo.init') {
        fieldMobs.clear();
        if (position.noCentro) updatePosition({noCentro: false});
      }
      for (const mob of packet.mobs ?? []) {
        if (mob.s == null) continue;
        const current = updateFieldMob(mob.s, mob);
        if (current?.n && needsEncounterDetails && String(mob.s) === String(encounter?.slot)
          && (!encounter.pokemon || clean(current.n) === encounter.pokemon)) {
          trackEncounter(current.n, current.nv, mob.s);
        }
      }
      for (const slot of packet.fora ?? []) {
        fieldMobs.delete(String(slot));
        sightings.delete(String(slot));
      }
    } else {
      for (const item of packet.ev ?? []) {
        if (item.k === 'tfaPedir' && item.acao === 'compra' && snipe?.enabled) {
          tradeProtection = {...tradeProtection, compra: true};
          saveSnipe({...snipe, enabled: false, message: 'Compra protegida. Confirme a segurança no jogo antes de reativar.'});
          snipeRequest = undefined;
          scheduleSnipe();
        }
        if (item.k === 'tfaPedir' && trade?.enabled && ['compra', 'anuncio'].includes(item.acao)
          && trade.orders.some(entry => ['buying', 'listing'].includes(entry.phase) || (entry.phase === 'listed' && entry.proposedPrice))) {
          tradeProtection = {...tradeProtection, [item.acao]: true};
          const order = trade.orders.find(entry => entry.phase === 'listing');
          stopTradeForSecurity(item.acao === 'anuncio' ? order : undefined);
        }
        if (item.k === 'evento') {
          publishGlobalEvent(item, true);
        } else if (item.k === 'diaSazonal' && item.fim != null) {
          publishSeasonalDay({diaSazonal: item});
        } else if (['marketCriado', 'marketCancelado', 'marketEditado', 'marketEstendido', 'marketExpirou', 'marketDevolvido', 'marketDevolvidoColecao'].includes(item.k)) {
          if ((item.k === 'marketCriado' || item.k === 'marketEditado') && (item.anuncio?.ficha || item.ficha)) {
            const offer = item.anuncio ?? item;
            if (queueTradePokemon([offer], undefined, true) && !tradeRequest && !tradeDeferred) scheduleTrade();
          }
          const pending = marketChanges.get(item.k);
          marketChanges.delete(item.k);
          const listingId = positiveInteger(item.anuncioId ?? item.id) ?? (pending?.expires > Date.now() ? pending.id : undefined);
          if (item.k === 'marketEditado' && listingId) lockMarket('edit:' + listingId, Date.now() + marketWait);
          if (pending?.expires > Date.now() && pending.id === listingId) {
            listingActionStatus = item.k === 'marketEditado' ? 'Preço atualizado pelo Mercado.' : 'Anúncio retirado do Mercado.';
            scheduleAssistant();
          }
          if (['marketCancelado', 'marketExpirou', 'marketDevolvido', 'marketDevolvidoColecao'].includes(item.k)) {
            const pokemonId = positiveInteger(item.pokemonId);
            const order = trade?.orders.find(entry => entry.phase === 'listed'
              && (listingId ? entry.listingId === listingId : pokemonId && entry.pokemonId === pokemonId));
            const key = assetKey(item) ?? assetKey(order) ?? (pending?.id === listingId && pending ? assetKey(pending.asset) : undefined) ?? assetKey(assistantListings?.items.find(line => line.id === listingId));
            lockMarket(key, Date.now() + marketWait);
            if (order) {
              const closeTrade = pending?.id === listingId && pending.expires > Date.now() && pending.closeTrade;
              if (order.pokemonId && item.k !== 'marketCancelado') {
                const returnReason = order.returnReason === 'marketExpirou' ? order.returnReason : item.k;
                sameTradeOrder(order, {returnReason, returnSignaledAt: order.returnSignaledAt ?? Date.now(), proposedPrice: undefined});
                showTradeStage('returning', order.name + ' · aguardando confirmação na coleção ou reserva.');
              } else if (item.k === 'marketCancelado' || item.k === 'marketDevolvido') {
                const readyAt = Date.now() + marketWait;
                const next = order.pokemonId ? {phase: 'selected', readyAt, ask: undefined, nextReviewAt: 0} : {phase: 'owned', readyAt};
                if (closeTrade && order.pokemonId) removeTradePokemon(order);
                else if (sameTradeOrder(order, closeTrade ? {phase: 'closed', acquired: true} : next)) {
                  showTradeStage('returned', order.name + ' · anúncio #' + order.listingId
                    + (item.k === 'marketCancelado' ? ' retirado da vitrine.' : ' devolvido pelo Mercado.'));
                }
                scheduleTrade();
              }
            }
          }
          refreshAssistantListings(true);
        } else if (item.k === 'mktSorteio') {
          reconcileTradeDraw(item);
          reconcileSnipeDraw(item);
        } else if (item.k === 'marketVendido') {
          confirmTradeSale(positiveInteger(item.id), positiveInteger(item.pokemonId), item.valor);
          if (trainer) {
            const price = Number(item.valor);
            report('sale', {
              item: clean(item.descricao),
              price: Number.isSafeInteger(price) && price > 0 ? price : undefined,
              currency: item.moeda === 'orb' ? 'gems' : 'coins',
            });
          }
          requestMarketHistory('sales');
          refreshAssistantListings();
        } else if (item.k === 'marketComprado' || item.k === 'marketCompradoLote') {
          lockMarket(assetKey(item), Date.now() + marketWait);
          if (item.k === 'marketComprado' || item.qtd === 1) confirmTradePurchase(positiveInteger(item.id), positiveInteger(item.pokemonId),
            {draw: Boolean(item.sorteio)});
          if (trainer && (item.k === 'marketComprado' || positiveInteger(item.qtd))) {
            recordConfirmedPurchase(item);
            const entry = snipeEntry(positiveInteger(item.anuncioId ?? item.id));
            const itemId = positiveInteger(item.itemId);
            const instanceId = positiveInteger(item.casaId ?? item.bicicletaId ?? item.ficha?.casaId ?? item.ficha?.bicicletaId);
            if (entry && (!item.moeda || item.moeda === entry.currency) && (!itemId || itemId === entry.itemId)
              && (!instanceId || !entry.instanceId || instanceId === entry.instanceId)) {
              const quantity = positiveInteger(item.qtd) ?? (entry.quantity === 1 ? 1 : undefined);
              confirmSnipePurchase(entry, quantity, marketTimestamp(item.em) ?? Date.now(), 'event');
            }
            report('purchase', {item: clean(item.descricao) ?? clean(itemCatalogById.get(Number(item.itemId))?.nome),
              quantity: positiveInteger(item.qtd)});
          }
          requestMarketHistory('purchases');
        } else if (item.k === 'hunt') {
          const slug = item.slug ?? item.huntSlug;
          const byName = [...hunts].filter(([, hunt]) => hunt.nome === item.nome);
          const next = slug ?? (byName.length === 1 ? byName[0][0] : undefined);
          updatePosition({huntSlug: next, noCentro: false, casa: null, boss: null, safari: null, mistico: null});
        } else if (item.k === 'levelup' && item.quem === 'treinador') {
          identify(trainer?.name, item.level);
        } else if (item.k === 'capturado') {
          if (item.pokemon?.shiny) battleMob(item, item.pokemon);
          if (item.levelSelvagem) trackEncounter(item.pokemon?.nome, item.levelSelvagem, item.slot);
          capture(item);
        } else if (item.k === 'morte') {
          if (item.quem === 'selvagem') {
            finishShiny(item, battleMob(item));
            trackEncounter(item.nome, item.level ?? item.nivel ?? item.nv, item.slot);
          }
          rareDrops(item);
        } else if (item.k === 'fugiu') {
          finishShiny(item, battleMob(item));
          trackEncounter(item.nome, item.level ?? item.nivel ?? item.nv, item.slot);
        } else if (item.k === 'spawn' || item.k === 'bola') {
          if (item.quem === 'jogador' || item.quem === 'treinador') continue;
          const mob = battleMob(item);
          if (mob?.n || item.slot != null) trackEncounter(mob?.n, mob?.nv, item.slot);
        }
      }
    }
  }

  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args, type) {
      const socket = Reflect.construct(target, args, type);
      if (socket.url === 'wss://pokeidle.io/') {
        gameSocket = socket;
        const send = socket.send.bind(socket);
        marketListingSend = send;
        clearTimeout(snipeTimer);
        snipeRequest = snipe = undefined;
        clearTimeout(marketListingRequest?.timeout);
        marketListingRequest = undefined;
        outgoingPurchases.clear();
        window.__activeGameWs = socket;
        socket.send = data => {
          if (socket === gameSocket && typeof data === 'string' && /^\s*\{\s*"t"\s*:\s*"market\.(?:comprar|editar|cancelar)"/.test(data)) {
            try {
              const action = JSON.parse(data);
              if (action.t === 'market.comprar') rememberPurchase(action);
              else {
                const kind = action.t === 'market.editar' ? 'marketEditado' : 'marketCancelado';
                marketChanges.set(kind, {id: action.id, asset: assistantListings?.items.find(line => line.id === action.id),
                  expires: Date.now() + 30_000});
              }
            } catch {}
          }
          return send(data);
        };
        eventSignature = undefined;
        seasonalSignature = activePokemonRequest = undefined;
        serverOffset = 0;
        itemCatalogById.clear();
        pokemonMarketReady = false;
        clearTimeout(pokemonMarketQuery?.timeout);
        pokemonMarketQuery = undefined;
        ownedPokemon.clear();
        collectionIds.clear();
        inventory = inventoryLocks = houses = bicycles = marketCatalog = marketQuoteQuery = undefined;
        socket.addEventListener('message', event => { if (gameSocket === socket) receive(event); });
        socket.addEventListener('close', () => {
          if (gameSocket !== socket) return;
          activePokemonRequest = tradeRequest = undefined;
        resetTradeFeed();
          clearTimeout(tradeTimer);
          clearTimeout(snipeTimer);
          snipeRequest = undefined;
          itemCatalogById.clear();
          const requestId = marketQuoteQuery?.requestId;
          inventory = inventoryLocks = houses = bicycles = marketCatalog = marketQuoteQuery = undefined;
          if (requestId != null) report('market_quotes', {requestId, error: 'A conta perdeu a conexão com o PokéIdle.'});
          const pokemonRequestId = pokemonMarketQuery?.requestId;
          pokemonMarketReady = false;
          clearTimeout(pokemonMarketQuery?.timeout);
          pokemonMarketQuery = undefined;
          if (pokemonRequestId != null) report('pokemon_market', {requestId: pokemonRequestId, error: 'A conta perdeu a conexão com o PokéIdle.'});
          ownedPokemon.clear();
          collectionIds.clear();
          if (!trainer) return;
          marketSync.clear();
          trainer = encounter = undefined;
          rotomVip = undefined;
          document.getElementById('idledeck-rotom-vip')?.remove();
          wallet = matchupCatalog = matchupRequest = matchupSignature = activeId = undefined;
          team.clear();
          document.documentElement?.setAttribute(trainerAttribute, '');
          document.documentElement?.removeAttribute(matchupsAttribute);
          position = {};
          contextSignature = undefined;
          lastCombat = 0;
          clearTimeout(combatTimer);
          combatTimer = undefined;
          sightings.clear();
          fieldMobs.clear();
          pendingScores.clear();
          scheduleUltra();
          report('disconnected', {});
        });
      }
      return socket;
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement;
    root.setAttribute(trainerAttribute, trainer?.name ?? '');
    const style = document.createElement('style');
    style.nonce = document.querySelector('script[nonce]')?.nonce ?? '';
    style.textContent = `.idledeck-background #cena { visibility: hidden !important; }\n${IDLEDECK_ULTRA_CSS}`;
    document.head.append(style);
    const ultra = document.getElementById('ultra');
    if (ultra) {
      new MutationObserver(records => {
        if (records.some(({target}) => !ultraView?.card.contains(target))) scheduleUltra();
      }).observe(ultra, {childList: true, subtree: true, attributes: true, attributeFilter: ['aria-hidden']});
    }
    const updateScene = () => {
      root.classList.toggle('idledeck-background', document.hidden);
      if (!document.hidden) syncRotomAccount(true);
      scheduleUltra();
    };
    document.addEventListener('visibilitychange', updateScene);
    updateScene();

    const observer = new MutationObserver(records => {
      if (records.some(record => record.attributeName === 'data-idledeck-pokecatch')) {
        ultraRequested = root.hasAttribute('data-idledeck-pokecatch');
        if (ultraRequested) publishMatchups();
        activateUltra();
      }
      if (records.some(record => record.attributeName === 'data-idledeck-catching')) {
        report('catch', {running: root.hasAttribute('data-idledeck-catching')});
      }
      if (records.some(record => record.attributeName === 'class')) {
        if (!root.classList.contains('modo-ultra') && ultraView) {
          ultraView = undefined;
          if (ultraFrame != null) cancelAnimationFrame(ultraFrame);
          ultraFrame = undefined;
          clearTimeout(ultraPaintTimer);
          ultraPaintTimer = undefined;
        }
        scheduleUltra();
        publishContext();
      }
      if (records.some(record => record.target !== root)
        && gameSocket?.readyState === WebSocket.OPEN) {
        identify(document.getElementById('tr-nick')?.textContent, document.getElementById('tr-level')?.textContent);
      }
    });
    observer.observe(root, {attributes: true, attributeFilter: ['class', 'data-idledeck-pokecatch', 'data-idledeck-catching']});
    document.addEventListener('click', event => {
      if (event.target?.closest?.('#cfg-otimizado')) setTimeout(publishContext, 0);
    }, true);
    for (const id of ['tr-nick', 'tr-level']) {
      const element = document.getElementById(id);
      if (element) observer.observe(element, {childList: true, characterData: true, subtree: true});
    }
    const fainted = document.getElementById('caidos-lista');
    if (fainted) {
      new MutationObserver(records => {
        if (!encounter?.pokemon || encounter.level != null || Date.now() - lastCombat >= 30000) return;
        for (const record of records) {
          for (const row of record.addedNodes) {
            const label = row.querySelector?.('.caido-quem');
            const level = label?.querySelector('b')?.textContent;
            if (!level || clean(label.textContent.slice(0, -level.length)) !== encounter.pokemon) continue;
            if (encounter.slot != null && String(encounter.slot) !== row.dataset.slot) continue;
            trackEncounter(encounter.pokemon, level.replace(/^\s*(?:nv|lv)\.?\s*/i, ''), encounter.slot);
          }
        }
      }).observe(fainted, {childList: true});
    }
    ultraRequested = root.hasAttribute('data-idledeck-pokecatch');
    if (ultraRequested) publishMatchups();
    activateUltra();
    publishContext();
  }, {once: true});

  import('/preferencias.mjs').then(prefs => {
    preferences = prefs;
    if (firstLoad && !prefs.otimizadoLigado()) prefs.definirOtimizado(true);
    publishContext();
  }).catch(() => {});
})();
