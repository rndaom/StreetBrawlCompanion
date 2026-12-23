import { strict as assert } from 'node:assert';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { compileFunction } from 'node:vm';
import { trimDataPlugin } from './build-mod.mjs';

const { values } = parseArgs({ options: { input: { type: 'string' }, baseline: { type: 'string' }, count: { type: 'string' }, heroes: { type: 'boolean' } } });
const read = name => JSON.parse(readFileSync('data/' + name + '.json', 'utf8'));
const catalog = read('public-catalog'), patch = read('catalog-manifest'), context = read('context-catalog');
const data = read('street-brawl-data');
for (const book of [catalog, context]) {
  assert.equal(String(book.clientVersion), String(patch.clientVersion), 'Mixed client versions');
  assert.equal(String(book.revision), String(patch.sourceRevision), 'Mixed catalog revisions');
}

// Use the same trimmed stats, ability tables and JS target as the VPK. No game or existing build needed.
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/mod/core';
    export { CHOICE_TIERS } from './src/shared/draft-tiers';
    export { draftPool, itemDelta } from './src/screen/street-brawl-fit';
  ` }, bundle: true, write: false, format: 'iife', globalName: 'SbcCore', target: 'es2020', platform: 'neutral', plugins: [trimDataPlugin],
});
const core = compileFunction(bundle.outputFiles[0].text + '\nreturn SbcCore')();
for (const hero of catalog.heroes) {
  assert.equal(String(data.heroes[hero.id]?.id), hero.numericId, hero.name + ' missing or changed in stats');
  assert.equal(core.abilityAdvice(hero.id, [0, 0, 0, 0])?.abilities.length, 4, hero.name + ' missing abilities');
}
for (const item of catalog.items) {
  const stat = data.items[item.id];
  assert.equal(String(stat?.id), item.numericId, item.name + ' changed id');
  assert.equal(stat.tier, item.tier, item.name + ' changed tier');
  assert.equal(core.resolveItem(item.imageUrl)?.id, item.id, item.name + ' icon mismatch');
  assert.equal(core.resolveItem(item.name)?.id, item.id, item.name + ' name mismatch');
}

// Cumulative snapshots only expose rates rounded to .001. Compare within a hero and
// tier, counting a pair only when the later games' ordering survives all rounding.
function holdout(earlier) {
  assert(earlier.window?.since && earlier.window.since === data.window.since, 'Different patch windows');
  assert(Date.parse(earlier.fetchedAt) < Date.parse(data.fetchedAt), 'Baseline must predate the bundled snapshot');
  let pairs = 0, agreed = 0, ambiguous = 0;
  for (const [id, hero] of Object.entries(data.heroes)) {
    const old = earlier.heroes[id];
    if (!old || old.id !== hero.id || old.wideWindow || hero.wideWindow) continue;
    const rows = [];
    for (const [item, stat] of Object.entries(hero.itemStats)) {
      const before = old.itemStats[item], tier = data.items[item]?.tier;
      if (!before || !tier || earlier.items[item]?.tier !== tier || earlier.items[item].id !== data.items[item].id) continue;
      const n = stat.matches - before.matches;
      if (n < 500) continue;
      const rate = (stat.winRate * stat.matches - before.winRate * before.matches) / n;
      const error = 0.0005 * (stat.matches + before.matches) / n;
      if (rate + error < 0 || rate - error > 1) continue;
      const prediction = core.itemDelta(item, id, earlier);
      for (const other of rows) {
        if (other.tier !== tier || prediction === other.prediction) continue;
        if (Math.abs(rate - other.rate) <= error + other.error) { ambiguous++; continue; }
        pairs++;
        if ((prediction > other.prediction) === (rate > other.rate)) agreed++;
      }
      rows.push({ tier, prediction, rate, error });
    }
  }
  assert(pairs > 0, 'No comparable later item results');
  return { baseline: earlier.fetchedAt, through: data.fetchedAt, pairs, agreed, ambiguous };
}

let seed = 6913;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
function draw(pool) {
  let r = random() * pool.reduce((sum, c) => sum + c.weight, 0);
  const index = pool.findIndex(c => (r -= c.weight) < 0);
  return pool.splice(index, 1)[0].id;
}
function* simulations(count) {
  assert(Number.isSafeInteger(count) && count > 0, 'Expected a positive --count');
  const heroes = catalog.heroes;
  const items = catalog.items;
  const stages = Object.entries(core.CHOICE_TIERS).flatMap(([round, tiers]) =>
    tiers.map((tier, i) => ({ round: Number(round), choice: i + 1, tier })));
  for (let i = 0; i < count; i++) {
    const heroId = heroes[i % heroes.length].id;
    const opponents = heroes.filter(h => h.id !== heroId);
    const enemyHeroIds = Array.from({ length: 4 }, () => opponents.splice(Math.floor(random() * opponents.length), 1)[0].id);
    const { round, choice, tier } = stages[i % stages.length];
    const owned = new Set();
    for (let j = 0; j < i % stages.length; j++) {
      const pool = core.draftPool(heroId, stages[j].tier, [], { exclude: owned });
      owned.add(draw(pool));
    }
    const pool = core.draftPool(heroId, tier, enemyHeroIds, { exclude: owned });
    const cards = [0, 1, 2].map(() => ({ name: data.items[draw(pool)].name, enhanced: random() < 0.04 }));
    if (tier > 1 && i % 7 === 0) cards[1].bonus = true;
    const enemyItemIds = Array.from({ length: 2 * (round - 1) }, () => items[Math.floor(random() * items.length)].id);
    yield { input: { heroId, enemyHeroIds, enemyItemIds, ownedItemIds: [...owned], cards, round, choice,
      rerolls: Math.floor(random() * 3), maxActiveItems: Math.floor(random() * 5), draftAbilityChart: false, holdPick: true } };
  }
}
function* captures(file) {
  for (const line of readFileSync(file === '-' ? 0 : file, 'utf8').split(/\r?\n/)) {
    const json = line.split('[SBC] replay ')[1] ?? (/^\s*\{.*"input"\s*:/.test(line) ? line : null);
    if (json) yield JSON.parse(json);
  }
}

// Pair adjacent offers only when the budget dropped by one in the same draft and
// the game context stayed fixed. This measures improvements in displayed scores.
function scoreReroll(before, after) {
  if (!before || !after || before.labeled || before.context !== after.context || before.roll !== after.roll + 1
    || before.chance == null || before.score == null || after.score == null || !(before.time > Date.parse(data.fetchedAt))
    || !(after.time >= before.time && after.time - before.time <= 60000)) return;
  squaredError += (before.chance - Number(after.score > before.score)) ** 2;
  rerollSamples++;
}

const cases = values.input ? captures(values.input) : simulations(Number(values.count ?? 2200));
const totals = { drafts: 0, rerolls: 0, incomplete: 0, unknown: 0, pickChanges: 0, rerollChanges: 0 };
const perHero = new Map(), latency = [], hud = [];
let tested = 0, misses = 0, rerollSamples = 0, squaredError = 0, prior = null, previousOffer = null;
for (const row of cases) {
  const { input } = row;
  assert(input && Array.isArray(input.cards), 'Expected {input: ModInput}');
  if (row.client != null) assert.equal(String(row.client), String(catalog.clientVersion), 'Capture client mismatch');
  if (!values.input || row.reset) {
    scoreReroll(previousOffer, prior);
    core.resetMatch();
    prior = previousOffer = null;
  }
  const start = performance.now();
  const result = core.advise(input);
  latency.push(performance.now() - start);
  if (Number.isFinite(row.elapsedMs)) hud.push(row.elapsedMs);
  const { pick, cards, decision, reroll, rerollChance, hero } = result;
  const name = cards[pick]?.name ?? null;
  const key = JSON.stringify([hero, input.round, input.choice, cards.map(c => c.name)]);
  if (key === prior?.key) {
    if (pick !== prior.pick) totals.pickChanges++;
    if (reroll !== prior.reroll) totals.rerollChanges++;
  }
  const time = typeof row.observedAt === 'number' ? row.observedAt : Date.parse(row.observedAt);
  if (values.input && prior && key !== prior.key) {
    scoreReroll(previousOffer, prior);
    previousOffer = prior;
  }
  const context = JSON.stringify([hero, input.round, input.choice, input.maxActiveItems, result.owned, result.enemies,
    result.enemyItems, result.allyItems, input.enemyBuildSummary, input.allyBuildSummary]);
  const roll = prior?.key === key ? prior.roll ?? input.rerolls : input.rerolls;
  if (!(prior?.key === key && roll > input.rerolls)) {
    prior = { key, pick, reroll, context, time, roll, labeled: typeof row.rerollImproved === 'boolean',
      chance: rerollChance, score: decision !== 'incomplete' && input.round && input.choice && Number.isInteger(roll) && result.bonusImpact === 'none'
        ? cards[pick]?.edge : null };
  }
  const stats = perHero.get(hero) ?? { drafts: 0, rerolls: 0, incomplete: 0, unknown: 0 };
  perHero.set(hero, stats);
  for (const group of [stats, totals]) {
    group.drafts++;
    group.rerolls += Number(reroll);
    group.incomplete += Number(decision === 'incomplete');
    group.unknown += cards.filter(c => !c.known).length;
  }
  assert(pick === null || cards[pick]?.known, 'Picked an unknown card');
  assert(cards.every(c => c.edge === null || Number.isFinite(c.edge)), 'Nonfinite card score');
  if (cards.some(c => !c.known) || cards.length !== 3) assert.equal(decision, 'incomplete');
  if (decision === 'incomplete' || input.rerolls === 0) assert(!reroll, 'Unsafe reroll');
  assert(rerollChance === null || (rerollChance >= 0 && rerollChance <= 1));
  if (!values.input) {
    assert(hero && name && cards.every(c => c.known), 'Unresolved synthetic draft');
    const repeat = core.advise(input);
    assert.equal(repeat.pick, pick, 'Identical read flipped the pick');
    assert.equal(repeat.reroll, reroll, 'Identical read flipped reroll');
  }
  if ('expectedPick' in row || 'expectedReroll' in row || row.expectedCards) {
    tested++;
    if (('expectedPick' in row && name !== row.expectedPick) || ('expectedReroll' in row && reroll !== row.expectedReroll)
      || (row.expectedCards && JSON.stringify(cards.map(c => c.name)) !== JSON.stringify(row.expectedCards))) {
      if (++misses <= 5) console.error('Unexpected advice', totals.drafts, hero, name, reroll);
    }
  }
  if (typeof row.rerollImproved === 'boolean' && rerollChance !== null) {
    assert(time > Date.parse(data.fetchedAt), 'Calibration needs observations after the stats snapshot');
    squaredError += (rerollChance - Number(row.rerollImproved)) ** 2;
    rerollSamples++;
  }
}
scoreReroll(previousOffer, prior);
assert(totals.drafts, 'No drafts found');
const timing = times => {
  times.sort((a, b) => a - b);
  return times.length ? { samples: times.length, p95ms: +times[Math.ceil(times.length * .95) - 1].toFixed(2), maxMs: +times.at(-1).toFixed(2) } : null;
};
console.log(JSON.stringify({ client: catalog.clientVersion, source: values.input ? 'capture' : 'simulation',
  itemHoldout: values.baseline ? holdout(JSON.parse(readFileSync(values.baseline, 'utf8'))) : undefined,
  heroes: perHero.size, ...totals, scoring: timing(latency), hud: timing(hud), tested, misses,
  rerollSamples, rerollBrier: rerollSamples ? squaredError / rerollSamples : null,
  perHero: values.heroes ? Object.fromEntries(perHero) : undefined }, null, 2));
if (misses) process.exitCode = 1;
