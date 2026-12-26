import { describe, expect, it, vi } from 'vitest';
import { abilityAdvice, absorbedNames, advise, adviseBroker, DEFAULT_MOD_SETTINGS, normalizeModSettings, resetMatch, resolveItem } from '../src/mod/core';
import { BROKER_ITEMS } from '../src/mod/broker';
import { CONTEXT_CATALOG } from '../src/shared/context-catalog';
import { imbueTarget, isImbueItem } from '../src/screen/imbue-advice';
import { APP_CATALOG } from '../src/app/catalog';
import { bestOfThree, type PoolCard } from '../src/screen/street-brawl-fit';

const numberOf = (name: string) => String(APP_CATALOG.items.find(item => item.name === name)!.numericId);
const heroNumber = (name: string) => String(APP_CATALOG.heroes.find(hero => hero.name === name)!.numericId);

describe('mod pick advice', () => {
  const draft = {
    cards: [{ name: 'Quicksilver Reload' }, { name: 'Heroic Aura', rare: true }, { name: 'Enduring Speed' }],
    heroId: Number(heroNumber('Bebop')), enemyHeroIds: [heroNumber('Haze'), heroNumber('Kelvin')],
    ownedItemIds: [numberOf('High-Velocity Rounds'), numberOf('Restorative Shot'), '0', ''],
    round: 2, choice: 1, rerolls: 1,
  };

  it('maps the game\'s numeric ids and card names onto the catalogue', () => {
    const advice = advise(draft);
    expect(advice.hero).toBe('Bebop');
    expect(advice.enemies).toEqual(['Haze', 'Kelvin']);
    expect(advice.owned).toEqual(['High-Velocity Rounds', 'Restorative Shot']);
    expect(advice.unknownOwned).toEqual([]);
    expect(advice.cards.map(card => card.name)).toEqual(['Quicksilver Reload', 'Heroic Aura', 'Enduring Speed']);
    expect(advice.cards.every(card => card.known && typeof card.edge === 'number')).toBe(true);
  });

  it('picks the card with the highest edge and names it in the title', () => {
    const advice = advise(draft);
    expect(advice.pick).not.toBeNull();
    const best = [...advice.cards].sort((a, b) => b.edge! - a.edge!)[0]!;
    expect(advice.pick).toBe(best.position);
    expect(advice.title).toContain(best.name);
    expect(advice.reasons.length).toBeGreaterThan(0);
  });

  it('keeps an unknown card in its place and judges the others', () => {
    const advice = advise({ ...draft, cards: [{ name: 'Not A Real Item' }, { name: 'Heroic Aura' }, { name: 'Enduring Speed' }] });
    expect(advice.cards[0]).toMatchObject({ position: 0, name: 'Not A Real Item', known: false, edge: null });
    expect([1, 2]).toContain(advice.pick);
  });

  it('resolves holiday items by name, id, number and icon, the offered one first', () => {
    for (const item of BROKER_ITEMS.filter(entry => entry.offered)) {
      const icon = `s2r://panorama/images/items/seasonal/christmas/${item.imageUrl.split('/').at(-1)!.replace('.png', '_psd.vtex')}`;
      for (const raw of [item.name, item.id, item.numericId, Number(item.numericId), icon]) {
        expect(resolveItem(raw)).toEqual({ id: item.id, name: item.name, category: item.category, icon, broker: true });
      }
    }
    for (const item of APP_CATALOG.items) expect(resolveItem(item.name)).not.toHaveProperty('broker');
  });

  it('keeps holiday items out of normal advice', () => {
    resetMatch();
    const plain = advise(draft);
    resetMatch();
    const names = BROKER_ITEMS.filter(item => item.offered).slice(0, 5).map(item => item.name);
    expect(advise({ ...draft, ownedItemNames: names, enemyItemNames: names, allyItemNames: names })).toEqual(plain);
    expect(plain).not.toHaveProperty('broker');
    const bonus = advise({ ...draft, cards: [{ name: 'Quicksilver Reload', rare: true, bonusNames: [names[0]!] }, ...draft.cards.slice(1)] });
    expect(bonus.cards[0]!.reasons.join(' ')).not.toContain(names[0]);
    const card = advise({ ...draft, cards: [{ name: names[0]! }, ...draft.cards.slice(1)] });
    expect(card.cards[0]).toMatchObject({ known: false, edge: null, imbue: null });
  });

  it('accepts five active slots, and a Broker offer changes nothing the next draft remembers', () => {
    resetMatch();
    const held = { ...draft, holdPick: true };
    advise(held);
    const next = advise({ ...held, maxActiveItems: 5 });
    resetMatch();
    advise(held);
    const broker = adviseBroker({ cards: [{ name: 'Jolly Old Elf' }, { name: 'Warm Mittens' }], heroId: Number(heroNumber('Haze')), maxActiveItems: 5 });
    expect(broker).toMatchObject({ broker: true, hero: 'Haze', reroll: false, rerollChance: null, unknownOwned: [] });
    expect(advise({ ...held, maxActiveItems: 5 })).toEqual(next);
  });

  it('works without a hero, enemies or items, and with no cards', () => {
    const bare = advise({ cards: draft.cards, heroId: null });
    expect(bare.hero).toBeNull();
    expect(bare.cards).toHaveLength(3);
    expect(advise({ cards: [], heroId: 999_999 })).toMatchObject({ pick: null, cards: [], hero: null });
  });

  it('needs no locale data: the game\'s script engine has none and throws ("Icu error")', () => {
    const fail = () => { throw new TypeError('Internal error. Icu error.'); };
    const spies = [vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(fail), vi.spyOn(String.prototype, 'localeCompare').mockImplementation(fail),
      vi.spyOn(String.prototype, 'normalize').mockImplementation(fail), vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(fail),
      vi.spyOn(String.prototype, 'toLocaleUpperCase').mockImplementation(fail), vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(fail)];
    const intl = globalThis.Intl;
    try {
      (globalThis as { Intl?: unknown }).Intl = undefined;
      // every hero, with an enhanced and a bonus card, so the lines that print game counts are reached
      for (const hero of APP_CATALOG.heroes) {
        const advice = advise({ ...draft, heroId: hero.numericId ?? null, cards: [{ name: 'Quicksilver Reload', enhanced: true }, { name: 'Heroic Aura', bonus: true }, { name: 'Enduring Speed', legendary: true }] });
        expect(advice.cards).toHaveLength(3);
      }
    } finally {
      (globalThis as { Intl?: unknown }).Intl = intl;
      spies.forEach(spy => spy.mockRestore());
    }
  });

  it('resolves every stock icon', () => {
    for (const item of APP_CATALOG.items) expect(resolveItem(resolveItem(item.id)!.icon)?.name).toBe(item.name);
    expect(advise({ ...draft, cards: [{ name: 'Mystic Expansion', enhanced: true }, { name: 'Headhunter', rare: true }] }).caveat).toBeNull();
  });

  it('scores a Legendary enhancement, but not the free items of a Bonus! card', () => {
    const get = (enhanced: boolean, bonusNames: string[]) => advise({ ...draft, cards: [{ name: 'Frostbite Charm', legendary: true, enhanced, bonusNames },
      { name: 'Echo Shard' }, { name: 'Refresher' }] });
    const plain = get(false, []), enhanced = get(true, []);
    expect(enhanced.cards[0]!.edge).toBeGreaterThan(plain.cards[0]!.edge!);
    for (const names of [['', 'Extra Health'], ['Extra Health', 'Quicksilver Reload']]) {
      const bonus = get(true, names);
      expect(bonus.cards[0]!.edge).toBe(enhanced.cards[0]!.edge);
      expect(bonus.decision).toBe(enhanced.decision);
      expect(bonus.caveat).toBeNull();
      expect(bonus.cards[0]!.reasons.join(' ')).toMatch(/Bonus! Also gives Extra Health/);
    }
  });

  it('gives the pick one short reason about that card, with a picture the game has', () => {
    // Every picture folder and file ending used here was checked against the game's own package (client 6965).
    const stats = ['hud/core/icon_fortitude_shield', 'icons/properties/armor_bullet', 'icons/properties/armor_debuff_bullet_reduction',
      'icons/properties/armor_debuff_spirit_reduction'].map(name => `s2r://panorama/images/${name}.vsvg`);
    const heroes = APP_CATALOG.heroes, seen = new Set<string>();
    let state = 11;
    const random = (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return Math.floor(state / 4294967296 * n); };
    for (let draw = 0; draw < 1500; draw++) {
      const pool = APP_CATALOG.items.filter(item => item.tier === 1 + draw % 4);
      const names = [0, 1, 2].map(() => pool.splice(random(pool.length), 1)[0]!.name);
      const hero = heroes[draw % heroes.length]!, enemies = [1, 7, 13, 20].map(step => heroes[(draw + step) % heroes.length]!);
      const owned = APP_CATALOG.items.filter(item => item.tier !== 1 + draw % 4);
      const ownedNames = Array.from({ length: random(6) }, () => owned[random(owned.length)]!.name);
      const result = advise({ cards: names.map((name, i) => ({ name, enhanced: i === 0 && draw % 9 === 0 })), heroId: hero.id, enemyHeroIds: enemies.map(e => e.id),
        ownedItemNames: ownedNames, round: null, rerolls: 0,
        enemyBuildSummary: draw % 5 ? null : { weaponItems: 7, spiritItems: 2, vitalityItems: 3, avgBulletResist: 35, avgSpiritResist: 10 } });
      const pick = result.cards[result.pick!]!, why = result.why;
      expect(result.imbue).toEqual(pick.imbue);
      if (pick.imbue) {
        expect(why).toEqual({ kind: 'ability', icon: pick.imbue.icon, text: `Imbue ${pick.imbue.ability}` });
        expect(why!.icon).toMatch(/^s2r:\/\/panorama\/images\/hud\/abilities\/.+_psd\.vtex$/);
      }
      if (!why) continue;
      seen.add(why.kind);
      expect(why.text.length).toBeLessThanOrEqual(28);
      if (why.kind === 'hero') {
        const about = /^Good vs /.test(why.text) ? enemies : [hero];
        expect(about.map(entry => entry.name)).toContain(why.text.replace(/^(Good vs|Strong on|Strongest on) /, ''));
        expect(why.icon).toMatch(/^s2r:\/\/panorama\/images\/heroes\/[a-z_]+_sm_(psd|png)\.vtex$/);
        expect(why.icon!.endsWith('_png.vtex')).toBe(why.text.endsWith('Vindicta'));
      }
      if (why.kind === 'item') expect(result.owned).toContain(why.text.replace(/^(Works with|Fits) /, ''));
      if (why.kind === 'stat') expect(stats).toContain(why.icon);
      if (why.kind === 'none') expect(why.icon).toBeNull();
    }
    expect([...seen].sort()).toEqual(['ability', 'hero', 'item', 'none', 'stat']);
  });

  it('covers every imbue tooltip and respects non-ultimate restrictions on all heroes', () => {
    const imbues = CONTEXT_CATALOG.items.filter(i => i.tooltipSections.some(s => /imbue/i.test(s.text)));
    expect(imbues.length).toBeGreaterThan(0);
    for (const item of imbues) {
      expect(isImbueItem(item.id)).toBe(true);
      expect(imbueTarget(item.id, null)).toBeNull();
      for (const hero of APP_CATALOG.heroes) {
        const target = imbueTarget(item.id, hero.id)!;
        const ability = CONTEXT_CATALOG.abilities.find(a => a.heroId === hero.id && a.slot === target.slot)!;
        expect(target.ability).toBe(ability.name);
        expect(['ability_crackshot', 'ability_frank_revive']).not.toContain(ability.id);
        if (/Echo Shard|Omnicharge Signet/.test(item.name)) expect(ability.abilityType).not.toBe('ultimate');
      }
    }
  });

  it('takes owned items by name too, once each', () => {
    const advice = advise({ ...draft, ownedItemIds: [numberOf('Restorative Shot')], ownedItemNames: ['restorative shot', 'Extra Charge', 'Not A Real Item'] });
    expect(advice.owned).toEqual(['Restorative Shot', 'Extra Charge']);
  });

  it('gives the pick\'s colour group and the game\'s own icons for the build', () => {
    const advice = advise(draft);
    expect(['weapon', 'vitality', 'spirit']).toContain(advice.pickCategory);
    expect(advice.build.map(item => item.name)).toEqual(['High-Velocity Rounds', 'Restorative Shot']);
    for (const item of advice.build) expect(item.icon).toMatch(/^s2r:\/\/panorama\/images\/items\/(weapon|vitality|spirit)\/[a-z0-9_]+_psd\.vtex$/);
  });

  it('orders the twelve ability upgrades from nothing when the levels were not read', () => {
    const plan = abilityAdvice(draft.heroId)!;
    expect(plan.ranksRead).toBe(false);
    expect(plan.abilities).toHaveLength(4);
    expect(plan.abilities.flatMap(ability => ability.steps).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (const ability of plan.abilities) {
      expect(ability.steps[0]!).toBeLessThan(ability.steps[1]!);
      expect(ability.steps[1]!).toBeLessThan(ability.steps[2]!);
      expect(ability.icon).toMatch(/^s2r:\/\/panorama\/images\/hud\/abilities\/.+_psd\.vtex$/);
    }
  });

  it('continues the ability order from the levels you have', () => {
    const plan = abilityAdvice(draft.heroId, [1, 0, 2, 0])!;
    expect(plan).toMatchObject({ ranksRead: true, done: 3 });
    expect(plan.abilities.map(ability => ability.rank)).toEqual([1, 0, 2, 0]);
    expect(plan.abilities[0]!.steps[0]).toBe(0);
    expect(plan.abilities[2]!.steps.slice(0, 2)).toEqual([0, 0]);
    expect(plan.abilities.flatMap(ability => ability.steps).filter(Boolean).sort((a, b) => a - b)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(plan.next).not.toBeNull();
    expect(plan.abilities[plan.next!.slot]!.steps[plan.next!.tier - 1]).toBe(4);
    // levels that cannot be right are treated as not read
    expect(abilityAdvice(draft.heroId, [4, 0, 0, 0])!.ranksRead).toBe(false);
    expect(abilityAdvice(null)).toBeNull();
  });

  it('reports owned item numbers and names the catalogue does not know', () => {
    expect(advise({ ...draft, ownedItemIds: ['123'], ownedItemNames: ['Fake Relic'] }).unknownOwned).toEqual(['123', 'Fake Relic']);
  });

  it('computes absorbed upgrade components and names them on the card', () => {
    const absorbed = absorbedNames('Headhunter', ['Headshot Booster', 'Restorative Shot']);
    expect(absorbed).toEqual(['Headshot Booster']);
    const advice = advise({
      ...draft,
      ownedItemIds: [],
      ownedItemNames: ['Headshot Booster'],
      cards: [{ name: 'Headhunter', bonus: true }, { name: 'Enduring Speed' }, { name: 'Quicksilver Reload' }],
    });
    expect(advice.cards[0]!.reasons.join(' ')).toMatch(/Upgrades your Headshot Booster/i);
  });

  it('respects maxActiveItems and resolves items cleanly', () => {
    expect(resolveItem('Heroic Aura')).toMatchObject({ id: 'upgrade_dps_aura', name: 'Heroic Aura', category: 'weapon' });
    expect(resolveItem(numberOf('Heroic Aura'))).toMatchObject({ id: 'upgrade_dps_aura', name: 'Heroic Aura' });
    expect(resolveItem('Not Real')).toBeNull();
    // Without the cap, Echo Shard (active) clearly beats two weak Tier 1 passives; with maxActiveItems: 1 while owning an active, it is passed over.
    const uncapped = advise({
      ...draft,
      ownedItemIds: [],
      ownedItemNames: ['Fleetfoot'],
      maxActiveItems: 4,
      cards: [{ name: 'Echo Shard' }, { name: 'Extra Regen' }, { name: 'Monster Rounds' }],
    });
    expect(uncapped.pick).toBe(0);
    const capped = advise({
      ...draft,
      ownedItemIds: [],
      ownedItemNames: ['Fleetfoot'],
      maxActiveItems: 1,
      cards: [{ name: 'Echo Shard' }, { name: 'Extra Regen' }, { name: 'Monster Rounds' }],
    });
    expect(capped.pick).not.toBe(0);
    expect(capped.reasons.join(' ')).toMatch(/active slot/i);
  });

  it('counters high enemy resists from the top bar', () => {
    const againstArmor = advise({
      ...draft,
      cards: [{ name: 'Armor Piercer' }, { name: 'Lucky Shot' }, { name: 'Glass Cannon' }],
      enemyBuildSummary: { weaponItems: 3, spiritItems: 3, vitalityItems: 4, avgBulletResist: 38, avgSpiritResist: 18 },
    });
    expect(againstArmor.cards[0]!.reasons.join(' ')).toMatch(/bullet resist/i);
  });

  it('reports live AP affordability and multi-step spendNow chain in abilityAdvice', () => {
    resetMatch();
    const plan = abilityAdvice(Number(heroNumber('Bebop')), [1, 0, 2, 0], 1)!;
    expect(plan.abilityPoints).toBe(1);
    expect(plan.next).not.toBeNull();
    expect(plan.next!.canAfford).toBe(plan.next!.cost <= 1);
    expect(plan.next!.needMoreAp).toBe(Math.max(0, plan.next!.cost - 1));
    expect(Array.isArray(plan.next!.then)).toBe(true);
    expect(Array.isArray(plan.next!.spendNow)).toBe(true);

    const multi = abilityAdvice(Number(heroNumber('Bebop')), [0, 0, 0, 0], 6)!;
    expect(multi.next!.spendNow.length).toBeGreaterThanOrEqual(2);
    const totalCost = multi.next!.spendNow.reduce((sum, step) => sum + step.cost, 0);
    expect(totalCost).toBeLessThanOrEqual(6);
  });

  it('names an upgrade in reach before a better one that is too dear', () => {
    const infernus = Number(heroNumber('Infernus')), levels = [1, 2, 1, 0];
    expect(abilityAdvice(infernus, levels, 5)!.next).toMatchObject({ slot: 1, tier: 3, cost: 5, canAfford: true });
    expect(abilityAdvice(infernus, levels, 1)!.next).toMatchObject({ slot: 3, tier: 1, cost: 1, canAfford: true });
    expect(abilityAdvice(infernus, levels, 0)!.next).toMatchObject({ canAfford: false });
    // From any levels: whenever the points buy something, that is what it names.
    const costs = [1, 2, 5];
    for (let state = 0; state < 255; state++) {
      const ranks = [state & 3, state >> 2 & 3, state >> 4 & 3, state >> 6 & 3];
      for (const ap of [1, 2, 4, 5]) {
        const next = abilityAdvice(infernus, ranks, ap)!.next!;
        expect(next.tier).toBe(ranks[next.slot]! + 1);
        expect(next.cost).toBe(costs[next.tier - 1]);
        expect(next.canAfford).toBe(ranks.some(rank => rank < 3 && costs[rank]! <= ap));
      }
    }
  });

  it('allows upgrading an already-owned active item at the active-item cap', () => {
    resetMatch();
    const res = advise({
      ...draft,
      ownedItemIds: [],
      ownedItemNames: ['Cold Front'],
      maxActiveItems: 1,
      cards: [{ name: 'Arctic Blast' }, { name: 'Extra Regen' }, { name: 'Monster Rounds' }],
      holdPick: false,
    });
    // Arctic Blast absorbs Cold Front (already an active), so it does not add a second active slot.
    expect(res.reasons.join(' ')).not.toMatch(/Arctic Blast is passed over/i);
  });

  it('merges top-bar BuildSummary with partial feed items, recognizes Plated Armor / Crushing Fists / Tankbuster / Mystic Reverb, and excludes wearer-only Armor Piercer from ally shred', () => {
    resetMatch();
    // 3 feed items (all vitality/healing) + full enemyBuildSummary showing 6 weapon items -> Plated Armor still gets heavy-gun defense credit!
    const gunHeavy = advise({
      ...draft,
      ownedItemIds: [],
      enemyItemNames: ['Extra Health', 'Healing Rite', 'Extra Regen'],
      enemyBuildSummary: { weaponItems: 6, spiritItems: 1, vitalityItems: 3, avgBulletResist: 35, avgSpiritResist: 35 },
      cards: [{ name: 'Plated Armor' }, { name: 'Crushing Fists' }, { name: 'Tankbuster' }],
      holdPick: false,
    });
    expect(gunHeavy.cards[0]!.reasons.join(' ')).toMatch(/gun damage/i);
    expect(gunHeavy.cards[1]!.reasons.join(' ')).toMatch(/bullet resist/i);
    expect(gunHeavy.cards[2]!.reasons.join(' ')).toMatch(/spirit resist/i);

    // Armor Piercer pierces for wearer only, not teammates; Hunter's Aura shreds for the whole team.
    const allyGun = advise({
      ...draft,
      ownedItemIds: [],
      allyBuildSummary: { weaponItems: 6, spiritItems: 1, vitalityItems: 2, avgBulletResist: 10, avgSpiritResist: 10 },
      cards: [{ name: 'Armor Piercer' }, { name: "Hunter's Aura" }, { name: 'Mystic Reverb' }],
      holdPick: false,
    });
    expect(allyGun.cards[0]!.reasons.join(' ')).not.toMatch(/Amplifies your team's gun damage/i);
    expect(allyGun.cards[1]!.reasons.join(' ')).toMatch(/Amplifies your team's gun damage/i);
    expect(allyGun.cards[2]!.reasons.join(' ')).toMatch(/Imbue it on /i);
    expect(typeof allyGun.closeCall).toBe('boolean');
  });

  it('normalizes mod settings leniently without throwing', () => {
    expect(normalizeModSettings(null)).toEqual(DEFAULT_MOD_SETTINGS);
    expect(normalizeModSettings({ v: 2, maxActiveItems: 2, animations: 'reduced', uiScale: 113, showReason: false, bogus: 1 }))
      .toEqual({ ...DEFAULT_MOD_SETTINGS, maxActiveItems: 2, uiScale: 115, showReason: false });
  });

  it('carries version 1 settings over to version 2', () => {
    expect(normalizeModSettings({ v: 1, t: 7, enabled: true, maxActiveItems: 1, showReroll: false, reasonDetail: 'pick', showTeamItems: true,
      tabAbilityGuide: true, apReminder: false, animations: 'off', uiScale: 90, debugProbe: true }))
      .toEqual({ ...DEFAULT_MOD_SETTINGS, t: 7, maxActiveItems: 1, showReroll: false, showReason: false, animations: false, uiScale: 90 });
    expect(normalizeModSettings({ v: 1, enabled: false }))
      .toEqual({ ...DEFAULT_MOD_SETTINGS, recommendItems: false, recommendUpgrades: false, recommendImbues: false });
  });

  it('O(n^2) bestOfThree matches brute-force O(n^3) exactly for arbitrary weights and eligibility', () => {
    const pool: PoolCard[] = [
      { id: 'a', value: -1.4, weight: 0.11 },
      { id: 'b', value: -0.5, weight: 0.23, eligible: false },
      { id: 'c', value: 0.1, weight: 0.09 },
      { id: 'd', value: 0.4, weight: 0.17, eligible: false },
      { id: 'e', value: 0.9, weight: 0.13 },
      { id: 'f', value: 1.2, weight: 0.07, eligible: false },
      { id: 'g', value: 1.8, weight: 0.12 },
      { id: 'h', value: 2.3, weight: 0.08, eligible: false },
    ];
    // Brute-force reference O(n^3)
    const sorted = [...pool].sort((x, y) => x.value - y.value);
    const mass = new Array<number>(sorted.length).fill(0);
    const total = sorted.reduce((s, c) => s + c.weight, 0);
    for (let i = 0; i < sorted.length; i++) {
      const pi = sorted[i]!.weight / total, rI = total - sorted[i]!.weight;
      for (let j = 0; j < sorted.length; j++) {
        if (j === i) continue;
        const pj = pi * sorted[j]!.weight / rI, rJ = rI - sorted[j]!.weight;
        for (let k = 0; k < sorted.length; k++) {
          if (k === i || k === j) continue;
          let best = -1;
          for (const idx of [i, j, k]) if (sorted[idx]!.eligible !== false && idx > best) best = idx;
          mass[best >= 0 ? best : Math.max(i, j, k)]! += pj * sorted[k]!.weight / rJ;
        }
      }
    }
    const fast = bestOfThree(pool);
    const refVals: number[] = [], refProbs: number[] = [];
    const sum = mass.reduce((a, b) => a + b, 0);
    for (let i = 0; i < sorted.length; i++) if (mass[i]! > 0) { refVals.push(sorted[i]!.value); refProbs.push(mass[i]! / sum); }
    expect(fast.values).toEqual(refVals);
    expect(fast.probs.length).toBe(refProbs.length);
    for (let i = 0; i < refProbs.length; i++) expect(fast.probs[i]).toBeCloseTo(refProbs[i]!, 12);
  });
});
