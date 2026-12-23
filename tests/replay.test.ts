import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { APP_CATALOG } from '../src/app/catalog';
import { streetBrawlData } from '../src/screen/street-brawl-data';

const offered = (names: string[]) => names.map(name => ({ name }));
const input = { heroId: 'hero_haze', round: 3, choice: 1, rerolls: 1,
  cards: offered(['Healbane', 'Bullet Resist Shredder', 'Opening Rounds']) };
const time = Date.parse(streetBrawlData().fetchedAt) + 1000;
function replay(rows: object[]) {
  return spawnSync(process.execPath, ['scripts/replay-drafts.mjs', '--input', '-'], {
    encoding: 'utf8', input: rows.map(row => '[PanoramaScript] [SBC] replay ' + JSON.stringify(row)).join('\n'),
  });
}

it('pairs a redraw once, skips context changes and separates console timing from Node scoring', () => {
  const draw = { ...input, rerolls: 0, cards: offered(['Active Reload', 'Enduring Speed', 'Spirit Shielding']) };
  const run = replay([
    { client: APP_CATALOG.clientVersion, input, observedAt: time, elapsedMs: 2, expectedCards: input.cards.map(c => c.name) },
    { input: { ...input, rerolls: 0 }, observedAt: time + 100, elapsedMs: 4 },
    { input: draw, observedAt: time + 200 },
    { input: draw, observedAt: time + 300 },
    { input, reset: true, observedAt: time + 400 },
    { input: { ...draw, enemyItemNames: ['Leech'] }, observedAt: time + 500 },
  ]);
  expect(run.status, run.stderr).toBe(0);
  expect(JSON.parse(run.stdout)).toMatchObject({ drafts: 6, rerollSamples: 1, tested: 1, misses: 0,
    scoring: { samples: 6 }, hud: { samples: 2, maxMs: 4 }, rerollBrier: expect.any(Number) });
});

it('fails a regression fixture when the recommendation differs', () => {
  const run = replay([{ input, expectedPick: 'Unlisted' }]);
  expect(run.status).toBe(1);
  expect(JSON.parse(run.stdout)).toMatchObject({ tested: 1, misses: 1 });
});
