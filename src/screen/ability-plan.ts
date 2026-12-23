import { streetBrawlData } from './street-brawl-data';
import { CONTEXT_CATALOG } from '../shared/context-catalog';
import { ABILITY_TIER_COSTS } from './ability-ranks';

type OrderRow = { order: string; wins: number; matches: number };
/**
 * Games of evidence that count as much as the average when smoothing a next-step win rate.
 * Split-half test (2026-11-21; ability orders of games 2026-10-30..11-10 against 11-10..11-21, every
 * hero): with 60, a less common step chosen on one half beat the popular one in the other half only
 * half the time when the samples were under 300 games (0.4 points on average, against the 3.4-4.1
 * points it claimed). With 500, 29-32% fewer such overrides are made and the held-out gain over always
 * taking the popular step is as large or larger in both directions (+0.6% and +1.6% in summed games).
 */
const PRIOR_GAMES = 500;
/** A next step must be this common among matching games to be suggested over the popular one. */
const MIN_SHARE = 0.1;
/** A less common next step is suggested only when its smoothed win rate is at least this much higher. */
const TIE_MARGIN = 0.01;
/** A less common next step also needs this many games of its own before its win rate counts. */
const MIN_STEP_GAMES = 30;
/** Matching games needed before the next step is read from the data at all (else the usual order). */
const MIN_TOTAL_GAMES = 30;

export interface AbilityPlan {
  slot: number; ability: string; tier: number; cost: number;
  /** Win rate of games that took this upgrade next from the same levels, and how many games. */
  winRate: number | null; games: number;
  /** The next upgrades after this one (best-winning well-sampled step, else the most common), by ability name. */
  then: string[];
  /** Every remaining upgrade in order, as ability slots, starting with this one. */
  path: number[];
  reason: string;
}

const abilityNameCache = new Map<string, string[]>();
function abilityNames(heroId: string): string[] {
  let cached = abilityNameCache.get(heroId);
  if (!cached) {
    cached = (CONTEXT_CATALOG.abilities as unknown as { heroId: string; slot: number; name: string }[])
      .filter(ability => ability.heroId === heroId).sort((a, b) => a.slot - b.slot).map(ability => ability.name);
    abilityNameCache.set(heroId, cached);
  }
  return cached;
}
/** Next-step statistics for games whose first upgrades reached exactly these levels. */
function nextSteps(rows: OrderRow[], ranks: readonly number[]) {
  const r0 = ranks[0]!, r1 = ranks[1]!, r2 = ranks[2]!, r3 = ranks[3]!;
  const done = r0 + r1 + r2 + r3;
  const steps = new Map<number, { wins: number; matches: number }>();
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const order = row.order;
    if (order.length <= done) continue;
    let c0 = 0, c1 = 0, c2 = 0, c3 = 0;
    for (let i = 0; i < done; i++) {
      const slot = order.charCodeAt(i) - 48;
      if (slot === 0) c0++; else if (slot === 1) c1++; else if (slot === 2) c2++; else if (slot === 3) c3++;
    }
    if (c0 !== r0 || c1 !== r1 || c2 !== r2 || c3 !== r3) continue;
    const nextSlot = order.charCodeAt(done) - 48;
    const step = steps.get(nextSlot);
    if (step) { step.wins += row.wins; step.matches += row.matches; }
    else steps.set(nextSlot, { wins: row.wins, matches: row.matches });
  }
  return steps;
}

type Step = { wins: number; matches: number };
/**
 * The next step from one set of levels: the most common open step, unless a step taken by at
 * least MIN_SHARE of the matching games and MIN_STEP_GAMES games wins clearly more (smoothed
 * toward the average of all next steps). Null when too few games reach these levels.
 */
function chooseStep(steps: Map<number, Step>, open: (slot: number) => boolean) {
  const total = [...steps.values()].reduce((sum, step) => sum + step.matches, 0);
  if (total < MIN_TOTAL_GAMES) return null;
  const base = [...steps.values()].reduce((sum, step) => sum + step.wins, 0) / total;
  const candidates = [...steps.entries()].filter(([candidate, step]) => open(candidate) && step.matches / total >= MIN_SHARE)
    .map(([candidate, step]) => ({ candidate, step, smoothed: (step.wins + PRIOR_GAMES * base) / (step.matches + PRIOR_GAMES) }));
  if (!candidates.length) return null;
  const popular = [...candidates].sort((a, b) => b.step.matches - a.step.matches || a.candidate - b.candidate)[0]!;
  const best = candidates.filter(entry => entry.step.matches >= MIN_STEP_GAMES).sort((a, b) => b.smoothed - a.smoothed || a.candidate - b.candidate)[0];
  // A less common step must win clearly; a fraction of a point is noise and read as "71% beats 71%".
  const chosen = best && best.smoothed - popular.smoothed >= TIE_MARGIN ? best : popular;
  // Only well-sampled alternatives within one smoothed point may break a build tie.
  const peers = candidates.reduce((mask, c) => c.step.matches >= MIN_STEP_GAMES && c.smoothed >= chosen.smoothed - TIE_MARGIN
    ? mask | (1 << c.candidate) : mask, 0);
  return { chosen, popular, peers };
}

const planCache = new WeakMap<object, Map<string, AbilityPlan | null>>();
const PLAN_CACHE_SIZE = 128;

export interface PrecomputedAbilityState {
  /** Map from 4-digit rank string "r0r1r2r3" -> chosen step summary (exact match to chooseStep). */
  states: Record<string, { peers?: number; slot: number; wins: number; matches: number; popSlot?: number; popWins?: number; popMatches?: number }>;
  /** 12-element flat array [slot * 3 + (tier - 1)] of weighted mean upgrade index (99 when unseen). */
  usualPos: number[];
  /** Whether the hero had any underlying abilityOrders rows. */
  hasData: boolean;
}

/** Exact pre-aggregation of a hero's raw abilityOrders into <= 255 rank states + 12 usual-order positions. */
export function precomputeAbilityTable(rows: readonly OrderRow[]): PrecomputedAbilityState {
  // Aggregate (r0, r1, r2, r3) -> slot -> { wins, matches } in a single pass over all rows.
  const buckets = new Map<string, Map<number, Step>>();
  const pos = new Array<number>(12).fill(0);
  const wt = new Array<number>(12).fill(0);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const order = row.order;
    const wins = row.wins, matches = row.matches;
    const seen = [0, 0, 0, 0];
    for (let i = 0; i < order.length; i++) {
      const slot = order.charCodeAt(i) - 48;
      if (slot < 0 || slot > 3) break;
      const stateKey = `${seen[0]}${seen[1]}${seen[2]}${seen[3]}`;
      let map = buckets.get(stateKey);
      if (!map) { map = new Map(); buckets.set(stateKey, map); }
      const entry = map.get(slot);
      if (entry) { entry.wins += wins; entry.matches += matches; }
      else map.set(slot, { wins, matches });
      seen[slot]!++;
      if (seen[slot]! <= 3) {
        const idx = slot * 3 + (seen[slot]! - 1);
        pos[idx]! += i * matches;
        wt[idx]! += matches;
      }
    }
  }
  const states: PrecomputedAbilityState['states'] = {};
  for (const [stateKey, map] of buckets) {
    const ranks = [stateKey.charCodeAt(0) - 48, stateKey.charCodeAt(1) - 48, stateKey.charCodeAt(2) - 48, stateKey.charCodeAt(3) - 48];
    const picked = chooseStep(map, candidate => ranks[candidate]! < 3);
    if (!picked) continue;
    const { chosen, popular, peers } = picked;
    states[stateKey] = chosen === popular
      ? { peers, slot: chosen.candidate, wins: chosen.step.wins, matches: chosen.step.matches }
      : { peers, slot: chosen.candidate, wins: chosen.step.wins, matches: chosen.step.matches,
          popSlot: popular.candidate, popWins: popular.step.wins, popMatches: popular.step.matches };
  }
  const usualPos = pos.map((sum, idx) => wt[idx]! > 0 ? Math.round((sum / wt[idx]!) * 1000) / 1000 : 99);
  return { states, usualPos, hasData: rows.length > 0 };
}

/** Same eligibility as the packed game table when replaying the full data in Node. */
export function buildPeers(heroId: string, ranks: number[]): number {
  const hero = streetBrawlData().heroes[heroId] as { abilityTable?: PrecomputedAbilityState; abilityOrders?: OrderRow[] } | undefined;
  if (hero?.abilityTable) return hero.abilityTable.states[ranks.join('')]?.peers ?? 0;
  return chooseStep(nextSteps(hero?.abilityOrders ?? [], ranks), slot => ranks[slot]! < 3)?.peers ?? 0;
}

function usualFromPos(usualPos: readonly number[], ranks: readonly number[]): number {
  return [0, 1, 2, 3]
    .filter(slot => ranks[slot]! < 3)
    .sort((a, b) => (usualPos[a * 3 + ranks[a]!] ?? 99) - (usualPos[b * 3 + ranks[b]!] ?? 99) || a - b)[0]!;
}

/** The suggested next ability upgrade for this hero at these levels (0-3 per ability). */
export function abilityPlan(heroId: string | null, input: readonly (number | null)[] | null): AbilityPlan | null {
  if (!heroId || !input || input.length !== 4 || input.some(rank => rank === null || !Number.isInteger(rank) || rank < 0 || rank > 3)) return null;
  const ranks = input as readonly number[];
  const data = streetBrawlData();
  const heroData = data.heroes[heroId] as (typeof data.heroes[string] & { abilityTable?: PrecomputedAbilityState }) | undefined;
  const table = heroData?.abilityTable;
  const rows = heroData?.abilityOrders ?? [];
  const cacheKey = `${heroId}:${ranks[0]},${ranks[1]},${ranks[2]},${ranks[3]}:${table ? 'T' : rows.length}`;
  let bucket = planCache.get(data);
  if (bucket?.has(cacheKey)) return bucket.get(cacheKey)!;
  const names = abilityNames(heroId);
  if (names.length !== 4 || ranks.every(rank => rank >= 3)) return null;
  let slot: number; let winRate: number | null = null; let games = 0; let reason: string;
  const path: number[] = [];
  if (table) {
    const startKey = `${ranks[0]}${ranks[1]}${ranks[2]}${ranks[3]}`;
    const first = table.states[startKey];
    if (first) {
      slot = first.slot; games = first.matches; winRate = first.wins / first.matches;
      reason = first.popSlot === undefined
        ? `the most common next upgrade from your levels, and it wins ${Math.round(winRate * 100)}%`
        : `wins ${Math.round(winRate * 100)}% when taken next, more than the popular ${names[first.popSlot]} (${Math.round((first.popWins! / first.popMatches!) * 100)}%)`;
    } else {
      slot = usualFromPos(table.usualPos, ranks);
      reason = table.hasData ? 'players usually raise this one next' : 'next in ability order; there are no Street Brawl upgrade statistics for this hero yet';
    }
    path.push(slot);
    const simulated = [...ranks]; simulated[slot]!++;
    while (simulated.some(rank => rank < 3)) {
      const k = `${simulated[0]}${simulated[1]}${simulated[2]}${simulated[3]}`;
      const next = table.states[k]?.slot ?? usualFromPos(table.usualPos, simulated);
      path.push(next); simulated[next]!++;
    }
  } else {
    const open = [0, 1, 2, 3].filter(s => ranks[s]! < 3);
    const first = chooseStep(nextSteps(rows, ranks), candidate => open.includes(candidate));
    if (first) {
      const { chosen: best, popular } = first;
      slot = best.candidate; games = best.step.matches; winRate = best.step.wins / best.step.matches;
      reason = popular === best ? `the most common next upgrade from your levels, and it wins ${Math.round(winRate * 100)}%`
        : `wins ${Math.round(winRate * 100)}% when taken next, more than the popular ${names[popular.candidate]} (${Math.round(popular.step.wins / popular.step.matches * 100)}%)`;
    } else {
      // Unusual levels: follow the order in which players generally raise each ability.
      slot = usualNext(rows, ranks);
      reason = rows.length ? 'players usually raise this one next' : 'next in ability order; there are no Street Brawl upgrade statistics for this hero yet';
    }
    // The rest of the match, step by step with the same rule (a clearly better-winning, well-sampled
    // step over the most common one), then the usual order once the data runs out.
    path.push(slot); const simulated = [...ranks]; simulated[slot]!++;
    while (simulated.some(rank => rank < 3)) {
      const next = chooseStep(nextSteps(rows, simulated), candidate => simulated[candidate]! < 3)?.chosen.candidate ?? usualNext(rows, simulated);
      path.push(next); simulated[next]!++;
    }
  }
  const then = path.slice(1, 4).map(next => names[next]!);
  const tier = ranks[slot]! + 1;
  const result: AbilityPlan = { slot, ability: names[slot]!, tier, cost: ABILITY_TIER_COSTS[tier - 1]!, winRate, games, then, path, reason };
  if (!bucket) { bucket = new Map(); planCache.set(data, bucket); }
  if (bucket.size >= PLAN_CACHE_SIZE) bucket.delete(bucket.keys().next().value!);
  bucket.set(cacheKey, result);
  return result;
}

/** The open ability whose next tier players usually take earliest (slot order covers missing data). */
function usualNext(rows: OrderRow[], ranks: readonly number[]): number {
  const position = [0, 0, 0, 0]; const weight = [0, 0, 0, 0];
  const want0 = ranks[0]! + 1, want1 = ranks[1]! + 1, want2 = ranks[2]! + 1, want3 = ranks[3]! + 1;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const order = row.order;
    const matches = row.matches;
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let i = 0; i < order.length; i++) {
      const candidate = order.charCodeAt(i) - 48;
      if (candidate === 0) { if (++s0 === want0) { position[0]! += i * matches; weight[0]! += matches; } }
      else if (candidate === 1) { if (++s1 === want1) { position[1]! += i * matches; weight[1]! += matches; } }
      else if (candidate === 2) { if (++s2 === want2) { position[2]! += i * matches; weight[2]! += matches; } }
      else if (candidate === 3) { if (++s3 === want3) { position[3]! += i * matches; weight[3]! += matches; } }
    }
  }
  const average = (slot: number) => weight[slot] ? position[slot]! / weight[slot]! : 99;
  return [0, 1, 2, 3].filter(slot => ranks[slot]! < 3).sort((a, b) => average(a) - average(b) || a - b)[0]!;
}
