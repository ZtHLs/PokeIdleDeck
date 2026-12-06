globalThis.IdleDeckMarketPricing = (() => {
  const day = 86_400_000;
  const maxQuoteAgeMs = 60 * 60_000;
  const findText = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const has = Number.isFinite;
  const delta = (a, b, field) => has(a[field]) && has(b[field]) ? a[field] - b[field] : undefined;
  const combatDelta = (a, b, field) => a[field] > 0 && b[field] > 0
    ? Math.log(a[field] / b[field]) : undefined;
  const levelDelta = (a, b) => a.level > 0 && b.level > 0
    ? Math.log1p(a.level / 200) - Math.log1p(b.level / 200) : undefined;

  function quantile(rows, fraction) {
    const sorted = [...rows].sort((a, b) => a.value - b.value);
    const target = fraction * sorted.reduce((sum, row) => sum + row.weight, 0);
    let offset = 0;
    let previous;
    for (const row of sorted) {
      const center = offset + row.weight / 2;
      if (center >= target) {
        if (!previous) return row.value;
        const portion = (target - previous.center) / (center - previous.center);
        return previous.value + portion * (row.value - previous.value);
      }
      previous = {center, value: row.value};
      offset += row.weight;
    }
    return previous?.value;
  }

  function marketSlopes(sold, now) {
    const close = sold.filter(row => row.sameSpecies && row.compatible && has(row.score) && has(row.level)).slice(0, 48);
    const scorePairs = [];
    const levelPairs = [];
    for (const [index, first] of close.entries()) {
      for (const second of close.slice(index + 1)) {
        if (first.power !== second.power || first.aoe !== second.aoe || first.zMove !== second.zMove
          || Math.abs(delta(first, second, 'refinement') ?? 0) > 2) continue;
        const score = first.score - second.score;
        const level = levelDelta(first, second);
        const price = first.logPrice - second.logPrice;
        const weight = Math.exp(-(now - second.time) / (45 * day) - (first.time - second.time) / (21 * day));
        if (Math.abs(level) <= 0.12 && Math.abs(score) >= 0.2) scorePairs.push({value: price / score, weight});
        if (Math.abs(score) <= 0.12 && Math.abs(level) >= 0.15) levelPairs.push({value: price / level, weight});
      }
    }
    const blend = (pairs, initial, maximum) => {
      if (pairs.length < 3 || close.length < 5) return initial;
      const share = Math.min(0.8, (close.length - 3) / (close.length + 4));
      return initial * (1 - share) + clamp(quantile(pairs, 0.5), 0, maximum) * share;
    };
    return {score: blend(scorePairs, 0.42, 1.2), level: blend(levelPairs, 0.38, 1.25)};
  }

  function compare(owned, row, slopes) {
    const score = delta(owned, row, 'score');
    const level = levelDelta(owned, row);
    const power = delta(owned, row, 'power');
    const potential = delta(owned, row, 'potential');
    const quality = delta(owned, row, 'quality');
    const iv = delta(owned, row, 'iv');
    const refinement = delta(owned, row, 'refinement');
    const aoe = delta(owned, row, 'aoe');
    const zMove = delta(owned, row, 'zMove');
    const pvp = combatDelta(owned, row, 'pvpPower');
    const pve = combatDelta(owned, row, 'pvePower');

    const scoreImpact = clamp((score ?? 0) * slopes.score, -1.5, 1.5);
    const levelImpact = clamp((level ?? 0) * slopes.level, -1.4, 1.4);
    const traits = has(score) ? (power ?? 0) * 0.07 : (power ?? 0) * 0.15
      + (quality ?? 0) * 0.42 + (iv ?? 0) * 0.003;
    const potentialImpact = clamp(((potential ?? score ?? 0) - (score ?? 0)) * 0.12, -0.28, 0.28);
    const investment = clamp((refinement ?? 0) * 0.018, -0.3, 0.3) + (aoe ?? 0) * 0.13 + (zMove ?? 0) * 0.12;
    const pvpImpact = clamp((pvp ?? 0) * 0.18, -0.3, 0.3);
    const pveImpact = clamp((pve ?? 0) * 0.16, -0.3, 0.3);
    const adjustment = clamp(scoreImpact + levelImpact + traits + potentialImpact + investment + pvpImpact + pveImpact, -2.1, 2.1);
    const distance = Math.abs(score ?? 0.65) * 2.8 + Math.abs(level ?? 0.55) * 2.8 + Math.abs(power ?? 0.4) * 0.55
      + Math.abs(quality ?? 0) * 0.4 + Math.abs(iv ?? 0) / 125 + Math.abs(investment)
      + Math.min(2, Math.abs(pvp ?? 0)) * 0.55 + Math.min(2, Math.abs(pve ?? 0)) * 0.48;
    const impacts = [scoreImpact, levelImpact, traits, potentialImpact, investment, pvpImpact, pveImpact];
    const compared = [score, delta(owned, row, 'level'), iv];
    const higher = compared.some(value => value > 0);
    const lower = compared.some(value => value < 0);
    const comparison = !compared.every(has) ? 'Nota, IV ou nível indisponível'
      : higher && lower ? 'Atributos mistos'
      : higher ? 'Seu Pokémon é superior' : lower ? 'Seu Pokémon é inferior' : 'Semelhante';
    return {distance, comparison, adjustment, impacts};
  }

  function estimatePokemonPrice(owned, sales, currency, {listings = [], bounds = {}, now = Date.now(), minimum, minimumScore = 3.5} = {}) {
    const validPrice = row => row.currency === currency && Number.isSafeInteger(row.price) && row.price > 0 && row.score >= minimumScore;
    const inRange = (value, min, max) => min != null && has(value) && value >= min && value <= max;
    const sameSpecies = row => row.sameSpecies ?? (owned.speciesId != null && row.speciesId != null
      ? owned.speciesId === row.speciesId : !row.name || findText(owned.name) === findText(row.name));
    const classify = row => ({...row, sameSpecies: sameSpecies(row), logPrice: Math.log(row.price),
      compatible: Boolean(owned.shiny) === Boolean(row.shiny) && (owned.power == null || row.power == null || (owned.power === 5) === (row.power === 5))
        && (!owned.rarity || !row.rarity || owned.rarity === row.rarity)});
    const sold = sales.filter(row => validPrice(row) && has(row.time) && row.time <= now && row.time >= now - 90 * day)
      .map(classify).sort((a, b) => b.time - a.time);
    const active = listings.filter(validPrice).map(row => classify({...row, active: true})).filter(row => row.sameSpecies
      || inRange(row.score, bounds.notaMin, bounds.notaMax) || inRange(row.level, bounds.nivelMin, bounds.nivelMax));
    const slopes = marketSlopes(sold, now);
    const rows = [...active, ...sold].map(row => {
      const {distance, comparison, adjustment, impacts} = compare(owned, row, slopes);
      const time = row.active ? row.listedAt : row.time;
      const age = has(time) ? Math.max(0, now - time) / day : 0;
      const weight = Math.exp(-distance - age / 42) * (row.active ? 0.4 : 1);
      return {...row, comparison, weight, distance, impacts, adjusted: row.logPrice + adjustment};
    });
    const matching = rows.filter(row => row.sameSpecies && row.compatible);
    const indirect = !matching.length;
    const candidates = indirect ? rows.filter(row => row.active && row.compatible && has(row.score) && has(row.level)) : matching;
    const sample = candidates.sort((a, b) => b.weight - a.weight).slice(0, 36);
    const soldCount = sample.filter(row => !row.active).length;
    const activeCount = sample.length - soldCount;
    const result = {rows, soldCount, activeCount, indirect, sample: new Set(sample)};
    if (!sample.length) return result;
    const distribution = field => sample.map(row => ({value: row[field], weight: row.weight}));
    const prices = distribution('adjusted');
    const center = quantile(prices, 0.5);
    const base = quantile(distribution('logPrice'), 0.5);
    const sumWeight = sample.reduce((sum, row) => sum + row.weight, 0);
    const effective = sumWeight ** 2 / sample.reduce((sum, row) => sum + row.weight ** 2, 0);
    const averageDistance = sample.reduce((sum, row) => sum + row.weight * row.distance, 0) / sumWeight;
    const spread = Math.max(0.09, (quantile(prices, 0.8) - quantile(prices, 0.2)) / 2,
      (indirect ? 0.32 : 0.16) / Math.sqrt(effective) + (soldCount ? 0 : 0.13) + Math.min(0.25, averageDistance * 0.04));
    const amount = value => Math.max(minimum ?? 1, Math.min(Number.MAX_SAFE_INTEGER, Math.round(Math.exp(value))));
    const confidence = indirect || soldCount < 2 || effective < 1.8 || spread > 0.4 || averageDistance > 2.5 ? 'Baixa'
      : soldCount >= 4 && effective >= 4 && spread <= 0.23 && averageDistance <= 1.25 ? 'Alta' : 'Moderada';
    const factors = ['Nota', 'Nível', 'Potência, qualidade e IV', 'Potencial', 'Refino e golpes', 'Poder PvP', 'Poder PvE']
      .map((name, i) => ({name, impact: sample.reduce((sum, row) => sum + row.weight * row.impacts[i], 0) / sumWeight}))
      .filter(({impact}) => Math.abs(impact) >= 0.015)
      .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
    return {...result, suggested: amount(center), base: amount(base), lower: amount(center - spread),
      upper: amount(center + spread), confidence, factors};
  }

  function assessSale(quote, updated, now = Date.now(), sales) {
    const neutral = {tone: 'neutral', target: null};
    if (!quote && !sales?.length) return {...neutral, label: 'Sem cotação'};
    if (!updated || now - updated > maxQuoteAgeMs) return {...neutral, label: 'Cotação antiga'};
    const {lowest, average, volume} = quote ?? {};
    const prices = sales?.map(sale => sale.unitPrice).filter(price => Number.isSafeInteger(price) && price > 0)
      .sort((a, b) => a - b);
    const sufficient = prices?.length >= 3;
    const quantile = fraction => prices[Math.round((prices.length - 1) * fraction)];
    const reference = sufficient ? quantile(0.5) : average;
    if (!reference || (!sufficient && (volume ?? 0) < 7)) return {...neutral, label: 'Poucas vendas'};
    const target = lowest ?? reference;
    if (!lowest) return {...neutral, target, reference, label: 'Sem anúncios ativos'};
    const difference = (target - reference) / reference;
    if (difference >= 0.1) return {tone: 'sell', target, reference, difference, label: 'Mercado na alta'};
    if (difference <= -0.1) return {tone: 'wait', target, reference, difference, label: 'Mercado na baixa'};
    return {...neutral, target, reference, difference, label: 'Dentro da faixa habitual'};
  }

  function assessPokemonMarket(estimate, {now = Date.now(), partial = false} = {}) {
    if (!estimate.suggested) return {label: 'Sem referências comparáveis nesta moeda'};
    if (estimate.indirect) return {label: 'Momento incerto · referência de outras espécies'};
    const rows = [...estimate.sample];
    const recent = rows.filter(row => !row.active && row.time >= now - 21 * day);
    const active = rows.filter(row => row.active && row.sameSpecies);
    if (recent.length < 2) return {label: 'Aguardar · poucas vendas comparáveis em 21 dias'};
    const adjustedPrice = (sample, fraction) => quantile(sample.map(row => ({value: row.adjusted, weight: row.weight})), fraction);
    const sold = adjustedPrice(recent, 0.5);
    const safePrice = value => Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.round(Math.exp(value))));
    const reference = estimate.confidence === 'Baixa' ? undefined : safePrice(sold);
    if (!active.length) return {reference, label: partial ? 'Vendas recentes · consulta da vitrine incompleta'
      : 'Vendas recentes · nenhum anúncio comparável encontrado'};
    if (partial || !reference) return {label: 'Momento incerto · amostra limitada ou consulta parcial'};
    const asking = adjustedPrice(active, 0.25);
    const competitive = safePrice(asking);
    const tone = asking < sold + Math.log(0.9) ? 'wait' : 'sell';
    const label = tone === 'wait' ? 'Aguardar · concorrência abaixo das vendas recentes'
      : 'Boa hora para vender · vendas recentes e preços competitivos';
    return {reference, competitive, tone, label};
  }

  return Object.freeze({assessSale, assessPokemonMarket, estimatePokemonPrice});
})();
