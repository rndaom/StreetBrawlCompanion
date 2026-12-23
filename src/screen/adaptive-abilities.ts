import { CONTEXT_CATALOG } from '../shared/context-catalog';
import { enemyThreat } from '../shared/enemy-threat';
import type { CatalogHero, CatalogItem } from '../shared/types';
import { abilityPlan, buildPeers, type AbilityPlan } from './ability-plan';
import { isImbueItem } from './imbue-advice';

interface AbilityContext {
  owned: CatalogItem[]; enemies: CatalogHero[]; enemyItems: CatalogItem[];
  imbuedSlots: Record<string, number>;
}

/** Apply build preferences only between statistically competitive upgrades of equal AP cost.
 * The underlying games have no imbue labels. Never attribute their win rate to this decision. */
export function adaptAbilityPlan(heroId: string, ranks: number[], base: AbilityPlan, context: AbilityContext): AbilityPlan {
  const imbues = context.owned.filter(item => isImbueItem(item.id) && Number.isInteger(context.imbuedSlots[item.name]));
  const threat = enemyThreat(context.enemies, context.enemyItems);
  const count = (category: string) => context.owned.filter(i => i.category === category).length;
  const weapon = count('weapon'), spirit = count('spirit');
  if (!imbues.length && !threat && weapon < 2 && spirit < 2) return base;
  const abilities = CONTEXT_CATALOG.abilities.filter(a => a.heroId === heroId).sort((a, b) => a.slot - b.slot);
  const sim = ranks.slice();
  function preference(slot: number): [number, string] {
    const imbue = imbues.find(i => context.imbuedSlots[i.name] === slot);
    if (imbue) return [3, `You imbued this ability with ${imbue.name}.`];
    const tier = abilities[slot]?.upgrades.find(u => u.tier === sim[slot]! + 1);
    const adds = (pattern: RegExp) => tier?.properties.some(p => pattern.test(p.name) && (p.numericBonus ?? 0) > 0);
    if (threat?.lead === 'gun' && adds(/^BulletResist$/)) return [2, 'Adds bullet resist against a weapon-heavy team.'];
    if (threat?.lead === 'spirit' && adds(/^TechResist$/)) return [2, 'Adds spirit resist against a spirit-heavy team.'];
    if (weapon >= 2 && weapon > spirit && adds(/^(BonusFireRate|WeaponDamageBonus)$/)) return [1, 'Boosts your weapon build.'];
    if (spirit >= 2 && spirit > weapon && adds(/^(Damage|DPS|ImpactDamage|ExplosionDamage)$/)
      && abilities[slot]?.properties.some(p => p.scale?.specific_stat_scale_type === 'ETechPower')) {
      return [1, 'Adds damage to a spirit-scaling ability.'];
    }
    return [0, ''];
  }
  const path: number[] = [];
  let reason = base.reason;
  let sequence = base.path;
  for (let step = 0; step < base.path.length; step++) {
    const preferred = sequence[0]!;
    const mask = buildPeers(heroId, sim);
    let slot = preferred;
    let [weight, why] = preference(preferred);
    for (let i = 0; i < 4; i++) {
      if (!(mask & (1 << i)) || sim[i] !== sim[preferred] || sim[i] === 3) continue;
      const [score, text] = preference(i);
      if (score > weight) { weight = score; slot = i; why = text; }
    }
    if (!step && why) reason = slot === preferred ? why : `${why} Similar results at this tier.`;
    path.push(slot);
    sim[slot]!++;
    sequence = slot === preferred ? sequence.slice(1) : abilityPlan(heroId, sim)?.path ?? [];
  }
  const slot = path[0]!;
  return { ...base, path, slot, ability: abilities[slot]!.name, reason,
    then: path.slice(1, 4).map(i => abilities[i]!.name),
    ...(slot === base.slot ? {} : { games: 0, winRate: null }) };
}
