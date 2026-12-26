import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_CATALOG } from '../src/app/catalog';
import { evaluateScreenOffers, resetDraftMemory, type ScreenOfferContext } from '../src/screen/screen-advice';
import { bestOfThree, counterResidual, improvementChance, WIN_RATE_WEIGHT } from '../src/screen/street-brawl-fit';
import { setStreetBrawlData, streetBrawlData } from '../src/screen/street-brawl-data';
import type { ScreenOffer } from '../src/shared/screen-reading';

const id = (name: string) => APP_CATALOG.items.find(item => item.name === name)!.id;
const cards: ScreenOffer[] = ['Healbane', 'Bullet Resist Shredder', 'Opening Rounds'].map((name, position) => ({
  position, name, itemId: id(name), bonusIds: [], variant: 'base', confidence: 1, warning: null,
}));
const base = { heroId: 'hero_haze', round: 3, choice: 1, rerolls: 1 };
const evaluate = (context: Partial<ScreenOfferContext> = {}, offers = cards) =>
  evaluateScreenOffers(offers, APP_CATALOG, { ...base, ...context })!;

describe('draft decisions', () => {
  const data = streetBrawlData();
  /** Fixes the three cards' results on Haze (fit points) so a stats refresh cannot move the decision boundary. */
  const setPoints = (points: number[]) => {
    const hero = data.heroes[base.heroId]!;
    const itemStats = { ...hero.itemStats }, globalItemStats = { ...data.globalItemStats };
    const stat = (value: number) => ({ matches: 100000, winRate: 0.5 + value / WIN_RATE_WEIGHT, delta: value / WIN_RATE_WEIGHT });
    points.forEach((value, i) => {
      itemStats[cards[i]!.itemId] = stat(value);
      globalItemStats[cards[i]!.itemId] = stat(0);
    });
    expect(setStreetBrawlData({ ...data, heroPriorMatches: 1, globalItemStats, heroes: {
      ...data.heroes, [base.heroId]: { ...hero, itemStats, wideWindow: false },
    } })).toBe(true);
  };
  beforeEach(() => {
    setPoints([0.79, 2, -0.61]);
    resetDraftMemory();
  });
  afterEach(() => { setStreetBrawlData(data); resetDraftMemory(); });

  it('names the hero result that put the pick ahead, and nothing when the pick is not above average', () => {
    expect(evaluate()).toMatchObject({ preferredPosition: 1, alternativePosition: 0, decision: 'best', confidence: 'high',
      why: { factor: 'own-hero', heroId: 'hero_haze' } });
    // Every card is strong, or the pick is only a little above average: it is the strongest of them.
    setPoints([0.79, 2, 0.7]);
    expect(evaluate().why).toEqual({ factor: 'own-hero-best', heroId: 'hero_haze' });
    setPoints([-1, 0.3, -1]);
    expect(evaluate().why).toEqual({ factor: 'own-hero-best', heroId: 'hero_haze' });
    setPoints([-2, -1, -2]);
    expect(evaluate()).toMatchObject({ preferredPosition: 1, why: null });
  });

  it('names an enemy only when the counter is what put the pick ahead', () => {
    const item = cards[1]!.itemId;
    const enemyId = Object.keys(data.heroes).filter(heroId => heroId !== base.heroId)
      .reduce((a, b) => counterResidual(item, b)! > counterResidual(item, a)! ? b : a);
    expect(counterResidual(item, enemyId)).toBeGreaterThan(0.01);
    setPoints([0, 0, 0]);
    // Only this card has a result against the enemy.
    const now = streetBrawlData(), enemy = now.heroes[enemyId]!;
    setStreetBrawlData({ ...now, heroes: { ...now.heroes, [enemyId]: { ...enemy, versusItemStats: { [item]: enemy.versusItemStats![item]! } } } });
    expect(evaluate({ enemyHeroIds: [enemyId] })).toMatchObject({ preferredPosition: 1, why: { factor: 'enemy', heroId: enemyId } });
    setPoints([0.79, 4, -0.61]);
    expect(evaluate({ enemyHeroIds: [enemyId] }).why?.factor).toBe('own-hero');
  });

  it('gives healing, spirit-heavy enemies and allied anti-heal no points', () => {
    const plain = evaluate().ranked.map(entry => entry.score);
    const crowded = evaluate({ enemyItemIds: ['Leech', 'Healing Nova', 'Healing Booster', 'Extra Spirit', 'Improved Spirit'].map(id),
      enemyBuildSummary: { weaponItems: 1, spiritItems: 8, vitalityItems: 1 }, allyItemIds: ['Healbane', 'Toxic Bullets'].map(id) });
    expect(crowded.ranked.map(entry => entry.score)).toEqual(plain);
  });

  it('values bullet resist into a gun-heavy team and protection in a build without any, a little', () => {
    const offers = ['Battle Vest', 'Opening Rounds', 'Healbane'].map((name, position) => ({ ...cards[0]!, name, position, itemId: id(name) }));
    const vest = (context: Partial<ScreenOfferContext>) => evaluate(context, offers).ranked[0]!.score;
    const guns = { enemyBuildSummary: { weaponItems: 6, spiritItems: 1, vitalityItems: 2 } };
    expect(vest(guns) - vest({})).toBeCloseTo(0.3);
    const unprotected = ['Rapid Rounds', 'Swift Striker', 'Extra Charge'].map(id);
    const line = 'Adds protection to a build light on defense.';
    expect(evaluate({ ownedItemIds: unprotected }, offers).ranked[0]!.reasons).toContain(line);
    expect(evaluate({ ownedItemIds: [...unprotected, id('Extra Health')] }, offers).ranked[0]!.reasons).not.toContain(line);
  });

  it('keeps filtered-out card positions and questionable reads provisional', () => {
    const two = evaluate({ incompleteCards: true }, [cards[0]!, cards[2]!]);
    expect(two).toMatchObject({ decision: 'incomplete', confidence: 'low', alternativePosition: 2,
      rerollChance: null, rerollSuggested: false });
    expect(two.caveat).toContain('not read clearly');
    expect(evaluate({}, cards.map(c => ({ ...c, confidence: 0.8 })))).toMatchObject({ decision: 'incomplete', rerollChance: null });
    expect(evaluate({ heroId: null })).toMatchObject({ confidence: 'low', rerollChance: null });
  });

  it('gives a Bonus! card the score of the same card without one, read or not', () => {
    const plain = evaluate();
    for (const patch of [{ bonusIds: null, bonusExpected: true, unreadBonuses: 1 }, { bonusIds: [id('Extra Health')], bonusExpected: true }]) {
      for (const index of [0, 1, 2]) {
        const advice = evaluate({}, cards.map(c => c.position === index ? { ...c, ...patch } : c));
        expect(advice.ranked.map(entry => entry.score)).toEqual(plain.ranked.map(entry => entry.score));
        expect(advice).toMatchObject({ preferredPosition: 1, decision: 'best', confidence: 'high', rerollSuggested: plain.rerollSuggested });
        expect(advice.caveat).toBeUndefined();
      }
    }
  });

  it('calls only a lead well beyond the sampling error high confidence', () => {
    setPoints([1, 2, -0.61]);
    expect(evaluate()).toMatchObject({ preferredPosition: 1, decision: 'best', confidence: 'high' });
    setPoints([1.3, 2, -0.61]);
    expect(evaluate()).toMatchObject({ preferredPosition: 1, decision: 'best', confidence: 'medium' });
    setPoints([1.9, 2, -0.61]);
    expect(evaluate()).toMatchObject({ preferredPosition: 1, decision: 'lean', confidence: 'medium' });
  });

  it('keeps the advice while the taken card shows up as owned', () => {
    const before = evaluate({ ownedItemIds: [id('Extra Health')] });
    const dismissed = evaluate({ ownedItemIds: [id('Extra Health'), cards[1]!.itemId] });
    expect(dismissed.ranked).toEqual(before.ranked);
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
