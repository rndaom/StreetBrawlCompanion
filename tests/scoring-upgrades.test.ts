import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_CATALOG } from '../src/app/catalog';
import { evaluateScreenOffers, resetDraftMemory, type ScreenOfferContext } from '../src/screen/screen-advice';
import { bestOfThree, improvementChance, WIN_RATE_WEIGHT } from '../src/screen/street-brawl-fit';
import { setStreetBrawlData, streetBrawlData } from '../src/screen/street-brawl-data';
import type { ScreenOffer } from '../src/shared/screen-reading';

const id = (name: string) => APP_CATALOG.items.find(item => item.name === name)!.id;
const cards: ScreenOffer[] = ['Healbane', 'Bullet Resist Shredder', 'Opening Rounds'].map((name, position) => ({
  position, name, itemId: id(name), bonusIds: [], variant: 'base', confidence: 1, warning: null,
}));
const base = { heroId: 'hero_haze', round: 3, choice: 1, rerolls: 1 };
const healing = ['Leech', 'Healing Nova', 'Healing Booster'].map(id);
const evaluate = (context: Partial<ScreenOfferContext> = {}, offers = cards) =>
  evaluateScreenOffers(offers, APP_CATALOG, { ...base, ...context })!;

describe('draft decisions', () => {
  const data = streetBrawlData();
  beforeEach(() => {
    // Fix the three pre-context scores so a stats refresh cannot move the decision boundary.
    const hero = data.heroes[base.heroId]!;
    const itemStats = { ...hero.itemStats };
    [0.79, 2, -0.61].forEach((points, i) => {
      itemStats[cards[i]!.itemId] = { matches: 100000, winRate: 0.5 + points / WIN_RATE_WEIGHT, delta: points / WIN_RATE_WEIGHT };
    });
    expect(setStreetBrawlData({ ...data, heroPriorMatches: 1, heroes: {
      ...data.heroes, [base.heroId]: { ...hero, itemStats, wideWindow: false },
    } })).toBe(true);
    resetDraftMemory();
  });
  afterEach(() => { setStreetBrawlData(data); resetDraftMemory(); });

  it('names the deciding factor on both sides of a healing and anti-heal reversal', () => {
    expect(evaluate()).toMatchObject({ preferredPosition: 1, alternativePosition: 0, decision: 'best', confidence: 'high',
      decisiveReason: 'Haze won 53% of games with Bullet Resist Shredder and 51% with Healbane.' });
    const counter = evaluate({ enemyItemIds: healing });
    expect(counter.preferredPosition).toBe(0);
    expect(counter.decisiveReason).toMatch(/3 healing or lifesteal/);
    const covered = evaluate({ enemyItemIds: healing, allyItemIds: ['Healbane', 'Toxic Bullets'].map(id) });
    expect(covered.preferredPosition).toBe(1);
    expect(covered.decisiveReason).toMatch(/2 anti-heal.*Healbane/);
    const regen = ['Improved Spirit', 'Superior Cooldown', 'Sprint Boots'].map(id);
    expect(evaluate({ enemyItemIds: regen }).preferredPosition).toBe(1);
  });

  it('keeps filtered-out card positions and questionable reads provisional', () => {
    const two = evaluate({ incompleteCards: true }, [cards[0]!, cards[2]!]);
    expect(two).toMatchObject({ decision: 'incomplete', confidence: 'low', alternativePosition: 2,
      rerollChance: null, rerollSuggested: false });
    expect(two.caveat).toContain('not read clearly');
    expect(evaluate({}, cards.map(c => ({ ...c, confidence: 0.8 })))).toMatchObject({ decision: 'incomplete', rerollChance: null });
    expect(evaluate({ heroId: null })).toMatchObject({ confidence: 'low', rerollChance: null });
  });

  it('distinguishes a safe unknown bonus from one that can change the pick', () => {
    const missing = (index: number, unreadBonuses = 1) => cards.map(c => c.position === index
      ? { ...c, bonusExpected: true, unreadBonuses, bonusIds: null } : c);
    const stable = evaluate({}, missing(1));
    expect(stable).toMatchObject({ preferredPosition: 1, bonusImpact: 'stable', confidence: 'medium', rerollChance: null });
    expect(evaluate({}, missing(0))).toMatchObject({ bonusImpact: 'uncertain', decision: 'incomplete', rerollSuggested: false });
    expect(evaluate({}, missing(2, 2))).toMatchObject({ bonusImpact: 'uncertain', decision: 'incomplete' });
    for (const item of APP_CATALOG.items.filter(item => item.tier === 1)) {
      for (const enhanced of [false, true]) {
        const confirmed = cards.map(c => c.position === 1 ? { ...c, bonusIds: [item.id], bonusEnhanced: [enhanced] } : c);
        expect(evaluate({}, confirmed).preferredPosition).toBe(stable.preferredPosition);
      }
    }
  });

  it('caps planner adjustments, respects close calls and retains the prior build during dismissal', () => {
    const buildPlan = { priorities: [{ itemId: cards[1]!.itemId, points: 20, reason: 'Adds protection.' }] };
    const before = evaluate({ enemyItemIds: healing });
    const adjusted = evaluate({ enemyItemIds: healing, buildPlan });
    expect(adjusted.ranked[1]!.score - before.ranked[1]!.score).toBeCloseTo(0.24);
    expect(adjusted).toMatchObject({ decision: 'lean', confidence: 'medium', alternativePosition: 1 });
    const dismissed = evaluate({ enemyItemIds: healing, ownedItemIds: [cards[0]!.itemId] });
    expect(dismissed.ranked).toEqual(adjusted.ranked);
  });

  it('reports a single-draw improvement chance only when a reroll is available', () => {
    const chance = evaluate().rerollChance!;
    expect(chance).toBeGreaterThanOrEqual(0);
    expect(chance).toBeLessThanOrEqual(1);
    expect(evaluate({ rerolls: 2, choice: 3 }).rerollChance).toBe(chance);
    expect(evaluate({ rerolls: 0 }).rerollChance).toBeNull();
  });
});

it('counts strictly better draws without replacement and honors the active cap', () => {
  const pool = [1, 2, 3, 4].map(value => ({ id: String(value), value, weight: 0.25 }));
  expect(improvementChance(bestOfThree(pool), 3)).toBeCloseTo(0.75);
  expect(improvementChance(bestOfThree(pool.map(c => ({ ...c, eligible: c.value !== 4 }))), 3)).toBe(0);
});
