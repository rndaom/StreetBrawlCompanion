#!/usr/bin/env node
// Writes data/broker-items.json: the Broker's holiday items, kept apart from public-catalog.json because
// they only exist while the event runs and never enter the normal draft.
//   node scripts/sync-broker-items.mjs --fetch   -> also download the English item text and Street Brawl results
// Inputs: the pinned items.json and abilities.vdata, Valve's English text (their names are not in the API), and
// results counted from the match rows: the ready-made item statistics leave these items out.
// A build without holiday items leaves the last file as it was.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isHolidayItem, readable, tagsFor } from './sync-catalog.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUTPUT = path.join(ROOT, 'data/broker-items.json');
const TEXT = 'citadel_christmas_items_english.txt';
const TEXT_PATH = `game/citadel/resource/localization/citadel_christmas_items/${TEXT}`;
// citadel_street_brawl_data in generic_data.vdata: m_vecChristmasBrokerTierPerRound.
const ROUND_TIERS = [1, 2, 3, 4, 4];
const SQL_URL = 'https://api.deadlock-api.com/v1/sql';
const EVENT_START = '2026-12-22 21:30:00+00';
/** Games of evidence that count as much as the tier average; the same as the normal items' all-hero results. */
const PRIOR_MATCHES = 750;
const HERO_PRIOR_BOUNDS = [100, 20_000];

const ensure = (condition, message) => { if (!condition) throw new Error(message); };

/** Key/value tokens of a Valve localization file, lower-cased keys. */
export function localizationTokens(text) {
  const tokens = new Map();
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = /^\s*"([^"]+)"\s+"((?:\\.|[^"\\])*)"/.exec(line);
    if (match) tokens.set(match[1].toLowerCase(), match[2].replace(/\\n/g, ' ').replace(/\\(.)/g, '$1'));
  }
  return tokens;
}

/** Broker fields per item class in abilities.vdata. */
export function brokerFlags(vdata) {
  const flags = new Map();
  for (const block of vdata.split(/\r?\n(?=\t[a-z0-9_]+ = *\r?\n\t\{)/)) {
    const id = /^\t([a-z0-9_]+) =/.exec(block)?.[1];
    const tier = /^\t\tm_eChristmasBrokerTier = "EModTier_(\d)"/m.exec(block)?.[1];
    if (!id || !tier) continue;
    const on = name => new RegExp(`^\\t\\t${name} = true`, 'm').test(block);
    flags.set(id, {
      tier: Number(tier),
      streetBrawl: !on('m_bChristmasBrokerDisabledInStreetBrawl') && !on('m_bChristmasBrokerUnfinished'),
      onePerTeam: on('m_bChristmasBrokerOfferedToOnePlayerPerTeam'),
    });
  }
  return flags;
}

function statLine(item, tokens) {
  const lines = new Set();
  const sections = (item.tooltip_sections ?? []).flatMap(section => section.section_attributes ?? []);
  const important = new Set(sections.flatMap(section => section.important_properties ?? []));
  const listed = new Set(sections.flatMap(section => section.properties ?? []));
  const rank = name => important.has(name) ? 0 : listed.has(name) ? 1 : 2;
  const entries = Object.entries(item.properties ?? {}).filter(([name, property]) => rank(name) < 2 || property.tooltip_section);
  for (const [name, property] of entries.sort(([a], [b]) => rank(a) - rank(b))) {
    const raw = String(property.street_brawl_value ?? property.value ?? '').trim();
    const label = readable(tokens.get(`${name.toLowerCase()}_label`) ?? property.label);
    if (!label || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:m|s|%)?$/.test(raw) || !parseFloat(raw)) continue;
    const value = parseFloat(raw), unit = /[ms%]$/.exec(raw)?.[0] ?? tokens.get(`${name.toLowerCase()}_postfix`) ?? property.postfix ?? '';
    const slow = /^(?:MovementSpeedSlow|SlowPercent)$/.test(name);
    lines.add(`${slow ? 'Move Slow' : label} ${value}${readable(unit)}`);
  }
  return [...lines].join(' · ');
}

/** One row per hero and item: games in which that hero held it, and wins. */
export function resultsQuery(ids) {
  return `SELECT hero_id, item, count(*) AS matches, count(*) FILTER (WHERE won) AS wins, max(start_time)::VARCHAR AS latest FROM (
SELECT hero_id, won, start_time, unnest(list_distinct(list_filter("items.item_id", lambda x: x IN (${ids.join(',')})))) AS item
FROM match_player WHERE game_mode = 'StreetBrawl' AND match_outcome = 'TeamWin' AND start_time >= TIMESTAMPTZ '${EVENT_START}') GROUP BY ALL`;
}

/**
 * Win-rate points against the other Broker items of the same tier, which are the alternatives in one offer.
 * A hero's own results are pulled toward the all-hero result; how strongly depends on how much heroes really differ.
 */
export function brokerResults(rows, items, heroes) {
  const byNumber = new Map(items.map(item => [Number(item.numericId), item]));
  const heroIds = new Map(heroes.map(hero => [Number(hero.numericId), hero.id]));
  const used = rows.filter(row => byNumber.has(row.item) && heroIds.has(row.hero_id) && row.matches > 0 && row.wins >= 0 && row.wins <= row.matches);
  if (!used.length) return null;
  const add = (map, key, row) => { const total = map.get(key) ?? { matches: 0, wins: 0 }; total.matches += row.matches; total.wins += row.wins; map.set(key, total); };
  const tiers = new Map(), all = new Map(), heroTiers = new Map();
  for (const row of used) {
    const { id, tier } = byNumber.get(row.item);
    add(tiers, tier, row); add(all, id, row); add(heroTiers, `${row.hero_id}/${tier}`, row);
  }
  const rate = total => total.wins / total.matches, round = value => Math.round(value * 10_000) / 10_000;
  const edge = new Map([...all].map(([id, total]) => {
    const tier = items.find(item => item.id === id).tier;
    return [id, (rate(total) - rate(tiers.get(tier))) * total.matches / (total.matches + PRIOR_MATCHES)];
  }));
  const cells = used.map(row => {
    const { id, tier } = byNumber.get(row.item);
    return { id, hero: heroIds.get(row.hero_id), ...row, own: rate(row) - rate(heroTiers.get(`${row.hero_id}/${tier}`)) - edge.get(id) };
  });
  const weight = cells.reduce((sum, cell) => sum + cell.matches, 0);
  const spread = cells.reduce((sum, cell) => sum + cell.matches * (cell.own ** 2 - 0.25 / cell.matches), 0) / weight;
  const prior = Math.min(HERO_PRIOR_BOUNDS[1], Math.max(HERO_PRIOR_BOUNDS[0], spread > 0 ? 0.25 / spread : Infinity));
  const byHero = {};
  for (const cell of cells) (byHero[cell.hero] ??= {})[cell.id] = { winRate: round(rate(cell)), matches: cell.matches, delta: round(edge.get(cell.id) + cell.own * cell.matches / (cell.matches + prior)) };
  return {
    since: `${EVENT_START.slice(0, 10)}T${EVENT_START.slice(11, 19)}Z`, until: used.map(row => row.latest).sort().at(-1).replace(' ', 'T').replace(/\+00$/, 'Z'),
    heroPriorMatches: Math.round(prior),
    all: Object.fromEntries([...all].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([id, total]) => [id, { winRate: round(rate(total)), matches: total.matches, delta: round(edge.get(id)) }])),
    heroes: Object.fromEntries(Object.entries(byHero).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([hero, own]) => [hero, Object.fromEntries(Object.entries(own).sort(([a], [b]) => a.localeCompare(b, 'en')))])),
  };
}

export function buildBrokerItems({ items, vdata, text, clientVersion, revision, sources }) {
  const tokens = localizationTokens(text), flags = brokerFlags(vdata);
  const list = items.filter(item => item.type === 'upgrade' && item.shopable === true && isHolidayItem(item)).map(item => {
    const own = tokens.get(item.class_name.toLowerCase());
    ensure(own, `No English name for ${item.class_name}`);
    const description = readable(tokens.get(`${item.class_name.toLowerCase()}_desc`));
    const flag = flags.get(item.class_name);
    ensure(!flag || flag.tier === item.item_tier, `Broker tier differs from the item tier: ${item.class_name}`);
    return {
      id: item.class_name, numericId: String(item.id), name: readable(own), category: item.item_slot_type, tier: item.item_tier,
      tags: tagsFor(item, description), description, stats: statLine(item, tokens), active: item.is_active_item === true,
      // Items another Broker item turns into have no Broker tier of their own and are never offered.
      offered: flag?.streetBrawl === true, ...(flag?.onePerTeam ? { onePerTeam: true } : {}), imageUrl: item.shop_image,
    };
  }).sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name, 'en'));
  return { schemaVersion: 1, clientVersion, revision, roundTiers: ROUND_TIERS, sources, items: list };
}

async function main() {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'data/catalog-manifest.json'), 'utf8'));
  const commit = manifest.researchPins.steamTrackingCommit;
  const aux = path.join(ROOT, `data/context-sources/steamtracking-${commit}`);
  const url = `https://raw.githubusercontent.com/SteamTracking/GameTracking-Deadlock/${commit}/${TEXT_PATH}`;
  const itemsFile = path.join(ROOT, 'data', manifest.sourceArchive, 'items.json');
  const items = JSON.parse(await fs.readFile(itemsFile, 'utf8'));
  if (!items.some(isHolidayItem)) { console.log('No holiday items in this build; data/broker-items.json left as it was.'); return; }
  if (process.argv.includes('--fetch')) {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (response.status === 404) { console.log('No holiday item text in this build; data/broker-items.json left as it was.'); return; }
    ensure(response.ok, `${response.status} from ${url}`);
    await fs.writeFile(path.join(aux, TEXT), Buffer.from(await response.arrayBuffer()));
  }
  const [text, vdata] = await Promise.all([TEXT, 'abilities.vdata'].map(file => fs.readFile(path.join(aux, file))));
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
  const result = buildBrokerItems({
    items, vdata: vdata.toString('utf8'), text: text.toString('utf8'), clientVersion: String(manifest.clientVersion), revision: String(manifest.sourceRevision),
    sources: [{ file: `data/context-sources/steamtracking-${commit}/${TEXT}`, sha256: sha256(text), url }],
  });
  const previous = await fs.readFile(OUTPUT, 'utf8').then(JSON.parse, () => null);
  result.results = previous?.results ?? null;
  if (process.argv.includes('--fetch')) {
    try {
      const { heroes } = JSON.parse(await fs.readFile(path.join(ROOT, 'data/public-catalog.json'), 'utf8'));
      const response = await fetch(`${SQL_URL}?query=${encodeURIComponent(resultsQuery(result.items.map(item => item.numericId)))}`, { signal: AbortSignal.timeout(60_000) });
      ensure(response.ok, `${response.status} from ${SQL_URL}`);
      result.results = brokerResults(await response.json(), result.items, heroes) ?? result.results;
    } catch (error) { console.warn(`Broker results not refreshed (${error.message}); kept the ${result.results ? 'previous ones' : 'items without results'}.`); }
  }
  await fs.writeFile(OUTPUT, `${JSON.stringify(result, null, 1)}\n`);
  console.log(`Broker items: ${result.items.length} for client ${result.clientVersion}, ${result.items.filter(item => item.offered).length} offered in Street Brawl; results ${result.results ? `to ${result.results.until}` : 'missing'}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`Broker items: ${error.message}`); process.exitCode = 1; });
}
