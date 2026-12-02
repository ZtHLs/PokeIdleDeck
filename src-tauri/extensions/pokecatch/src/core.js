'use strict';

globalThis.WeeklyCatch = (() => {
  const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ');
  const key = value => clean(value).normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[’‘]/g, "'").replace(/[‐‑–]/g, '-');
  const number = value => {
    const text = clean(value);
    if (!/^\d+$|^\d{1,3}(?:[., ]\d{3})+$/.test(text)) return NaN;
    return Number(text.replace(/\D/g, ''));
  };
  function planMap(hunts, trainerLevel, caught, caughtIds, matchups) {
    const byRegion = new Map();
    const all = new Set();
    let target;
    let priority = Infinity;
    for (const hunt of hunts) {
      if (hunt.minLevel > trainerLevel) continue;
      const region = byRegion.get(hunt.regionId) ?? {pending: new Set(), total: new Set()};
      byRegion.set(hunt.regionId, region);
      const missing = [];
      for (const name of hunt.species) {
        const species = key(name);
        region.total.add(species);
        if (caught.has(species) || (name === hunt.name && caughtIds.has(hunt.primaryId))) continue;
        all.add(species);
        region.pending.add(species);
        missing.push(species);
      }
      const rank = Object.hasOwn(matchups ?? {}, hunt.slug) ? matchups[hunt.slug] : 2;
      if (missing.length && (!target || rank < priority || (rank === priority && hunt.minLevel < target.minLevel))) {
        target = {...hunt, missing};
        priority = rank;
      }
    }
    if (!target) return {pending: 0};
    const region = byRegion.get(target.regionId);
    return {target, regionRemaining: region.pending.size, regionTotal: region.total.size, pending: all.size};
  }

  return {clean, key, number, planMap};
})();
