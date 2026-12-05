(() => {
  if (location.origin !== 'https://pokeidle.io' || !/^\/app\/?$/.test(location.pathname)) return;
  const bridge = window.chrome?.webview;
  if (!bridge) return;

  let firstLoad = false;
  let preferences;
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
    const lastDraw = new WeakMap();
    Campo.prototype.quadro = function (now) {
      if (document.hidden) return;
      if (preferences?.otimizadoLigado() ?? firstLoad) {
        const last = lastDraw.get(this);
        if (last != null && now - last < 1000 / 30 - 1) return;
        lastDraw.set(this, now);
      }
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
  let assistantIcons;
  let marketCombat;

  let trade;
  let tradeRequest;
  let tradeTimer;
  let tradePreview;
  let tradeExchange;
  let heldOffer;
  const marketChanges = new Map();
  const marketWait = 30 * 60_000;

  function availableBudget(currency) {
    const balance = wallet?.[currency === 'gold' ? 'coins' : 'gems'];
    return Number.isSafeInteger(balance) && balance > 0 ? Number(BigInt(balance) * 3n / 4n) : 0;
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
  let tradeStatus;
  let tradeProtection;
  const tradeSeen = new Map();

  function tradeKey() {
    return 'idledeck.pokemon-trade.' + assistantTrainerId;
  }

  function saveTrade(next) {
    try {
      localStorage.setItem(tradeKey(), JSON.stringify(next));
      trade = next;
      scheduleAssistant();
      return true;
    } catch {
      tradeStatus = 'Armazenamento indisponível. Operações pausadas.';
      if (trade) trade = {...trade, enabled: false};
      scheduleAssistant();
      return false;
    }
  }

  function scheduleTrade(delay = 0) {
    clearTimeout(tradeTimer);
    if (trade?.enabled && gameSocket?.readyState === WebSocket.OPEN) tradeTimer = setTimeout(runTrade, delay);
  }

  function tradeSend(message) {
    try {
      marketListingSend(JSON.stringify(message));
      return true;
    } catch { return false; }
  }

  function tradeReads(message, receive) {
    const seq = ++marketSequence;
    const aba = {'market.listar': 'vitrine', 'market.item': 'item', 'market.itens': 'itens', 'market.historicoGlobal': 'historicoGlobal'}[message.t];
    tradeRequest = {seq, aba, itemId: message.itemId, currency: message.moeda, receive, expires: Date.now() + 8000};
    if (tradeSend({...message, seq})) return;
    tradeRequest = undefined;
  }

  function tradeSnapshot() {
    if (!trade) return;
    return {enabled: trade.enabled, coins: availableBudget('gold'), gems: availableBudget('orb'), preview: tradePreview, margin: trade.margin,
      exchange: trade.exchange, status: tradeStatus, orders: trade.orders.slice(0, 12)};
  }

  function tradeFicha(line) {
    if (!line.ficha) return {};
    const nota = scoreOf(line.ficha) ?? scoreOf(line) ?? pokemonProfile(line.ficha, tradeCatalog).score;
    return {...line.ficha, nota};
  }

  function comparableTradePokemon(candidate, other) {
    const level = positiveInteger(other?.level ?? other?.nivel);
    const score = scoreOf(other);
    const targetLevel = positiveInteger(candidate.level ?? candidate.nivel);
    const targetScore = scoreOf(candidate);
    return pokemonMarketSpecies(other ?? {}, pokemonProfile(candidate))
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

  function sameTradeOrder(order, patch) {
    return saveTrade({...trade, orders: trade.orders.map(entry => entry.id === order.id ? {...entry, ...patch} : entry)});
  }

  function tradeMarketOffer(line, currency) {
    const item = line?.tipo === 'item' && itemCatalogById.get(line.itemId);
    const eligible = item ? item.id !== 5 && !['stone', 'casa', 'bicicleta'].includes(item.categoria)
      : line?.tipo === 'pokemon' && positiveInteger(line.ficha?.id ?? line.pokemonId);
    return eligible && positiveInteger(line.id) && positiveInteger(line.preco)
      && line.moeda === currency && clean(line.vendedor) && clean(line.vendedor) !== trainer.name
      && (!line.estado || line.estado === 'aberto') && !line.ficha?.leilao && !line.leilao && !line.contaBanida
      && (!line.expiraEm || line.expiraEm > Date.now() - serverOffset);
  }

  function tradeReference(sales) {
    const median = values => values.sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];
    const center = median(sales.map(sale => sale.price));
    const typical = sales.filter(sale => sale.price >= center / 2 && sale.price <= center * 2);
    if (typical.length < 3) return;
    const average = Math.floor(typical.reduce((sum, sale) => sum + sale.price / typical.length, 0));
    const recent = typical.filter(sale => Date.now() - sale.time <= 7 * pokemonMarketDay);
    const recentMedian = recent.length >= 3 ? median(recent.map(sale => sale.price)) : center;
    return Math.min(recentMedian, Math.max(center, average));
  }

  function checkTradeOffer(offer, currency, listedOrder) {
    if (!trade.enabled || !trainer) return;
    const pokemon = offer.tipo === 'pokemon';
    const identity = pokemon ? {pokemonId: offer.ficha.id ?? offer.pokemonId,
      visual: {speciesId: offer.ficha.speciesId, shiny: offer.ficha.shiny, looktype: offer.ficha.looktype, lookShiny: offer.ficha.lookShiny}}
      : {itemId: offer.itemId};
    const name = pokemon ? clean(offer.ficha.nome) : itemCatalogById.get(offer.itemId)?.nome;
    previewTrade({...identity, name});
    tradeStatus = (listedOrder ? 'Reavaliando anúncio · ' : 'Analisando compra · ') + name;
    scheduleAssistant();
    const filters = pokemon ? {busca: name, soShiny: offer.ficha.shiny ? 1 : 0, soP5: offer.ficha.potencia === 5 ? 1 : 0}
      : {itemId: offer.itemId};
    tradeReads({t: 'market.historicoGlobal', pagina: 0, tipo: offer.tipo, moeda: currency, ...filters}, packet => {
      const sold = new Map();
      for (const line of packet.linhas ?? []) {
        const price = pokemon ? positiveInteger(line.bruto) : listingValues(line).unitPrice;
        const time = marketTimestamp(line.em);
        if (line.id == null || line.moeda !== currency || line.tipo !== offer.tipo || !price || !time
          || Date.now() - time > 30 * pokemonMarketDay || line.ficha?.leilao || line.contaBanida) continue;
        if (pokemon ? !comparableTradePokemon(offer.ficha, tradeFicha(line))
          : (line.itemId ?? line.ficha?.itemId) != null ? Number(line.itemId ?? line.ficha.itemId) !== offer.itemId
            : clean(line.descricao) !== name) continue;
        sold.set(line.id, {price, time});
      }
      const fair = tradeReference([...sold.values()]);
      if (!fair) {
        tradeStatus = name + ' · faltam vendas comparáveis consistentes nesta moeda.';
        scheduleAssistant();
        return;
      }
      const query = pokemon ? {t: 'market.listar', pagina: 0, tipo: 'pokemon', ordem: 'menor_preco',
        especieId: offer.ficha.speciesId, soShiny: Boolean(offer.ficha.shiny), soP5: offer.ficha.potencia === 5}
        : {t: 'market.item', itemId: offer.itemId};
      tradeReads({...query, moeda: currency}, live => {
        const listings = (live.linhas ?? []).filter(line => tradeMarketOffer(line, currency) && line.tipo === offer.tipo);
        const current = listedOrder ? offer : listings.find(line => line.id === offer.id && line.preco === offer.preco
          && (pokemon ? (line.ficha?.id ?? line.pokemonId) === identity.pokemonId : line.itemId === offer.itemId));
        if (!current || !trade.enabled || !trainer || !Number.isFinite(goldFeePct)) return;
        const competing = listings.filter(line => (line.id !== current.id || (!pokemon && line.qtd > 1))
          && (pokemon ? comparableTradePokemon(offer.ficha, tradeFicha(line)) : line.itemId === offer.itemId));
        const ask = Math.min(fair, ...competing.map(line => Number(line.preco) - 1));
        const cost = listedOrder?.cost ?? current.preco;
        const dailyFee = pokemon ? pokemonMarketRules.dailyFee : 0;
        const minimum = currency === 'gold' ? pokemonMarketRules.goldMinimum : pokemonMarketRules.orbMinimum;
        const exchange = currency === 'orb' && dailyFee ? trade.exchange || tradeExchange : 1;
        if (!exchange) {
          tradeStatus = name + ' · aguardando câmbio para calcular a diária em Coins.';
          scheduleAssistant();
          return;
        }
        if (!positiveInteger(ask) || ask < minimum) return;
        if (!listedOrder && (cost > availableBudget(currency)
          || dailyFee + (currency === 'gold' ? cost : 0) > availableBudget('gold'))) return;
        const net = tradeNet(ask, currency, pokemon) * BigInt(exchange) - BigInt(dailyFee);
        if (net * 100n < BigInt(cost) * BigInt(exchange) * BigInt(100 + trade.margin)) {
          tradeStatus = name + ' · oferta abaixo do retorno líquido exigido.';
          scheduleAssistant();
          return;
        }
        if (listedOrder) {
          const tracked = trade.orders.find(entry => entry.id === listedOrder.id);
          const mine = assistantListings?.items.find(line => line.id === listedOrder.listingId);
          if (tracked?.phase !== 'listed' || mine?.price !== offer.preco || mine.currency !== currency
            || ask === mine.price || Math.max(mine.editableAt, marketLock('edit:' + mine.id)) > Date.now()) return;
          if (tradeProtection?.anuncio) return stopTradeForSecurity();
          const nextReviewAt = Date.now() + marketWait;
          if (!sameTradeOrder(tracked, {nextReviewAt, proposedPrice: ask})) return;
          if (tradeSend({t: 'market.editar', id: mine.id, preco: ask, moeda: currency})) {
            lockMarket('edit:' + mine.id, nextReviewAt);
            tradeStatus = 'Edição enviada · aguardando preço confirmado.';
            refreshAssistantListings();
          }
          return;
        }
        const changedAt = marketListingDate({em: current.editadoEm}, Date.now() - serverOffset);
        const createdAt = marketListingDate(current, Date.now() - serverOffset);
        const release = positiveInteger(current.compravelEm) || (Math.max(changedAt ?? 0, createdAt ?? 0) + 120_000);
        const remaining = release + serverOffset - Date.now();
        if (remaining > 0) {
          heldOffer = {offer, currency};
          tradeStatus = name + ' · compra liberada às ' + new Date(release + serverOffset).toLocaleTimeString('pt-BR');
          scheduleAssistant();
          scheduleTrade(remaining);
          return;
        }
        const order = {id: current.id, ...identity, name, cost, currency, ask, dailyFee, fee: goldFeePct,
          timestamp: Date.now(), phase: 'buying'};
        if ((pokemon && ownedPokemon.has(order.pokemonId)) || trade.orders.some(entry => entry.id === order.id)) return;
        if (!saveTrade({...trade, orders: [order, ...trade.orders].slice(0, 80)})) return;
        rememberPurchase({t: 'market.comprar', id: order.id, qtd: 1, preco: cost, moeda: currency});
        if (!tradeSend({t: 'market.comprar', id: order.id, qtd: 1, preco: cost, moeda: currency, sorteioUi: 1})) {
          sameTradeOrder(order, {phase: 'failed'});
        }
        requestMarketHistory('purchases');
        scheduleTrade(12_000);
      });
    });
  }

  function runTrade() {
    tradeRequest = undefined;
    if (!trainer || !trade?.enabled || gameSocket?.readyState !== WebSocket.OPEN) return;
    scheduleTrade(24_000);
    const order = trade.orders.find(entry => ['buying', 'owned', 'listing', 'listed'].includes(entry.phase));
    if (order) previewTrade({...order, visual: order.visual ?? ownedPokemon.get(order.pokemonId)});
    if (order?.phase === 'listed') {
      if (order.expires && Date.now() - serverOffset > order.expires) {
        refreshAssistantListings();
        if (ownedPokemon.has(order.pokemonId) && !assistantListedPokemon.has(order.pokemonId)) {
          sameTradeOrder(order, {phase: 'expired'});
        } else requestMarketHistory('sales');
      } else if (Date.now() >= (order.nextReviewAt ?? 0)) refreshAssistantListings();
      return;
    }
    if (order?.phase === 'buying' || order?.phase === 'listing') {
      if (order.phase === 'listing') refreshAssistantListings();
      else requestMarketHistory('purchases');
      if (Date.now() - (order.sentAt ?? order.timestamp) > 90_000) {
        tradeStatus = 'Confirmação pendente. Confira o histórico e os anúncios da conta.';
        scheduleAssistant();
      }
      return;
    }
    if (order?.phase === 'owned') {
      if (tradeProtection?.anuncio) return stopTradeForSecurity(order);
      const until = Math.max(order.readyAt ?? order.timestamp + marketWait, marketLock(assetKey(order)));
      if (until > Date.now()) {
        tradeStatus = 'Aguardando revenda até ' + new Date(until).toLocaleTimeString('pt-BR');
        scheduleAssistant();
        scheduleTrade(until - Date.now());
        return;
      }
      const pokemon = ownedPokemon.get(order.pokemonId);
      if (order.pokemonId && (!pokemon || pokemonLocation(pokemon) || pokemon.starter || pokemon.heldItemId || pokemon.skinId || pokemon.skin
        || houses?.lista?.some(house => house.postos?.some(value => Number(value) === order.pokemonId)))) return;
      if (order.itemId && !((inventory?.[order.itemId] ?? 0) - (inventoryLocks?.[order.itemId] ?? 0) >= 1)) return;
      if (order.pokemonId && assistantListedPokemon.has(order.pokemonId)) return reconcileTradeListings();
      if (!assistantListings || !(wallet?.coins >= order.dailyFee) || (order.pokemonId && pokemonMarketRules?.dailyFee !== order.dailyFee)
        || (order.currency === 'gold' && goldFeePct !== order.fee)) return;
      const existing = order.itemId ? assistantListings.items.filter(line => line.itemId === order.itemId).map(line => line.id) : undefined;
      if (order.itemId && assistantListings.count > assistantListings.items.length) return;
      if (!sameTradeOrder(order, {phase: 'listing', existing, sentAt: Date.now()})) return;
      if (!tradeSend({t: 'market.criar', tipo: order.itemId ? 'item' : 'pokemon', itemId: order.itemId, pokemonId: order.pokemonId,
        casaId: null, bicicletaId: null, qtd: 1, preco: order.ask, moeda: order.currency, dias: order.itemId ? null : 1})) {
        sameTradeOrder(order, {phase: 'owned'});
      }
      return;
    }
    if (tradeProtection?.compra) return stopTradeForSecurity();
    if (marketListingRequest) {
      scheduleTrade(4000);
      return;
    }
    if (heldOffer) {
      const {offer, currency} = heldOffer;
      heldOffer = undefined;
      checkTradeOffer(offer, currency);
      return;
    }
    const currencies = ['gold', 'orb'].filter(currency => availableBudget(currency) > 0);
    if (!currencies.length) return;
    if (!tradeCatalog) void getScoreCatalog()?.then(catalog => { tradeCatalog = catalog; });
    const cycle = tradeCycle++;
    const currency = currencies[cycle % currencies.length];
    const cap = availableBudget(currency);
    tradePreview = undefined;
    tradeStatus = 'Buscando ' + (currency === 'gold' ? 'em Coins' : 'em Gemas') + ' na vitrine.';
    scheduleAssistant();
    if (Math.floor(cycle / currencies.length) % 2 && itemCatalogById.size) {
      tradeReads({t: 'market.itens'}, packet => {
        const choices = Object.entries(packet.resumo ?? {}).map(([id, row]) => {
          const price = row[currency === 'gold' ? 'minGold' : 'minOrb'];
          return {id: Number(id), price, ratio: (packet.medias?.[id]?.[currency]?.media ?? 0) / price};
        }).filter(item => itemCatalogById.has(item.id) && item.id !== 5
          && !['stone', 'casa', 'bicicleta'].includes(itemCatalogById.get(item.id).categoria)
          && positiveInteger(item.price) && item.price <= cap && item.ratio > 1
          && (tradeSeen.get(currency + ':' + item.id) ?? 0) < Date.now() - 600_000)
          .sort((a, b) => b.ratio - a.ratio);
        if (!choices.length) return;
        const itemId = choices[0].id;
        rememberTradeCandidate(currency + ':' + itemId);
        tradeReads({t: 'market.item', moeda: currency, itemId}, page => {
          const offer = (page.linhas ?? []).filter(line => line.itemId === itemId && tradeMarketOffer(line, currency)
            && line.preco <= cap).sort((a, b) => a.preco - b.preco)[0];
          if (offer) checkTradeOffer(offer, currency);
        });
      });
      return;
    }
    tradeReads({t: 'market.listar', tipo: 'pokemon', pagina: 0, moeda: currency,
      ordem: Math.floor(cycle / currencies.length / (itemCatalogById.size ? 2 : 1)) % 2 ? 'menor_preco' : 'recentes'}, packet => {
      if (!Array.isArray(packet.linhas)) return;
      const offer = packet.linhas.filter(line => tradeMarketOffer(line, currency) && line.preco <= cap)
        .map(line => ({...line, ficha: tradeFicha(line)})).find(line => line.ficha.speciesId && clean(line.ficha.nome) && scoreOf(line.ficha) != null && positiveInteger(line.ficha.potencia)
        && (currency === 'orb' || (!line.ficha.shiny && !tradeCatalog?.pokemonSoEmGemas?.(line.ficha)))
        && !line.ficha.desmoralizado
        && (tradeSeen.get(line.id) ?? 0) < Date.now() - 600_000);
      if (!offer) return;
      rememberTradeCandidate(offer.id);
      checkTradeOffer(offer, currency);
    });
  }

  function rememberTradeCandidate(key) {
    tradeSeen.set(key, Date.now());
    if (tradeSeen.size > 100) tradeSeen.delete(tradeSeen.keys().next().value);
  }

  function reconcileTradeListings() {
    if (!trade) return;
    const listed = trade.orders.find(entry => entry.phase === 'listed');
    if (listed) {
      const mine = assistantListings?.items.find(line => line.id === listed.listingId && line.currency === listed.currency);
      if (!mine) return;
      if (mine.price !== listed.ask || listed.proposedPrice === mine.price) {
        sameTradeOrder(listed, {ask: mine.price, proposedPrice: undefined});
      }
      if (!trade.enabled || tradeRequest || marketListingRequest || Date.now() < Math.max(listed.nextReviewAt ?? 0,
        mine.editableAt ?? 0, marketLock('edit:' + mine.id))) return;
      if (!sameTradeOrder(listed, {nextReviewAt: Date.now() + 5 * 60_000})) return;
      const ficha = listed.pokemonId ? assistantListedPokemon.get(listed.pokemonId) : undefined;
      if (listed.pokemonId && !ficha) return;
      checkTradeOffer({tipo: ficha ? 'pokemon' : 'item', ficha, itemId: listed.itemId,
        id: mine.id, preco: mine.price}, listed.currency, listed);
      return;
    }
    const order = trade.orders.find(entry => entry.phase === 'listing' || entry.phase === 'owned');
    const listing = order && assistantListings?.items.find(line => (order.pokemonId ? line.pokemonId === order.pokemonId
      : order.phase === 'listing' && line.itemId === order.itemId && !order.existing?.includes(line.id))
      && line.price === order.ask && line.currency === order.currency);
    if (listing && sameTradeOrder(order, {phase: 'listed', listingId: listing.id, expires: listing.expires, nextReviewAt: Math.max(listing.editableAt ?? 0, Date.now() + marketWait)})) {
      tradeStatus = undefined;
      scheduleTrade(24_000);
    }
  }

  function confirmTradePurchase(id, pokemonId) {
    const order = trade?.orders.find(entry => entry.phase === 'buying' && (id === entry.id || (pokemonId && pokemonId === entry.pokemonId)));
    if (order && sameTradeOrder(order, {phase: 'owned', readyAt: Date.now() + marketWait})) {
      tradeStatus = undefined;
      scheduleTrade(1500);
    }
  }

  function confirmTradeSale(id, pokemonId, net) {
    const order = trade?.orders.find(entry => entry.phase === 'listed'
      && ((id && id === entry.listingId) || (pokemonId && pokemonId === entry.pokemonId)));
    if (order && sameTradeOrder(order, {phase: 'sold', net: positiveInteger(net)})) {
      tradeStatus = undefined;
      scheduleTrade(24_000);
    }
  }

  function stopTradeForSecurity(order) {
    tradeStatus = 'A confirmação de segurança do PokéIdle exige uma ação pessoal no jogo.';
    saveTrade({...trade, enabled: false, orders: order
      ? trade.orders.map(entry => entry.id === order.id ? {...entry, phase: 'owned'} : entry) : trade.orders});
    scheduleTrade();
  }

  function tradeCommand(command) {
    if (!trade) return;
    if (command.action === 'tradeStop') {
      heldOffer = tradeRequest = undefined;
      if (saveTrade({...trade, enabled: false})) tradeStatus = undefined;
      scheduleTrade();
      return;
    }
    if (command.action === 'tradeResolve') {
      const order = trade.orders.find(entry => ['buying', 'listing', 'owned', 'listed'].includes(entry.phase));
      if (trade.enabled || !order) return;
      sameTradeOrder(order, {phase: 'closed'});
      tradeStatus = undefined;
      return;
    }
    const {margin, exchange} = command;
    if (!Number.isSafeInteger(margin) || margin < 30 || margin > 10000 || (exchange != null && !positiveInteger(exchange))) return;
    if (saveTrade({...trade, margin, exchange, enabled: true})) {
      tradeStatus = undefined;
      scheduleTrade();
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
      const itemIds = new Set([...Object.keys(inventory ?? {}).map(Number), ...[...targets.values()].map(target => target.id)]);
      for (const id of itemIds) {
        const item = itemCatalogById.get(id);
        if (!item) continue;
        const key = 'item:' + id;
        const stock = verifiedQuantity(inventory?.[id] ?? 0);
        if (!targets.has(key) && !stock) continue;
        const locked = verifiedQuantity(inventoryLocks?.[id] ?? 0);
        const name = clean(item.nome);
        if (!name) continue;
        const previous = targets.get(key);
        targets.set(key, {key, id, name, caps: {}, stock, locked, ...previous,
          icon: assistantItemIcon(id),
          blocked: previous?.blocked ?? (['casa', 'bicicleta'].includes(item.categoria) ? 'Ativo individual do jogo'
            : stock > 0 && stock === locked ? 'Todas as unidades estão presas no jogo' : undefined)});
      }
      const pokemon = [];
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
        pokemon.push({key, id, speciesId, name, caps: {}, pokemon: true, location, blocked,
          gemsOnly: Boolean(entry.shiny), level: entry.level ?? entry.nivel});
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
      const snapshot = {trainer: trainer.name, trainer_id: assistantTrainerId, initialized: Boolean(rotomState),
        enabled: rotomState?.enabled === true, targets: [...targets.values()], listings: assistantListings,
        daily_fee: pokemonMarketRules?.dailyFee, gold_fee_pct: goldFeePct,
        trade: tradeSnapshot(), minimums: {coins: pokemonMarketRules?.goldMinimum, gems: pokemonMarketRules?.orbMinimum}};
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

  function refreshAssistantListings() {
    if (gameSocket?.readyState !== WebSocket.OPEN || Date.now() - assistantListingRequest < 2500) return;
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

  Object.defineProperty(window, 'idleDeckAssistantMarket', {
    value(trainerId, command) {
      if (!trainer || assistantTrainerId !== trainerId || gameSocket?.readyState !== WebSocket.OPEN) return;
      if (['tradeStart', 'tradeStop', 'tradeResolve'].includes(command.action)) return tradeCommand(command);
      if (command.action === 'refresh') return refreshAssistantListings();
      if (!positiveInteger(command.id)) return;
      if (command.action === 'edit' && Math.max(marketLock('edit:' + command.id),
        assistantListings?.items.find(line => line.id === command.id)?.editableAt ?? 0) > Date.now()) return;
      if (command.action === 'prepare' && marketLock((command.pokemon ? 'pokemon:' : 'item:') + command.id) > Date.now()) return;
      if (command.action === 'edit' || command.action === 'prepare') {
        if (!['gold', 'orb'].includes(command.currency) || !positiveInteger(command.price)) return;
      }
      if (command.action === 'edit' || command.action === 'remove' || command.action === 'listings') {
        const mine = openCommunity();
        if (!mine) return;
        if (command.action !== 'listings') pendingListingAction = {command, trainerId, socket: gameSocket, expires: Date.now() + 6000};
        if (mine.classList.contains('on')) {
          try { gameSocket.send(JSON.stringify({t: 'market.meus'})); } catch {}
        } else mine.click();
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
    const visible = lines.filter(line => line?.tipo !== 'diamante');
    const index = visible.findIndex(line => line.id === task.command.id
      && (!line.estado || line.estado === 'aberto'));
    if (index < 0) return;
    setTimeout(() => {
      if (task.trainerId !== assistantTrainerId || task.socket !== gameSocket) return;
      if (!document.querySelector('#cm-meus.on')?.getClientRects().length) return;
      const cards = document.querySelectorAll('#cm-lista > .cm-card');
      if (cards.length !== visible.length) return;
      const card = cards[index];
      const buttons = card.querySelectorAll('.cm-botoes > .cm-btn');
      if (buttons.length !== 2 || !buttons[1].classList.contains('perigo')) return;
      if (task.command.action === 'remove') buttons[1].click();
      else if (!buttons[0].disabled) {
        buttons[0].click();
        prepareMarketPrice({...task.command, quantity: 1});
      }
    }, 0);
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

  function marketTimestamp(raw) {
    if (raw == null || raw === '') return;
    const value = Number(raw);
    const time = Number.isFinite(value) ? (value < 1_000_000_000_000 ? value * 1000 : value) : Date.parse(raw);
    if (Number.isSafeInteger(time) && time >= 1_000_000_000_000 && time <= Date.now() + 300_000) return time;
  }

  function listingValues(line) {
    const price = positiveInteger(line.bruto);
    const quantity = line.tipo === 'pokemon' ? 1 : positiveInteger(line.qtd ?? line.quantidade ?? line.ficha?.qtd);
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
    const id = positiveInteger(event.id);
    const remembered = outgoingPurchases.get(id);
    const order = remembered && Date.now() - remembered.time <= 120_000 ? remembered : undefined;
    const quantity = positiveInteger(event.qtd) ?? order?.quantity ?? 1;
    const price = positiveInteger(event.total ?? event.bruto) ?? order?.price;
    const currency = event.moeda ?? order?.currency;
    const item = clean(event.descricao) ?? clean(itemCatalogById.get(Number(event.itemId))?.nome);
    if (!id || !positiveInteger(price) || !item || !['gold','orb'].includes(currency)) return;
    outgoingPurchases.delete(id);
    const pokemonId = positiveInteger(event.pokemonId ?? event.ficha?.id)
      ?? trade?.orders.find(entry => entry.id === id)?.pokemonId;
    report('market_history', {history: 'purchases', trainer: trainer.name, rows: [{
      id: 'offer:' + id, item, price, currency: currency === 'orb' ? 'gems' : 'coins', timestamp: Date.now(),
      pokemon_id: pokemonId, item_id: positiveInteger(event.itemId), quantity, unit_price: order?.unit,
      shiny: Boolean(event.ficha?.shiny ?? event.shiny),
    }]});
  }

  function receiveMarketHistory(packet) {
    const history = packet.aba === 'historico' ? 'sales' : packet.aba === 'historicoCompras' ? 'purchases' : undefined;
    if (!history || !Array.isArray(packet.linhas) || !trainer) return;
    const sync = marketSync.get(history);
    const requested = sync && (packet.seq === sync.seq || packet.seq == null) && (packet.pagina ?? 0) === sync.page;
    if (packet.seq >= 1_000_000_000 && !requested) return;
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
      const itemId = line.tipo === 'item' ? positiveInteger(line.itemId ?? line.ficha?.itemId) : undefined;
      const instanceId = !pokemon ? positiveInteger(line.casaId ?? line.bicicletaId) : undefined;
      if (history === 'purchases' && timestamp + marketWait > Date.now()) lockMarket(assetKey({pokemonId, itemId}), timestamp + marketWait);
      if (itemId && trade && history === 'purchases') {
        const order = trade.orders.find(entry => entry.phase === 'buying' && entry.id === Number(id)
          && entry.itemId === itemId && entry.cost === price && entry.currency === line.moeda);
        if (order) confirmTradePurchase(order.id);
      }
      if (itemId && trade && history === 'sales') confirmTradeSale(Number(id), undefined, line.liquido);
      if (pokemonId && trade) {
        if (history === 'purchases' && trade.orders.some(order => order.phase === 'buying'
          && order.pokemonId === pokemonId && timestamp >= order.timestamp - 5000
          && order.cost === price && order.currency === line.moeda)) confirmTradePurchase(undefined, pokemonId);
        if (history === 'sales' && trade.orders.some(order => order.phase === 'listed'
          && order.pokemonId === pokemonId && timestamp >= order.timestamp && order.currency === line.moeda)) {
          confirmTradeSale(undefined, pokemonId);
        }
      }
      return [{id, item, level, shiny: Boolean(pokemon && line.ficha?.shiny), price, currency, timestamp,
        pokemon_id: pokemonId, species_id: speciesId, item_id: itemId, instance_id: instanceId, quantity, unit_price: unitPrice}];
    });
    if (rows.length) report('market_history', {history, trainer: trainer.name, rows});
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
    const numeric = Number(raw);
    const timestamp = Number.isFinite(numeric) ? (numeric < 1_000_000_000_000 ? numeric * 1000 : numeric)
      : typeof raw === 'string' ? Date.parse(raw) : NaN;
    if (Number.isSafeInteger(timestamp) && timestamp >= 1_000_000_000_000 && timestamp <= now) return timestamp;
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
    if (tradeRequest?.aba === 'vitrine' && tradeRequest.expires > Date.now()) {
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

  function marketItems(summary, averages, icons, normalizeIcon) {
    const positive = value => Number.isFinite(value) && value > 0 ? value : null;
    const quote = (id, currency, key) => {
      const lowest = positive(summary?.[id]?.[key]);
      const average = positive(averages?.[id]?.[currency]?.media);
      const volume = positive(averages?.[id]?.[currency]?.unidades);
      return lowest || average ? {lowest, average, volume} : null;
    };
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
        id, name, quantity, icons: iconPaths(id, item), gold: quote(id, 'gold', 'minGold'), orb: quote(id, 'orb', 'minOrb'),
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
          gold: quote(id, 'gold', 'minGold'), orb: quote(id, 'orb', 'minOrb')});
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
    const kind = firstKind ?? /"t"\s*:\s*"(batalha|campo(?:\.init)?|estado|welcome|market)"/.exec(text)?.[1];
    if (!/^(batalha|campo(?:\.init)?|estado|welcome|market)$/.test(kind)) return;
    if (kind === 'batalha') {
      markCombat();
      if (!/"(?:hunt|levelup|capturado|spawn|bola|morte|fugiu|market(?:Vendido|Comprado(?:Lote)?|Criado|Cancelado|Editado|Estendido|Expirou|Devolvido)|mktSorteio|tfaPedir|evento|diaSazonal)"/.test(text)) return;
    }
    if (kind === 'market' && !tradeRequest && !/"aba"\s*:\s*"(?:historico(?:Compras)?|meus|criado)"/.test(text)
      && (!(marketQuoteQuery || (pokemonMarketQuery?.itemId || Date.now() - assistantQuoteTime >= 60_000))
        || !/"aba"\s*:\s*"itens"/.test(text))
      && (!marketListingRequest || !/"aba"\s*:\s*"vitrine"/.test(text))
      && (!pokemonMarketQuery || !/"aba"\s*:\s*"historicoGlobal"/.test(text))) return;
    const needsEncounterDetails = encounter?.slot != null && (!encounter.pokemon || encounter.level == null);
    if (kind === 'campo' && !/"(?:mobs|fora|centro)"\s*:/.test(text)) return;
    if (kind === 'estado' && !/"(?:cheio|huntSlug|noCentro|casa|bicicleta|boss|safari|mistico|activeId|pkMud|pkFora|pokemons|gold|orbs|diamonds|nick|xp|xpProximo|balls|items|automation|economia|tfa|loja|evento|diaSazonal)"\s*:/.test(text)
      && (!pendingScores.size || !text.includes('"pokemons"'))) return;
    let packet;
    try { packet = JSON.parse(text); } catch { return; }
    if (packet.t !== kind) return;
    if (kind === 'welcome') {
      const state = packet.estado;
      updateMarketInventory(state, true);
      marketCatalog = packet.mercado?.catalogo;
      goldFeePct = packet.mercado?.taxaGoldPct ?? 15;
      pokemonMarketRules = {goldMinimum: positiveInteger(packet.mercado?.precoMinGold) ?? 2,
        orbMinimum: positiveInteger(packet.mercado?.precoMinOrb) ?? 2, dailyFee: positiveInteger(packet.mercado?.taxaDiaria) ?? 100_000};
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
      tradeRequest = tradeStatus = tradePreview = tradeExchange = heldOffer = undefined;
      tradeCycle = 0;
      marketChanges.clear();
      tradeProtection = state?.tfa?.pedir;
      tradeSeen.clear();
      trade = undefined;
      if (assistantTrainerId) {
        try { trade = JSON.parse(localStorage.getItem(tradeKey()) ?? 'null'); } catch {}
        if (!Array.isArray(trade?.orders)) trade = {enabled: false, coins: 0, gems: 0, margin: 30, orders: []};
        scheduleTrade(6000);
      }
      assistantSignature = undefined;
      assistantMarketQuote = undefined;
      assistantListings = undefined;
      assistantQuoteTime = 0;
      assistantListingRequest = 0;
      assistantListedPokemon.clear();
      void loadItemIcons().then(icons => {
        assistantIcons = icons;
        scheduleAssistant();
      });
      identify(state?.nick, state?.level);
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
      if (packet.aba === 'itens' && packet.medias) {
        const ratios = Object.values(packet.medias).filter(pair => pair?.gold?.unidades >= 3 && pair.orb?.unidades >= 3)
          .map(pair => Math.floor(pair.gold.media / pair.orb.media)).filter(positiveInteger).sort((a, b) => a - b);
        tradeExchange = ratios.length >= 3 ? ratios[Math.floor((ratios.length - 1) / 4)] : undefined;
      }
      if (tradeRequest?.aba === packet.aba && tradeRequest.expires > Date.now() &&
        (packet.seq === tradeRequest.seq || (packet.seq == null && (['vitrine', 'itens'].includes(packet.aba)
          || (packet.aba === 'item' && packet.itemId === tradeRequest.itemId && packet.moeda === tradeRequest.currency))))) {
        const {receive: reply} = tradeRequest;
        tradeRequest = undefined;
        if (packet.seq != null) event.stopImmediatePropagation();
        if (packet.aba === 'item') packet = {...packet, linhas: packet.linhas?.map(line => ({
          tipo: 'item', itemId: packet.itemId, moeda: packet.moeda, ...line}))};
        if (trade?.enabled) reply(packet);
        if (packet.seq != null) return;
      }
      if (packet.aba === 'itens') {
        if (packet.resumo && typeof packet.resumo === 'object') {
          assistantMarketQuote = packet.resumo;
          assistantQuoteTime = Date.now();
          scheduleAssistant();
        }
        receiveMarketQuotes(packet);
      }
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
            if (pokemonId) assistantListedPokemon.set(pokemonId, {...ficha, id: pokemonId, nome: name});
            return [{id, itemId, pokemonId, name, shiny: Boolean(ficha.shiny), level: number(ficha.level),
              remaining: positiveInteger(line.qtd) ?? 1, price: positiveInteger(line.preco),
              currency: line.moeda, editableAt: Math.max(line.editavelEm ? line.editavelEm + serverOffset : 0, marketLock('edit:' + id)),
              expires: positiveInteger(line.expiraEm), icon: assistantItemIcon(itemId)}];
          })};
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
        } else if (['marketCriado', 'marketCancelado', 'marketEditado', 'marketEstendido', 'marketExpirou', 'marketDevolvido'].includes(item.k)) {
          const pending = marketChanges.get(item.k);
          marketChanges.delete(item.k);
          const listingId = positiveInteger(item.id) ?? (pending?.expires > Date.now() ? pending.id : undefined);
          if (item.k === 'marketEditado' && listingId) lockMarket('edit:' + listingId, Date.now() + marketWait);
          if (item.k === 'marketCancelado' || item.k === 'marketDevolvido') {
            const order = trade?.orders.find(entry => entry.phase === 'listed' && entry.listingId === listingId);
            const key = assetKey(item) ?? assetKey(order) ?? (pending?.id === listingId && pending ? assetKey(pending.asset) : undefined) ?? assetKey(assistantListings?.items.find(line => line.id === listingId));
            lockMarket(key, Date.now() + marketWait);
            if (order) { sameTradeOrder(order, {phase: 'owned', readyAt: Date.now() + marketWait}); scheduleTrade(); }
          }
          refreshAssistantListings();
        } else if (item.k === 'mktSorteio' && item.fase === 'fim' && item.perdeu === true) {
          const order = trade?.orders.find(entry => entry.phase === 'buying' && entry.id === positiveInteger(item.id));
          if (order && sameTradeOrder(order, {phase: 'failed'})) scheduleTrade(24_000);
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
          if (item.k === 'marketComprado') confirmTradePurchase(positiveInteger(item.id), positiveInteger(item.pokemonId));
          if (trainer && (item.k === 'marketComprado' || positiveInteger(item.qtd))) {
            recordConfirmedPurchase(item);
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
          clearTimeout(tradeTimer);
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
