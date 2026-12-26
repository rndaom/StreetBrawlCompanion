import { describe, expect, it } from 'vitest';
import catalog from '../data/public-catalog.json';
import { enhancedStats, estimatePriorGames, fetchStreetBrawlData, STREET_BRAWL_PATCH_START, STREET_BRAWL_PATCHES, streetBrawlWindow } from '../src/screen/street-brawl-fetch';

const DAY = 86_400;
const HOTFIX = STREET_BRAWL_PATCHES.find(patch => patch.items)!;
/** Before the hotfix: one window for every item. */
const NOW = STREET_BRAWL_PATCH_START + 20 * DAY;
/** After it: its items count from the hotfix on. */
const LATER = HOTFIX.since + 10 * DAY;

/** A small deterministic API: two heroes (one thin), 30 items (item 29 is one the hotfix changed), ability ids 11-14 / 21-24. `fail` marks requests that answer 504. */
function mockApi(fail: (url: string) => boolean = () => false) {
  const urls: string[] = [];
  const items = Array.from({ length: 30 }, (_, index) => ({ id: 100 + index, class_name: index === 29 ? HOTFIX.items![0]! : `upgrade_${index}`, name: `Item ${index}`, type: 'upgrade', shopable: true,
    item_tier: 1 + index % 4, item_slot_type: 'weapon' }));
  const heroes = [
    { id: 1, class_name: 'hero_a', name: 'A', item_draft_bucketing: { upgrade_0: { bucket: 'Good' }, upgrade_1: { bucket: 'Normal' } } },
    { id: 2, class_name: 'hero_b', name: 'B', item_draft_bucketing: {} },
  ];
  // Item i wins (45 + i % 10)% of its games; hero rows differ per hero.
  const rows = (scale: number, bucket?: number) => items.map((item, index) => ({ item_id: item.id, ...(bucket ? { bucket } : {}),
    matches: scale * (10 + index), wins: Math.round(scale * (10 + index) * (0.45 + (index % 10) / 100)) }));
  const fetchJson = async (url: string): Promise<unknown> => {
    urls.push(url);
    if (fail(url)) throw new Error('HTTP 504');
    const path = url.replace('https://api.deadlock-api.com', '');
    const from = Number(new URL(url).searchParams.get('min_unix_timestamp'));
    // The hotfix turned item 29 from the best item (70%) into an average one (50%).
    const patched = (list: ReturnType<typeof rows>) => list.map(row => row.item_id !== 129 ? row
      : { ...row, matches: 1_000, wins: from >= HOTFIX.since ? 500 : 700 });
    if (path.startsWith('/v1/assets/items')) return items;
    if (path.startsWith('/v1/assets/heroes')) return heroes;
    if (path.startsWith('/v1/analytics/hero-stats')) return [{ hero_id: 1, wins: 6000, matches: 12_000 }, { hero_id: 2, wins: 900, matches: 2_000 }];
    if (path.startsWith('/v1/analytics/hero-counter-stats')) return [{ hero_id: 1, enemy_hero_id: 2, wins: 300, matches_played: 500 }];
    if (path.startsWith('/v1/analytics/ability-order-stats')) {
      const base = path.includes('hero_id=1') ? 10 : 20;
      // One empty order (the API returns these) and one with an unknown ability id.
      return [{ abilities: [], wins: 50, matches: 90 }, { abilities: [base + 1, base + 2, base + 1, base + 3], wins: 300, matches: 500 },
        { abilities: [base + 1, 999], wins: 10, matches: 20 }];
    }
    if (path.startsWith('/v1/analytics/item-permutation-stats')) {
      // Every pair of the first ten items, 2,000 games; items 0 and 1 win 4 points more together.
      const pairs = [];
      for (let a = 0; a < 10; a++) for (let b = a + 1; b < 10; b++) {
        const rate = (0.45 + a / 100) + (0.45 + b / 100) - 0.5 + (a === 0 && b === 1 ? 0.04 : 0);
        pairs.push({ item_ids: [100 + a, 100 + b], wins: Math.round(2_000 * rate), losses: 0, matches: 2_000 });
      }
      // Item 29 beside item 0: far better than expected before the hotfix, as expected since.
      for (let a = 0; a < 10; a++) pairs.push({ item_ids: [100 + a, 129], wins: Math.round(3_000 * ((0.45 + a / 100) + (from >= HOTFIX.since ? 0 : 0.2) + (a === 0 && from < HOTFIX.since ? 0.1 : 0))), losses: 0, matches: 3_000 });
      return [...pairs, { item_ids: [100, 999], wins: 600, losses: 0, matches: 1_000 }];
    }
    if (path.includes('enhanced_items=only')) return rows(5).map(row => ({ ...row, wins: Math.round(row.matches * 0.53) }));
    if (path.includes('game_mode=normal')) return [{ item_id: 100, bucket: 1 }, { item_id: 101, bucket: 1 }, { item_id: 102, bucket: 2 }, { item_id: 104, bucket: 2 }]
      .map((row, index) => ({ ...row, wins: 0, matches: [3_000, 3_000, 200, 400][index]! }));
    if (path.includes('bucket=hero')) return patched([...rows(30, 1), ...rows(3, 2)]);
    if (path.includes('bucket=enemy_hero')) return patched([...rows(20, 1), ...rows(20, 2)]);
    if (path.includes('hero_id=2')) return patched(rows(9));
    if (path.startsWith('/v1/analytics/item-stats')) return patched(rows(100));
    throw new Error(`unexpected ${path}`);
  };
  return { urls, fetchJson };
}
const slots = new Map([11, 12, 13, 14, 21, 22, 23, 24].map(id => [String(id), (id % 10) - 1]));

describe('Street Brawl download', () => {
  it('reads only the current patch window: since the patch, at least 14 and at most 45 days back', () => {
    expect(streetBrawlWindow(NOW).since).toBe(STREET_BRAWL_PATCH_START);
    expect(streetBrawlWindow(STREET_BRAWL_PATCH_START + 3 * DAY).since).toBe(STREET_BRAWL_PATCH_START + 3 * DAY - 14 * DAY);
    expect(streetBrawlWindow(STREET_BRAWL_PATCH_START + 100 * DAY).since).toBe(STREET_BRAWL_PATCH_START + 55 * DAY);
    // Whole UTC days, so the API can answer every refresh of the day from its cache.
    expect(streetBrawlWindow(STREET_BRAWL_PATCH_START + 3 * DAY + 12_345).since).toBe(STREET_BRAWL_PATCH_START + 3 * DAY - 14 * DAY);
    expect(streetBrawlWindow(STREET_BRAWL_PATCH_START + 3 * DAY + 12_345).since % DAY).toBe(0);
    expect(streetBrawlWindow(NOW, NOW - 12_345).since).toBe(NOW - 12_345);
    expect(streetBrawlWindow(NOW).wideSince).toBe(NOW - 90 * DAY);
    expect(streetBrawlWindow(NOW, 12345).since).toBe(12345);
  });

  it('puts the window on every analytics request and gives a thin hero the wide window', async () => {
    const { urls, fetchJson } = mockApi();
    const data = await fetchStreetBrawlData(slots, fetchJson, { now: NOW });
    const { since, wideSince } = streetBrawlWindow(NOW);
    const analytics = urls.filter(url => url.includes('/analytics/'));
    expect(analytics.length).toBeGreaterThan(8);
    for (const url of analytics) {
      const start = Number(new URL(url).searchParams.get('min_unix_timestamp'));
      expect(start === wideSince || start >= since).toBe(true);
    }
    // Hero B (2,000 games) re-reads its own rows over the wide window; hero A keeps the patch window.
    expect(analytics.filter(url => url.includes(`min_unix_timestamp=${wideSince}`)).every(url => /hero_id=2/.test(url))).toBe(true);
    // Its per-enemy rows stay in the patch window, like the all-hero result they are compared with.
    const enemyRequests = analytics.filter(url => url.includes('bucket=enemy_hero'));
    expect(enemyRequests.length).toBeGreaterThan(0);
    expect(enemyRequests.some(url => url.includes(`min_unix_timestamp=${wideSince}`))).toBe(false);
    // Matchups count every enemy, not only the one in the same lane.
    expect(analytics.find(url => url.includes('hero-counter-stats'))).toContain('same_lane_filter=false');
    expect(analytics.some(url => url.includes('hero_id=2') && url.includes(`min_unix_timestamp=${wideSince}`))).toBe(true);
    expect(data.heroes.hero_b!.wideWindow).toBe(true);
    expect(data.heroes.hero_a!.wideWindow).toBeUndefined();
    expect(data.window).toEqual({ since: new Date(since * 1000).toISOString(), wideSince: new Date(wideSince * 1000).toISOString() });
    expect(data.schemaVersion).toBe(2);
  });

  it('asks for item results in short stretches that join up without gaps or overlaps', async () => {
    const { urls, fetchJson } = mockApi();
    await fetchStreetBrawlData(slots, fetchJson, { now: LATER });
    const since = streetBrawlWindow(LATER).since;
    const stretches = (part: string) => urls.filter(url => url.includes(part)).map(url => new URL(url).searchParams)
      .map(query => ({ from: Number(query.get('min_unix_timestamp')), to: query.has('max_unix_timestamp') ? Number(query.get('max_unix_timestamp')) + 1 : null }));
    for (const [part, days] of [['enhanced_items=only', 3], ['bucket=enemy_hero', 7]] as const) {
      const list = stretches(part);
      expect(list[0]!.from).toBe(since);
      list.forEach((stretch, index) => expect(stretch.to).toBe(list[index + 1]?.from ?? null));
      expect(list.every(stretch => (stretch.to ?? LATER) - stretch.from <= days * DAY)).toBe(true);
      expect(list.some(stretch => stretch.from === HOTFIX.since)).toBe(true);
    }
  });

  it('counts an item changed by a later patch only since that patch, in every statistic', async () => {
    const changed = HOTFIX.items![0]!;
    const before = await fetchStreetBrawlData(slots, mockApi().fetchJson, { now: NOW });
    const after = await fetchStreetBrawlData(slots, mockApi().fetchJson, { now: LATER });
    expect(before.globalItemStats[changed]!.winRate).toBe(0.7);
    for (const stats of [after.globalItemStats, after.heroes.hero_a!.itemStats, after.heroes.hero_b!.itemStats, after.heroes.hero_a!.versusItemStats!]) {
      expect(stats[changed]!.winRate).toBe(0.5);
      // Two weekly stretches of 1,000 games since the hotfix; the others also count the weeks before it.
      expect(stats[changed]!.matches).toBe(2_000);
    }
    // The rest of the table does not move: same win rates against the same reference, only more games.
    expect(after.globalItemStats.upgrade_3!.winRate).toBe(before.globalItemStats.upgrade_3!.winRate);
    expect(after.globalItemStats.upgrade_3!.matches).toBeGreaterThan(before.globalItemStats.upgrade_3!.matches);
    // Enhanced copies come in three-day stretches: 4 since the hotfix (195 games each), 12 in all.
    expect(after.enhanced!.items[changed]!.matches).toBe(4 * 195);
    expect(after.enhanced!.items.upgrade_3!.matches).toBe(12 * 65);
    const lift = (data: typeof after, a: string, b: string) => {
      const { items, rows } = data.itemPairs!;
      const found = [];
      for (let at = 0; at < rows.length; at += 4) if ([items[rows[at]!], items[rows[at + 1]!]].sort().join() === [a, b].sort().join()) found.push(rows[at + 2]!);
      return found;
    };
    expect(lift(before, 'upgrade_0', changed)[0]!).toBeGreaterThan(200);
    expect(lift(after, 'upgrade_0', changed)).toHaveLength(1);
    expect(Math.abs(lift(after, 'upgrade_0', changed)[0]!)).toBeLessThan(100);
    expect(lift(after, 'upgrade_0', 'upgrade_1')).toEqual(lift(before, 'upgrade_0', 'upgrade_1'));
  });

  it('names only real items in the patch table, oldest patch first', () => {
    const known = new Set(catalog.items.map(item => item.id));
    for (const patch of STREET_BRAWL_PATCHES) expect((patch.items ?? []).filter(id => !known.has(id))).toEqual([]);
    expect(STREET_BRAWL_PATCHES.map(patch => patch.since)).toEqual(STREET_BRAWL_PATCHES.map(patch => patch.since).sort((a, b) => a - b));
    expect(STREET_BRAWL_PATCHES[0]!.items).toBeUndefined();
  });

  it('rebuilds a missing Good list from normal-mode pick rates, and leaves it empty when they cannot be read', async () => {
    const data = await fetchStreetBrawlData(slots, mockApi().fetchJson, { now: NOW });
    expect(data.heroes.hero_a!.good).toEqual(['upgrade_0']); // the published list wins
    expect(data.heroes.hero_b!.good).toEqual(['upgrade_2']); // 10% of players for tier 3 (needs 7.5%); 20% for tier 1 (needs 22.5%) is not enough
    const without = await fetchStreetBrawlData(slots, mockApi(url => url.includes('game_mode=normal')).fetchJson, { now: NOW });
    expect(without.heroes.hero_b!.good).toEqual([]);
    expect(without.globalItemStats).toEqual(data.globalItemStats);
  });

  it('drops empty and unreadable ability orders', async () => {
    const { fetchJson } = mockApi();
    const data = await fetchStreetBrawlData(slots, fetchJson, { now: NOW });
    expect(data.heroes.hero_a!.abilityOrders).toEqual([{ order: '0102', wins: 300, matches: 500 }]);
    expect(data.heroes.hero_b!.abilityOrders).toEqual([{ order: '0102', wins: 300, matches: 500 }]);
  });

  it('keeps per-hero results raw (relative to the hero\'s own average) with an estimated shrinkage prior', async () => {
    const { fetchJson } = mockApi();
    const data = await fetchStreetBrawlData(slots, fetchJson, { now: NOW });
    const stats = data.heroes.hero_a!.itemStats;
    const weighted = Object.values(stats).reduce((sum, stat) => sum + stat.delta * stat.matches, 0);
    expect(Math.abs(weighted)).toBeLessThan(Object.keys(stats).length); // raw deltas average out around the hero's base
    expect(stats.upgrade_9!.delta).toBeCloseTo(stats.upgrade_9!.winRate - (stats.upgrade_0!.winRate - stats.upgrade_0!.delta), 2);
    expect(data.heroPriorMatches).toBeGreaterThanOrEqual(100);
    expect(data.heroes.hero_a!.good).toEqual(['upgrade_0']);
    expect(data.enhanced!.meanUplift).toBeGreaterThan(0);
  });

  it('adds the all-hero item-pair table in compact form', async () => {
    const { urls, fetchJson } = mockApi();
    const data = await fetchStreetBrawlData(slots, fetchJson, { now: NOW });
    const pairUrl = urls.find(url => url.includes('item-permutation-stats'))!;
    expect(pairUrl).toContain('comb_size=2');
    expect(pairUrl).toContain('min_matches=1000');
    expect(pairUrl).not.toContain('hero_id');
    const pairs = data.itemPairs!;
    // 55 pairs of known items; the one with an unknown item is dropped.
    expect(pairs.rows.length).toBe(55 * 4);
    expect(pairs.items).toContain('upgrade_0');
    const at = Array.from({ length: 55 }, (_, index) => index * 4)
      .find(index => [pairs.items[pairs.rows[index]!], pairs.items[pairs.rows[index + 1]!]].sort().join() === 'upgrade_0,upgrade_1')!;
    expect(pairs.rows[at + 2]!).toBeGreaterThan(200); // win-rate points x 10,000
    expect(pairs.rows[at + 3]!).toBe(2_000);
  });

  it('fails the whole refresh when a Street Brawl request keeps failing', async () => {
    await expect(fetchStreetBrawlData(slots, mockApi(url => url.includes('enhanced_items=only')).fetchJson, { now: NOW })).rejects.toThrow('504');
  });

  it('estimates a prior from the spread of effects beyond sampling noise', () => {
    // True effects ±0.02 (variance 0.0004) with negligible noise: about 0.25 / 0.0004 = 625 games.
    const samples = Array.from({ length: 200 }, (_, index) => ({ effect: index % 2 ? 0.02 : -0.02, noise: 0 }));
    expect(estimatePriorGames(samples, 1)).toBeGreaterThan(600);
    expect(estimatePriorGames(samples, 1)).toBeLessThan(650);
    // All spread explained by noise: maximum shrinkage.
    expect(estimatePriorGames(samples.map(sample => ({ ...sample, noise: 0.001 })), 1)).toBe(20_000);
    expect(estimatePriorGames(samples.slice(0, 5), 777)).toBe(777);
  });

  it('shrinks each item\'s Enhanced uplift toward the mean uplift', () => {
    const only = Array.from({ length: 30 }, (_, index) => ({ item_id: index, wins: index === 0 ? 30 : 5_300, matches: index === 0 ? 40 : 10_000 }));
    const none = Array.from({ length: 30 }, (_, index) => ({ item_id: index, wins: 50_000, matches: 100_000 }));
    const result = enhancedStats(only, none, id => `item_${id}`)!;
    expect(result.meanUplift).toBeCloseTo(0.03, 2);
    // A 40-game item at +25 points is pulled most of the way back to the mean.
    expect(result.items.item_0!.uplift).toBeLessThan(0.1);
    expect(result.items.item_0!.uplift).toBeGreaterThan(result.meanUplift);
    expect(result.share).toBeCloseTo(290_040 / (290_040 + 3_000_000), 3);
  });
});
