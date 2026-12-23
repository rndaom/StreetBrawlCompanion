import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_CATALOG } from '../src/app/catalog';
import { buildPlan, hasCombatHealing, type BuildPlanInput } from '../src/screen/build-plan';
import * as synergy from '../src/screen/item-synergy';
import { streetBrawlData } from '../src/screen/street-brawl-data';
import * as fit from '../src/screen/street-brawl-fit';

const id = (name: string) => APP_CATALOG.items.find(item => item.name === name)!.id;
const hero = (name: string) => APP_CATALOG.heroes.find(item => item.name === name)!.id;
const draft: BuildPlanInput = {
  heroId: hero('Apollo'), enemyHeroIds: [hero('Haze')], allyHeroIds: [],
  ownedItemIds: [], enemyItemIds: [], allyItemIds: [], round: 2, choice: 1,
};

afterEach(() => { vi.restoreAllMocks(); });

describe('adaptive build plan', () => {
  it('reassesses a spirit build as holes are filled and the player switches direction', () => {
    const spirit = ['Extra Spirit', 'Mystic Expansion', 'Quicksilver Reload', 'Extra Charge'].map(id);
    const plan = buildPlan({ ...draft, ownedItemIds: spirit });
    expect(plan.direction).toBe('Spirit');
    expect(plan.needs).toEqual(['Survivability', 'Mobility', 'Cooldown reduction']);
    expect(plan.priorities.find(p => p.itemId === id('Extra Health'))?.points).toBeGreaterThan(0);
    expect(new Set(plan.priorities.map(p => p.itemId)).size).toBe(plan.priorities.length);
    expect(plan.priorities.every(p => p.points <= 0.24 && !spirit.includes(p.itemId))).toBe(true);

    const updated = buildPlan({ ...draft,
      ownedItemIds: [...spirit, ...['Extra Health', 'Enduring Speed', 'Compress Cooldown'].map(id)] });
    expect(updated.needs).toEqual([]);
    expect(updated.strengths).toEqual(expect.arrayContaining(plan.needs));
    const change = buildPlan({ ...draft, ownedItemIds: ['Enduring Speed', 'Rapid Rounds', 'Swift Striker'].map(id) });
    expect(change.direction).toBe('Weapon');
  });

  it('recognizes combat sustain without treating out-of-combat regeneration as healing pressure', () => {
    const enemyItemIds = ['Leech', 'Healing Nova', 'Healing Booster', 'Extra Regen', 'Healing Rite'].map(id);
    expect(enemyItemIds.every(hasCombatHealing)).toBe(true);
    expect(['Improved Spirit', 'Superior Cooldown', 'Sprint Boots'].map(id).some(hasCombatHealing)).toBe(false);
    const plan = buildPlan({ ...draft, enemyItemIds });
    expect(plan.needs).toContain('Healing reduction');
    const covered = buildPlan({ ...draft, enemyItemIds, allyItemIds: [id('Healbane'), id('Toxic Bullets')] });
    expect(covered.needs).not.toContain('Healing reduction');
    expect(covered.strengths.join(' ')).toContain('Allied anti-heal ×2');
  });

  it('keeps names and new observations tied to one enemy, and uses the larger top-bar counts for threats', () => {
    const enemyPlayers = [{ heroId: hero('Haze'), itemIds: [id('Rapid Rounds')], weaponItems: 4,
      newItemIds: [id('Rapid Rounds'), id('Healing Rite')] }];
    const plan = buildPlan({ ...draft, enemyPlayers, enemyItemIds: [id('Rapid Rounds')],
      enemyBuildSummary: { weaponItems: 6, vitalityItems: 1, spiritItems: 2, avgBulletResist: 38 } });
    expect(plan.needs).toContain('Bullet resist');
    const text = plan.threats.join(' ');
    expect(text).toContain('Haze now shows Rapid Rounds');
    expect(text).not.toContain('Healing Rite');
    expect(text).toContain('Haze has 4 weapon items');
    expect(text).toContain('6 weapon items');
    expect(text).toContain('38% bullet resist');
  });

  it('keeps targets within future tiers and active limits and suppresses predictions with no next choice', () => {
    const plan = buildPlan({ ...draft, round: 1, choice: 1, maxActiveItems: 0 });
    expect(plan.targets.map(name => streetBrawlData().items[id(name)]!.tier)).toEqual([2, 3]);
    expect(plan.targets.every(name => !streetBrawlData().items[id(name)]!.active)).toBe(true);
    const exclusions = buildPlan({ ...draft, round: 1, choice: 1, maxActiveItems: 0,
      ownedItemIds: [id(plan.targets[0]!)], offeredItemIds: [id(plan.targets[1]!)] });
    expect(exclusions.targets.every(name => !plan.targets.includes(name))).toBe(true);
    expect(buildPlan({ ...draft, round: 5, choice: 3 }).targets).toEqual([]);
    expect(buildPlan({ ...draft, round: null }).targets).toEqual([]);
    expect(buildPlan({ ...draft, heroId: null }).targets).toEqual([]);
  });

  it('suggests a pivot only for a measured resistance gap with no existing penetration', () => {
    const ownedItemIds = ['Rapid Rounds', 'Swift Striker'].map(id);
    const enemyBuildSummary = { weaponItems: 3, vitalityItems: 1, spiritItems: 2, avgBulletResist: 38, avgSpiritResist: 10 };
    const plan = buildPlan({ ...draft, ownedItemIds, enemyBuildSummary });
    expect(plan.threats.join(' ')).toContain('Consider spirit damage');
    const answered = buildPlan({ ...draft, ownedItemIds: [...ownedItemIds, id('Armor Piercer')], enemyBuildSummary });
    expect(answered.threats.join(' ')).not.toContain('Consider spirit damage');
  });

  it('gives modest credit for a future partner without counting upgrades that absorb this item', () => {
    vi.spyOn(synergy, 'pairSynergy').mockReturnValue(0.03);
    vi.spyOn(fit, 'draftPool').mockReturnValue([{ id: id('Arctic Blast'), value: 1, weight: 0.05 }]);
    const plan = buildPlan({ ...draft, round: 5, choice: 2 });
    expect(plan.priorities.some(p => p.reason.includes(plan.targets[0]!))).toBe(true);
    expect(plan.priorities.every(p => p.points > 0 && p.points <= 0.24)).toBe(true);
    expect(plan.priorities.some(p => p.itemId === id(plan.targets[0]!))).toBe(false);
    expect(plan.priorities.some(p => p.itemId === id('Cold Front'))).toBe(false);
    expect(buildPlan({ ...draft, round: 5, choice: 3 }).priorities).toEqual([]);
  });
});
