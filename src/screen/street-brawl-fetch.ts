import type { AbilityOrder, EnhancedStat, ItemPairs, ItemStat, MatchupStat, StreetBrawlData } from './street-brawl-data';
import { buildItemPairs, MIN_PAIR_GAMES, type PairRow } from './item-synergy';

/**
 * Downloads Street Brawl item win rates, per-hero Good lists and ability upgrade orders from the
 * public deadlock-api (no key; about 80 requests, one at a time). Run by
 * scripts/sync-street-brawl-data.mjs, which writes the snapshot the mod ships with.
 */
export const STREET_BRAWL_API = 'https://api.deadlock-api.com';
/** Format of the download; isStreetBrawlData rejects older saved copies (their per-hero deltas were shrunk differently). */
export const STREET_BRAWL_SCHEMA = 2;
/** A balance patch: `items` lists what it changed (class names); without the list everything may have changed. */
export interface BalancePatch { since: number; items?: readonly string[] }
/**
 * Balance patches, oldest first (Unix seconds). Statistics start at the last patch without an item
 * list; an item named by a later patch only counts games since that patch. After the next patch add
 * a line: with `items` for a small one, without for a general one (older lines can then go).
 */
export const STREET_BRAWL_PATCHES: readonly BalancePatch[] = [
  // Client 6871, live 2026-11-26 17:24 UTC; from the next whole day.
  { since: Date.UTC(2026, 10, 27) / 1000 },
  // Street Brawl hotfix 12-19, client 6915, live 2026-12-20 04:50 UTC.
  { since: Date.UTC(2026, 11, 20, 5) / 1000, items: ['upgrade_icarus_wings', 'upgrade_celestial_guidance', 'upgrade_eldritch_shot', 'upgrade_shadow_strike',
    'upgrade_electric_slippers', 'upgrade_glitch', 'upgrade_rescue_beam', 'upgrade_greater_withering_whip', 'upgrade_ability_power_shard'] },
];
export const STREET_BRAWL_PATCH_START = Math.max(...STREET_BRAWL_PATCHES.filter(patch => !patch.items).map(patch => patch.since));
const DAY = 86_400;
/** Wait before the second try of a request. */
const RETRY_MS = 3_000;
/** Item results are asked for this many days at a time and summed: the API gives up on a query after about 20 seconds (Enhanced splits are the slowest). */
const CHUNK_DAYS = 7;
const ENHANCED_CHUNK_DAYS = 3;
/** A patch younger than this leaves too few games; the window then reaches back this far anyway. */
const MIN_WINDOW_DAYS = 14;
/** A stale patch date never pulls in more than this many days of games. */
const MAX_WINDOW_DAYS = 45;
/** Heroes with too little data in the patch window use this wider window for their own rows. */
const WIDE_WINDOW_DAYS = 90;
/** A hero with fewer games than this in the patch window has its per-hero rows re-read over the wide window. */
const MIN_HERO_GAMES = 8_000;
/** Ability orders covering fewer games than this are re-read over the wide window. */
const MIN_ORDER_GAMES = 400;
/** An item with fewer games than this in a group is left out (the API's own default). */
const MIN_ITEM_GAMES = 20;
/**
 * The game lists an item as Good for a hero once enough of the hero's players buy it in normal
 * matches (m_flGoodItemPickRateThreshold in generic_data.vdata, percent by tier; none for tier 5).
 * The published lists are empty since client 6868 at the latest, so they are rebuilt from the API's pick rates.
 * Those run higher than the game's own: draft shares jump at about 1.5 times its thresholds.
 */
const GOOD_PICK_RATE: Readonly<Record<number, number>> = { 1: 0.15, 2: 0.10, 3: 0.05, 4: 0.05 };
const GOOD_PICK_RATE_SCALE = 1.5;
/** Pick rates are read over the last days only: the game's lists follow what is popular now, and four weeks time out. */
const GOOD_WINDOW_DAYS = 6;
/** Matches of evidence that count as much as the average when smoothing all-hero and per-enemy win rates. */
const PRIOR_MATCHES = 750;
/** Hero-vs-hero samples are smaller; a matchup needs this many games before it is kept. */
const MIN_MATCHUP_GAMES = 200;
const PRIOR_MATCHUP_GAMES = 400;
/** Ability orders need this many games to be listed (the API default; 20 dropped rare but valid orders). */
const MIN_ORDER_MATCHES = 10;
/** Bounds for the estimated prior strengths (games), so a degenerate estimate cannot switch shrinkage off or make it absolute. */
const PRIOR_BOUNDS = [100, 20_000] as const;
const REQUEST_TIMEOUT_MS = 30_000;

interface ApiItem { id: number; class_name: string; name: string; type: string; shopable?: boolean; disabled?: boolean; item_tier: number; item_slot_type: string; is_active_item?: boolean; shop_image?: string }
interface ApiHero { id: number; class_name: string; name: string; hero_type?: string; gun_tag?: string; player_selectable?: boolean; item_draft_bucketing?: Record<string, { bucket?: string }> }
interface ItemRow { item_id: number; bucket?: number; wins: number; matches: number }
/** Start and end (exclusive; open when left out) in Unix seconds. */
type Range = readonly [from: number, to?: number];
interface OrderRow { abilities: number[]; wins: number; matches: number }
interface HeroStatRow { hero_id: number; wins: number; matches: number }
interface CounterRow { hero_id: number; enemy_hero_id: number; wins: number; matches_played: number }

export interface StreetBrawlFetchOptions {
  /** Current time in Unix seconds (default: now). */
  now?: number;
  /** Override the start of the patch window (Unix seconds). */
  since?: number;
}

/** The patch window (Unix seconds) used for every analytics request, and the wider fallback window for thin heroes. */
export function streetBrawlWindow(now = Math.floor(Date.now() / 1000), since?: number): { since: number; wideSince: number } {
  const start = since ?? Math.min(now - MIN_WINDOW_DAYS * DAY, Math.max(now - MAX_WINDOW_DAYS * DAY, STREET_BRAWL_PATCH_START));
  // Whole UTC days: a start that moves every second is a new, uncached query for the API, and its heavier
  // queries (Enhanced splits) then failed with 504s.
  const day = (value: number) => Math.floor(value / DAY) * DAY;
  const first = since === undefined ? day(start) : Math.floor(start);
  // The wide window is floored to the day even with an explicit start (a script's), so it stays cacheable.
  return { since: first, wideSince: Math.min(first, day(now - WIDE_WINDOW_DAYS * DAY)) };
}

function heroResult(row: HeroStatRow | undefined): { winRate?: number; matches?: number } {
  return row && row.matches > 0 ? { winRate: Math.round(row.wins / row.matches * 1_000) / 1_000, matches: row.matches } : {};
}
const isoDay = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
const clampPrior = (value: number) => Math.round(Math.max(PRIOR_BOUNDS[0], Math.min(PRIOR_BOUNDS[1], value)));

/**
 * Empirical-Bayes prior strength (in games) from method of moments: the spread of observed
 * effects is true spread plus binomial noise, so true variance = observed variance minus
 * the mean sampling variance, and a mean win rate p is worth p(1-p)/variance games.
 * `samples` are (effect, sampling variance) pairs.
 */
export function estimatePriorGames(samples: readonly { effect: number; noise: number }[], fallback: number): number {
  if (samples.length < 20) return fallback;
  const mean = samples.reduce((sum, sample) => sum + sample.effect, 0) / samples.length;
  const spread = samples.reduce((sum, sample) => sum + (sample.effect - mean) ** 2, 0) / (samples.length - 1);
  const noise = samples.reduce((sum, sample) => sum + sample.noise, 0) / samples.length;
  const signal = spread - noise;
  return signal > 0 ? clampPrior(0.25 / signal) : PRIOR_BOUNDS[1];
}

export async function fetchStreetBrawlData(abilitySlots: ReadonlyMap<string, number>,
  fetchJson: (url: string) => Promise<unknown> = async url => {
    // A hung request would otherwise block every later refresh; retry 429/503 with backoff / Retry-After.
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (response.ok) return response.json();
      if ((response.status === 429 || response.status === 503) && attempt < 4) {
        const header = Number(response.headers.get('retry-after'));
        const waitMs = Number.isFinite(header) && header > 0 ? Math.min(header * 1_000, 15_000) : 2_000 * (attempt + 1);
        await new Promise(resolve => setTimeout(resolve, waitMs));
        continue;
      }
      throw new Error(`${url}: HTTP ${response.status}`);
    }
    throw new Error(`${url}: HTTP 429`);
  }, options: StreetBrawlFetchOptions = {}): Promise<StreetBrawlData> {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const window = streetBrawlWindow(now, options.since);
  const get = <T>(path: string) => fetchJson(`${STREET_BRAWL_API}${path}`) as Promise<T>;
  const mode = (since = window.since) => `game_mode=street_brawl&min_unix_timestamp=${since}`;
  const list = <T>(value: unknown) => (Array.isArray(value) ? value : []) as T[];
  /** One retry: a single 504 or timeout must not discard the whole refresh. A second one does, so no result is silently missing or old. */
  const required = <T>(path: string) => get<T>(path)
    .catch(() => new Promise<void>(resolve => setTimeout(resolve, RETRY_MS)).then(() => get<T>(path)));
  // Each later item patch splits the window. Items it changed only count the parts since then, all others every part.
  const patches = STREET_BRAWL_PATCHES.filter(patch => patch.items && patch.since > window.since && patch.since < now);
  const parts = [window.since, ...patches.map(patch => patch.since)].map((from, index): Range => [from, patches[index]?.since]);
  const itemRows = async (query: string, [from, to]: Range) => list<ItemRow>(await required(
    `/v1/analytics/item-stats?${mode(from)}${to === undefined ? '' : `&max_unix_timestamp=${to - 1}`}&min_matches=1${query}`));
  const chunks = ([from, to]: Range, days: number): Range[] => (to ?? now) - from > days * DAY
    ? [[from, from + days * DAY], ...chunks([from + days * DAY, to], days)] : [[from, to]];
  /** Item results per part of the window; an item can have several rows, which are summed later. */
  const itemParts = async (query = '', days = CHUNK_DAYS) => {
    const result: ItemRow[][] = [];
    for (const part of parts) {
      const rows: ItemRow[] = [];
      for (const range of chunks(part, days)) rows.push(...await itemRows(query, range));
      result.push(rows);
    }
    return result;
  };
  const items = await required<ApiItem[]>('/v1/assets/items?language=english');
  const allHeroes = await required<ApiHero[]>('/v1/assets/heroes?only_active=true&language=english');
  const global = await itemParts();
  const perHero = await itemParts('&bucket=hero');
  const perEnemy = await itemParts('&bucket=enemy_hero');
  const heroStats = await required<HeroStatRow[]>(`/v1/analytics/hero-stats?${mode()}`);
  // Street Brawl teams fight together, so every enemy counts; the API's default only takes the one in the same lane.
  const counters = await required<CounterRow[]>(`/v1/analytics/hero-counter-stats?${mode()}&same_lane_filter=false`);
  const enhancedParts = await itemParts('&enhanced_items=only', ENHANCED_CHUNK_DAYS);
  // Item pairs (all heroes; per-hero pairs are too thin to add anything, see item-synergy.ts).
  const pairRows: PairRow[][] = [];
  for (const [from] of parts) pairRows.push(list<PairRow>(await required(`/v1/analytics/item-permutation-stats?${mode(from)}&comb_size=2&min_matches=${MIN_PAIR_GAMES}`)));
  // Normal-mode pick rates only shape the Good lists: without them the lists stay empty (the sync script reports it).
  const normal = `game_mode=normal&min_unix_timestamp=${Math.floor(now / DAY - GOOD_WINDOW_DAYS) * DAY}`;
  const [normalItems, normalHeroes] = await required<ItemRow[]>(`/v1/analytics/item-stats?${normal}&bucket=hero`)
    .then(async rows => [list<ItemRow>(rows), list<HeroStatRow>(await required(`/v1/analytics/hero-stats?${normal}`))] as const)
    .catch(() => [[], []] as const);
  const heroes = allHeroes.filter(hero => hero.player_selectable !== false);
  const draftable = items.filter(item => item.type === 'upgrade' && item.shopable && !item.disabled && !/\/items\/seasonal\//.test(item.shop_image ?? ''));
  const byId = new Map(draftable.map(item => [item.id, item]));
  /** The part of the window an item's results start in: 0, or the last patch that changed it. */
  const changedIn = new Map(patches.flatMap((patch, index) => patch.items!.map(className => [className, index + 1] as const)));
  const firstPart = (row: ItemRow) => changedIn.get(byId.get(row.item_id)!.class_name) ?? 0;
  /** One row per draftable item, summed over the given parts. */
  const sumRows = (rowParts: ItemRow[][]) => {
    const sums = new Map<number, ItemRow>();
    for (const row of rowParts.flat()) {
      if (!byId.has(row.item_id) || !(row.matches > 0)) continue;
      const sum = sums.get(row.item_id) ?? { item_id: row.item_id, wins: 0, matches: 0 };
      sum.wins += row.wins; sum.matches += row.matches;
      sums.set(row.item_id, sum);
    }
    return [...sums.values()].filter(row => row.matches >= MIN_ITEM_GAMES);
  };
  const baseOf = (rows: ItemRow[]) => {
    const wins = rows.reduce((sum, row) => sum + row.wins, 0), matches = rows.reduce((sum, row) => sum + row.matches, 0);
    return matches ? wins / matches : 0.5;
  };
  /**
   * Every item's row over the games since it last changed, with the average it is compared with: the
   * win rate of the unchanged items in those same games. With one reference group for all, a recently
   * changed item is on the same scale as the others and only its sample is smaller.
   */
  const measured = (rowParts: ItemRow[][]) => rowParts.flatMap((_, first) => {
    const rows = sumRows(rowParts.slice(first));
    const base = baseOf(rows.filter(row => firstPart(row) === 0));
    return rows.filter(row => firstPart(row) === first).map(row => ({ row, base }));
  });
  /** Win-rate points vs. the group average, smoothed toward that average (all-hero and per-enemy results). */
  const deltas = (rowParts: ItemRow[][]) => {
    const result: Record<string, ItemStat> = {};
    for (const { row, base } of measured(rowParts)) {
      const smoothed = (row.wins + PRIOR_MATCHES * base) / (row.matches + PRIOR_MATCHES);
      result[byId.get(row.item_id)!.class_name] = { delta: round4(smoothed - base), winRate: Math.round(row.wins / row.matches * 1_000) / 1_000, matches: row.matches };
    }
    return result;
  };
  /** Raw win-rate points vs. this hero's average item; streetBrawlFit shrinks them toward the all-hero result. */
  const rawDeltas = (rowParts: ItemRow[][]) => {
    const result: Record<string, ItemStat> = {};
    for (const { row, base } of measured(rowParts)) {
      result[byId.get(row.item_id)!.class_name] = { delta: round4(row.wins / row.matches - base), winRate: Math.round(row.wins / row.matches * 1_000) / 1_000, matches: row.matches };
    }
    return result;
  };
  const classOf = new Map(heroes.map(hero => [hero.id, hero.class_name]));
  const ownStats = new Map(list<HeroStatRow>(heroStats).map(row => [row.hero_id, row]));
  const matchups = new Map<number, Record<string, MatchupStat>>();
  for (const row of list<CounterRow>(counters)) {
    const enemy = classOf.get(row.enemy_hero_id); const own = ownStats.get(row.hero_id);
    if (!enemy || !classOf.has(row.hero_id) || !(row.matches_played >= MIN_MATCHUP_GAMES)) continue;
    const base = own && own.matches > 0 ? own.wins / own.matches : 0.5;
    const smoothed = (row.wins + PRIOR_MATCHUP_GAMES * base) / (row.matches_played + PRIOR_MATCHUP_GAMES);
    const record = matchups.get(row.hero_id) ?? {};
    record[enemy] = { delta: round4(smoothed - base), winRate: Math.round(row.wins / row.matches_played * 1_000) / 1_000, matches: row.matches_played };
    matchups.set(row.hero_id, record);
  }
  const ofHero = (rowParts: ItemRow[][], heroId: number) => rowParts.map(rows => rows.filter(row => row.bucket === heroId));
  const heroRows = new Map(heroes.map(hero => [hero.id, ofHero(perHero, hero.id)]));
  const orderRows = (rows: OrderRow[]) => list<OrderRow>(rows)
    .filter(row => Array.isArray(row.abilities) && row.abilities.length > 0 && row.matches > 0)
    .map(row => ({ order: row.abilities.map(id => abilitySlots.get(String(id)) ?? '?').join(''), wins: row.wins, matches: row.matches }))
    .filter(row => row.order.length > 0 && !row.order.includes('?'));
  const orderGames = (rows: AbilityOrder[]) => rows.reduce((sum, row) => sum + row.matches, 0);
  const orders = new Map<number, AbilityOrder[]>();
  const wide = new Set<number>();
  for (const hero of heroes) {
    // A thin hero (new, or rarely played) reads its own rows over the wider window; changed items still only since their patch.
    // Per-enemy rows stay in the patch window even then: counterResidual compares them with the
    // all-hero result, which is read over the patch window (its smoothing absorbs small samples).
    const thin = ownStats.size > 0 && (ownStats.get(hero.id)?.matches ?? 0) < MIN_HERO_GAMES;
    if (thin) {
      wide.add(hero.id);
      heroRows.get(hero.id)![0] = await itemRows(`&hero_id=${hero.id}`, [window.wideSince, parts[0]![1]]);
    }
    let heroOrders = orderRows(await required<OrderRow[]>(`/v1/analytics/ability-order-stats?hero_id=${hero.id}&${mode(thin ? window.wideSince : window.since)}&min_matches=${MIN_ORDER_MATCHES}`));
    if (!thin && orderGames(heroOrders) < MIN_ORDER_GAMES) {
      const wider = orderRows(await required<OrderRow[]>(`/v1/analytics/ability-order-stats?hero_id=${hero.id}&${mode(window.wideSince)}&min_matches=${MIN_ORDER_MATCHES}`));
      if (orderGames(wider) > orderGames(heroOrders)) { heroOrders = wider; wide.add(hero.id); }
    }
    orders.set(hero.id, heroOrders);
  }

  const globalItemStats = deltas(global);
  const heroItemStats = new Map(heroes.map(hero => [hero.id, rawDeltas(heroRows.get(hero.id)!)]));
  const draftableNames = new Set(draftable.map(item => item.class_name));
  const goodOf = (hero: ApiHero) => {
    const published = Object.entries(hero.item_draft_bucketing ?? {}).filter(([, value]) => value?.bucket === 'Good').map(([className]) => className);
    const players = normalHeroes.find(row => row.hero_id === hero.id)?.matches ?? 0;
    const popular = normalItems.filter(row => row.bucket === hero.id
      && row.matches >= GOOD_PICK_RATE_SCALE * (GOOD_PICK_RATE[byId.get(row.item_id)?.item_tier ?? 0] ?? Infinity) * players).map(row => byId.get(row.item_id)!.class_name);
    return (published.length ? published : popular).filter(className => draftableNames.has(className)).sort();
  };
  // How far one hero's result for an item departs from the all-hero result (beyond sampling noise)
  // sets how strongly per-hero results are pulled toward it; Valve's Good list shifts the starting point.
  const residuals: { effect: number; noise: number; good: boolean; matches: number }[] = [];
  for (const hero of heroes) {
    const good = new Set(goodOf(hero));
    for (const [itemId, stat] of Object.entries(heroItemStats.get(hero.id)!)) {
      const general = globalItemStats[itemId];
      if (!general) continue;
      const p = Math.min(0.99, Math.max(0.01, stat.winRate));
      residuals.push({ effect: stat.delta - general.delta, noise: p * (1 - p) / stat.matches, good: good.has(itemId), matches: stat.matches });
    }
  }
  const weightedMean = (rows: typeof residuals) => {
    const weight = rows.reduce((sum, row) => sum + row.matches, 0);
    return weight ? rows.reduce((sum, row) => sum + row.effect * row.matches, 0) / weight : 0;
  };
  const goodRows = residuals.filter(row => row.good), otherRows = residuals.filter(row => !row.good);
  const goodPrior = goodRows.length >= 20 && otherRows.length >= 20 ? round4(weightedMean(goodRows) - weightedMean(otherRows)) : 0;
  const heroPriorMatches = estimatePriorGames(residuals.filter(row => row.matches >= 100)
    .map(row => ({ effect: row.effect - (row.good ? goodPrior : 0), noise: row.noise })), 1_500);

  const currentRows = (rowParts: ItemRow[][]) => measured(rowParts).map(entry => entry.row);
  // The all-hero results count both versions of an item; without the Enhanced copies they are the plain item's.
  const enhancedRows = currentRows(enhancedParts);
  const enhancedById = new Map(enhancedRows.map(row => [row.item_id, row]));
  const plainRows = currentRows(global).map(row => {
    const copies = enhancedById.get(row.item_id);
    return copies ? { ...row, wins: row.wins - copies.wins, matches: row.matches - copies.matches } : row;
  });
  const enhanced = enhancedStats(enhancedRows, plainRows, id => byId.get(id)!.class_name);
  // Each pair counts the games since either item last changed, against the item win rates of those same games.
  const itemPairs = mergePairs(pairRows.map((rows, part) => buildItemPairs(rows, sumRows(global.slice(part)), id => byId.get(id)?.class_name, estimatePriorGames)),
    className => changedIn.get(className) ?? 0);
  return {
    schemaVersion: STREET_BRAWL_SCHEMA,
    source: `${STREET_BRAWL_API} (game_mode=street_brawl, games since ${isoDay(window.since)}${patches.map(patch => `, ${patch.items!.length} changed items since ${isoDay(patch.since)}`).join('')})`,
    fetchedAt: new Date().toISOString(), priorMatches: PRIOR_MATCHES,
    window: { since: new Date(window.since * 1000).toISOString(), wideSince: new Date(window.wideSince * 1000).toISOString() },
    heroPriorMatches, goodPrior,
    ...(enhanced ? { enhanced } : {}),
    ...(itemPairs ? { itemPairs } : {}),
    items: Object.fromEntries(draftable.map(item => [item.class_name, { id: item.id, name: item.name, tier: item.item_tier, slot: item.item_slot_type, active: !!item.is_active_item }])),
    globalItemStats,
    heroes: Object.fromEntries(heroes.map(hero => [hero.class_name, {
      id: hero.id, name: hero.name, type: hero.hero_type ?? null, gun: hero.gun_tag ?? null,
      good: goodOf(hero),
      itemStats: heroItemStats.get(hero.id) ?? {},
      versusItemStats: deltas(ofHero(perEnemy, hero.id)),
      abilityOrders: orders.get(hero.id) ?? [],
      ...heroResult(ownStats.get(hero.id)),
      matchups: matchups.get(hero.id) ?? {},
      ...(wide.has(hero.id) ? { wideWindow: true } : {}),
    }])),
  };
}

/** One pair table from one per part of the window: each pair is taken from the part its later-changed item starts in. */
function mergePairs(tables: readonly (ItemPairs | null)[], firstPart: (className: string) => number): ItemPairs | null {
  const main = tables[0];
  if (!main) return null;
  const items = [...new Set(tables.flatMap(table => table?.items ?? []))];
  const slots = new Map(items.map((className, index) => [className, index]));
  const rows: number[] = [];
  tables.forEach((table, part) => {
    if (!table) return;
    for (let at = 0; at < table.rows.length; at += 4) {
      const a = table.items[table.rows[at]!]!, b = table.items[table.rows[at + 1]!]!;
      if (Math.max(firstPart(a), firstPart(b)) === part) rows.push(slots.get(a)!, slots.get(b)!, table.rows[at + 2]!, table.rows[at + 3]!);
    }
  });
  return { ...main, items, rows };
}

/**
 * Enhanced cards keep the item's id, so the API reports them separately (`enhanced_items=only`). The uplift is the Enhanced version's win rate minus the plain item's, shrunk
 * toward the mean uplift over all items by an estimated prior. Share is the fraction of drafted
 * copies that were Enhanced (players favour Enhanced cards, so it is an upper bound on how
 * often a random card is Enhanced).
 */
export function enhancedStats(only: readonly ItemRow[], none: readonly ItemRow[], className: (id: number) => string): StreetBrawlData['enhanced'] | null {
  const plain = new Map(none.map(row => [row.item_id, row]));
  const pairs = only.filter(row => row.matches > 0 && (plain.get(row.item_id)?.matches ?? 0) > 0)
    .map(row => ({ row, plain: plain.get(row.item_id)! }))
    .map(({ row, plain }) => {
      const enhancedRate = row.wins / row.matches, plainRate = plain.wins / plain.matches;
      const clamp = (p: number) => Math.min(0.99, Math.max(0.01, p));
      return { row, uplift: enhancedRate - plainRate, noise: clamp(enhancedRate) * (1 - clamp(enhancedRate)) / row.matches + clamp(plainRate) * (1 - clamp(plainRate)) / plain.matches };
    });
  if (pairs.length < 20) return null;
  const enhancedGames = pairs.reduce((sum, pair) => sum + pair.row.matches, 0);
  const plainGames = none.reduce((sum, row) => sum + row.matches, 0);
  const meanUplift = pairs.reduce((sum, pair) => sum + pair.uplift * pair.row.matches, 0) / enhancedGames;
  const priorMatches = estimatePriorGames(pairs.map(pair => ({ effect: pair.uplift, noise: pair.noise })), 3_000);
  const items: Record<string, EnhancedStat> = {};
  for (const { row, uplift } of pairs) {
    items[className(row.item_id)] = { uplift: round4((uplift * row.matches + meanUplift * priorMatches) / (row.matches + priorMatches)),
      winRate: Math.round(row.wins / row.matches * 1_000) / 1_000, matches: row.matches };
  }
  return { share: round4(enhancedGames / (enhancedGames + plainGames)), meanUplift: round4(meanUplift), priorMatches, items };
}
