// Refreshes the bundled data/street-brawl-data.json from the public deadlock-api (no key needed).
// Run after a Deadlock patch: `node scripts/sync-street-brawl-data.mjs`.
import fs from 'node:fs/promises';
import { build } from 'esbuild';

const fetchBundle = await build({ entryPoints: ['src/screen/street-brawl-fetch.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { fetchStreetBrawlData } = await import(`data:text/javascript;base64,${Buffer.from(fetchBundle.outputFiles[0].text).toString('base64')}`);
const dataBundle = await build({ entryPoints: ['src/screen/street-brawl-data.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { isStreetBrawlData } = await import(`data:text/javascript;base64,${Buffer.from(dataBundle.outputFiles[0].text).toString('base64')}`);
const contextCatalog = JSON.parse(await fs.readFile(new URL('../data/context-catalog.json', import.meta.url), 'utf8'));
const slots = new Map(contextCatalog.abilities.map(ability => [String(ability.numericId), ability.slot]));
const target = new URL('../data/street-brawl-data.json', import.meta.url);
const output = await fetchStreetBrawlData(slots).catch(error => {
  console.error(`street-brawl-data.json is unchanged, the download failed: ${error.message}\nRerun later: node scripts/sync-street-brawl-data.mjs`);
  process.exit(1);
});
if (!isStreetBrawlData(output) || Object.keys(output.heroes).length < 20 || Object.keys(output.items).length < 100) {
  throw new Error('Refusing to overwrite street-brawl-data.json with incomplete or invalid API payload.');
}
// No quiet fallback to an older copy: every number in the file is from this download, so fetchedAt dates all of them.
const missing = ['enhanced', 'itemPairs'].filter(key => output[key] === undefined);
if (missing.length) throw new Error(`The API returned no usable ${missing.join(' or ')} results; street-brawl-data.json is unchanged. Rerun later.`);
await fs.writeFile(new URL('../data/street-brawl-data.json.tmp', import.meta.url), `${JSON.stringify(output)}\n`);
await fs.rename(new URL('../data/street-brawl-data.json.tmp', import.meta.url), target);
const wide = Object.values(output.heroes).filter(hero => hero.wideWindow).map(hero => hero.name);
console.log(`Saved ${Object.keys(output.items).length} items and ${Object.keys(output.heroes).length} heroes`,
  `(${Object.keys(output.globalItemStats).length} item win rates, fetched ${output.fetchedAt}).`);
console.log(`${output.source}\nGames since ${output.window.since.slice(0, 10)} (wide fallback since ${output.window.wideSince.slice(0, 10)}${wide.length ? ` for ${wide.join(', ')}` : ', unused'}).`,
  `Per-hero prior ${output.heroPriorMatches} games, Good-list prior ${(output.goodPrior * 100).toFixed(2)} points,`,
  `Enhanced: ${(output.enhanced.share * 100).toFixed(1)}% of drafted copies, mean uplift ${(output.enhanced.meanUplift * 100).toFixed(2)} points.`);
console.log(`Item pairs: ${output.itemPairs.rows.length / 4} of ${output.itemPairs.minMatches}+ games, prior ${output.itemPairs.priorMatches} games.`);
const listed = Object.values(output.heroes).map(hero => hero.good.length);
const unlisted = Object.values(output.heroes).filter(hero => !hero.good.length).map(hero => hero.name);
console.log(`Good lists: ${(listed.reduce((sum, count) => sum + count, 0) / listed.length).toFixed(1)} items per hero.`);
if (unlisted.length) console.warn(`WARNING: no Good list for ${unlisted.length === listed.length ? 'any hero (the normal-mode pick-rate request failed); rerun later' : unlisted.join(', ')}.`);
