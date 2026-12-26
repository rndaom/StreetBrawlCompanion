import { afterEach, describe, expect, it } from 'vitest';
import { abilityAdvice } from '../src/mod/core';
import { setStreetBrawlData, streetBrawlData } from '../src/screen/street-brawl-data';

const stats = streetBrawlData();
afterEach(() => { setStreetBrawlData(stats); });
const imbued = { ownedItemNames: ['Mystic Expansion'], imbuedSlots: { 'Mystic Expansion': 2 } };
const start = [0, 0, 0, 0];
function split(wins: number) {
  const abilityOrders = [{ order: '112200330123', matches: 1000, wins: 500 }, { order: '221100330123', matches: 500, wins }];
  expect(setStreetBrawlData({ ...stats, heroes: { ...stats.heroes, hero_bebop: {
    ...stats.heroes.hero_bebop!, abilityOrders,
  } } })).toBe(true);
}

describe('adaptive upgrades', () => {
  it('uses a confirmed imbue to break equal-cost ties and replans the full AP spend', () => {
    split(250);
    const baseline = abilityAdvice('hero_bebop', start, 32)!;
    expect(baseline.next!.slot).toBe(1);
    expect(abilityAdvice('hero_bebop', start, 32, { ownedItemNames: imbued.ownedItemNames })).toEqual(baseline);
    expect(abilityAdvice('hero_bebop', start, 32, { imbuedSlots: imbued.imbuedSlots })).toEqual(baseline);
    const plan = abilityAdvice('hero_bebop', start, 32, imbued)!;
    expect(plan.next!.slot).toBe(2);
    expect(plan.next!.reason).toContain('Mystic Expansion');
    expect(plan.next!.spendNow).toHaveLength(12);
    expect(plan.next!.spendNow.reduce((s, entry) => s + entry.cost, 0)).toBe(32);
    const ranks = [...start];
    let left = plan.abilityPoints!;
    for (const [i, step] of plan.next!.spendNow.entries()) {
      expect(abilityAdvice('hero_bebop', ranks, left, imbued)!.next!.slot).toBe(step.slot);
      expect(++ranks[step.slot]!).toBe(step.tier);
      left -= step.cost;
      expect(plan.abilities[step.slot]!.steps[step.tier - 1]).toBe(i + 1);
    }
  });

  it('preserves a clear historical lead and never spends unavailable AP', () => {
    split(200);
    const plan = abilityAdvice('hero_bebop', start, 0, imbued)!;
    expect(plan.next).toMatchObject({ slot: 1, needMoreAp: 1, spendNow: [] });
    expect(abilityAdvice('hero_bebop', null, 1, imbued)!.ranksRead).toBe(false);
  });
});
