import { APP_CATALOG } from '../app/catalog';
import { CONTEXT_CATALOG } from '../shared/context-catalog';
import { upcomingDraftTiers } from '../shared/draft-tiers';
import { componentsOf } from './item-bundles';
import { pairSynergy } from './item-synergy';
import type { TeamBuildSummary } from './screen-advice';
import { streetBrawlData } from './street-brawl-data';
import { draftPool, WIN_RATE_WEIGHT } from './street-brawl-fit';

export interface BuildPlanInput {
  heroId: string | null;
  ownedItemIds: readonly string[];
  enemyHeroIds: readonly string[];
  allyHeroIds: readonly string[];
  enemyItemIds: readonly string[];
  allyItemIds: readonly string[];
  enemyBuildSummary?: TeamBuildSummary | null;
  allyBuildSummary?: TeamBuildSummary | null;
  enemyPlayers?: readonly {
    heroId: string; itemIds: readonly string[]; newItemIds: readonly string[];
    weaponItems?: number; spiritItems?: number; vitalityItems?: number;
  }[];
  offeredItemIds?: readonly string[];
  round: number | null;
  choice: number | null;
  maxActiveItems?: number;
}

export interface BuildPlan {
  direction: string;
  strengths: string[];
  needs: string[];
  targets: string[];
  threats: string[];
  priorities: { itemId: string; points: number; reason: string }[];
}

const items = new Map(APP_CATALOG.items.map(item => [item.id, item]));
const heroes = new Map(APP_CATALOG.heroes.map(hero => [hero.id, hero.name]));
// Base stat labels survive the Panorama catalog trim. Match positive values so an
// enemy resistance penalty never counts as protection for the wearer.
const effects = new Map(CONTEXT_CATALOG.items.map(({ id, baseStats }) => {
  const bullet = /Bullet Resist [1-9]/.test(baseStats) || id === 'upgrade_deflecting_armor';
  const spirit = /Spirit Resist [1-9]/.test(baseStats);
  return [id, {
    bullet, spirit,
    defense: bullet || spirit || /Bonus Health [1-9]\d{2}|Barrier [1-9]/.test(baseStats),
    mobility: items.get(id)?.tags.includes('mobility') || /(?:^|· )(?:Move Speed|Sprint Speed|Stamina|Teleport Range|Bonus Fly Speed) [1-9]/.test(baseStats),
    cooldown: /Ability Cooldown Reduction [1-9]/.test(baseStats),
    healing: /Lifesteal |Outgoing Healing |Heal (?:Amount|Per|on Melee)|Healing (?:on Ability|[1-9])|Total HP Regen |Health Regen [1-9]/.test(baseStats),
    bulletShred: /Bullet Resist -[1-9]/.test(baseStats) || id === 'upgrade_aprounds',
    spiritShred: /Spirit Resist (?:On Spirit Damage )?-[1-9]/.test(baseStats) || id === 'upgrade_magic_shock',
  }] as const;
}));

/** The broad catalog healing tag also covers items with only out-of-combat regeneration. */
export function hasCombatHealing(itemId: string): boolean { return effects.get(itemId)?.healing ?? false; }

const count = (ids: readonly string[], category: string) => ids.filter(id => items.get(id)?.category === category).length;
const tagged = (tag: string) => (id: string) => items.get(id)?.tags.includes(tag);
const heavy = (n: number, other: number) => n >= 4 && n >= 1.5 * other;

function enemyChanges(players: BuildPlanInput['enemyPlayers']) {
  const changes: string[] = [];
  const trends: string[] = [];
  for (const player of players ?? []) {
    const name = heroes.get(player.heroId);
    if (!name) continue;
    const known = [...new Set(player.itemIds.filter(id => items.has(id)))];
    const added = known.filter(id => player.newItemIds.includes(id));
    const weapon = Math.max(player.weaponItems ?? 0, count(known, 'weapon'));
    const spirit = Math.max(player.spiritItems ?? 0, count(known, 'spirit'));
    if (added.length) {
      const tip = count(added, 'weapon') >= 2 ? ' Consider bullet resist.'
        : count(added, 'spirit') >= 2 ? ' Consider spirit resist.' : '';
      changes.push(`${name} now shows ${added.slice(0, 2).map(id => items.get(id)!.name).join(' and ')}.${tip}`);
    }
    if (weapon >= 3 && weapon >= 1.5 * spirit) trends.push(`${name} has ${weapon} weapon items.`);
    if (spirit >= 3 && spirit >= 1.5 * weapon) trends.push(`${name} has ${spirit} spirit items.`);
    // Keep paired items on the same hero. Cross-team totals cannot establish a combo.
    let bestLift = 0.015, pair = '';
    for (let i = 0; i < known.length; i++) {
      for (let j = 0; j < i; j++) {
        const lift = pairSynergy(known[i]!, known[j]!, streetBrawlData()) ?? 0;
        if (lift > bestLift) {
          bestLift = lift;
          pair = `${name} pairs ${items.get(known[i]!)!.name} with ${items.get(known[j]!)!.name}.`;
        }
      }
    }
    if (pair) trends.push(pair);
  }
  return [...changes, ...trends];
}

export function buildPlan(input: BuildPlanInput): BuildPlan {
  const owned = new Set(input.ownedItemIds.filter(id => items.has(id)));
  const ids = [...owned];
  const weapon = count(ids, 'weapon'), spirit = count(ids, 'spirit'), vitality = count(ids, 'vitality');
  const direction = weapon >= 2 && weapon > Math.max(spirit, vitality) ? 'Weapon'
    : spirit >= 2 && spirit > Math.max(weapon, vitality) ? 'Spirit'
    : vitality >= 2 && vitality > Math.max(weapon, spirit) ? 'Vitality'
    : weapon >= 2 && weapon === spirit ? 'Weapon and spirit' : ids.length < 2 ? 'Open' : 'Mixed';

  const strengths: string[] = [], needs: string[] = [];
  const threats = enemyChanges(input.enemyPlayers);
  const priorities: BuildPlan['priorities'] = [];
  const has = (effect: keyof NonNullable<ReturnType<typeof effects.get>>) => ids.some(id => effects.get(id)?.[effect]);
  const enemy = input.enemyItemIds;
  const summary = input.enemyBuildSummary;
  const guns = Math.max(count(enemy, 'weapon'), summary?.weaponItems ?? 0);
  const spells = Math.max(count(enemy, 'spirit'), summary?.spiritItems ?? 0);
  const healing = enemy.filter(hasCombatHealing).length;
  const allyReduction = input.allyItemIds.filter(tagged('anti-heal')).length;
  const reduction = ids.some(tagged('anti-heal')) || allyReduction > 0;
  if (healing >= 3) {
    threats.push(`Enemies have ${healing} healing or lifesteal items.`);
    if (!reduction) needs.push('Healing reduction');
  }
  if (reduction) strengths.push(allyReduction ? `Allied anti-heal ×${allyReduction}` : 'Healing reduction');
  const bulletRisk = heavy(guns, spells), spiritRisk = heavy(spells, guns);
  if (bulletRisk) threats.push(`Enemies have ${guns} weapon items.${has('bullet') ? '' : ' Prioritize bullet resist.'}`);
  if (spiritRisk) threats.push(`Enemies have ${spells} spirit items.${has('spirit') ? '' : ' Prioritize spirit resist.'}`);
  if (bulletRisk && !has('bullet')) needs.push('Bullet resist');
  if (spiritRisk && !has('spirit')) needs.push('Spirit resist');
  const shred = new Set<string>();
  for (const [kind, resist] of [['bullet', summary?.avgBulletResist], ['spirit', summary?.avgSpiritResist]] as const) {
    if (resist != null && Number.isFinite(resist) && resist >= 30) {
      const mitigation = kind === 'bullet' ? 'bulletShred' : 'spiritShred';
      const pivot = kind === 'bullet' ? 'spirit' : 'weapon';
      const blocked = kind === 'bullet' ? direction === 'Weapon' : direction === 'Spirit';
      if (!has(mitigation)) shred.add(mitigation);
      const otherResist = kind === 'bullet' ? summary?.avgSpiritResist : summary?.avgBulletResist;
      const switchDamage = blocked && !has(mitigation) && otherResist != null && otherResist + 15 <= resist;
      const tip = switchDamage ? ` Consider ${pivot} damage.` : !has(mitigation) ? ' Look for penetration.' : '';
      threats.push(`Enemies average ${Math.round(resist)}% ${kind} resist.${tip}`);
    }
  }

  const lacksDefense = ids.length >= 3 && !has('defense');
  const lacksMobility = ids.length >= 4 && !has('mobility');
  const lacksCooldown = spirit >= 3 && !has('cooldown');
  if (has('defense')) strengths.push('Survivability');
  else if (lacksDefense) needs.push('Survivability');
  if (has('mobility')) strengths.push('Mobility');
  else if (lacksMobility) needs.push('Mobility');
  if (has('cooldown')) strengths.push('Cooldown reduction');
  else if (lacksCooldown) needs.push('Cooldown reduction');
  if (has('healing')) strengths.push('Sustain');

  const data = streetBrawlData();
  const active = (id: string) => data.items[id]?.active === true;
  const limit = input.maxActiveItems ?? 4;
  const slots = limit - ids.filter(active).length;
  const costsSlot = (id: string) => active(id) && !componentsOf(id).some(component => owned.has(component) && active(component));
  const eligible = (id: string) => slots > 0 || !costsSlot(id);
  // Use ordinary tiers for the next two possible choices. No targets after the
  // final pick, or when the round or choice number is unreadable.
  const next = input.round && input.choice ? upcomingDraftTiers(input.round, input.choice).slice(1, 3) : [];
  const offered = new Set(input.offeredItemIds);
  const targets: { id: string; weight: number }[] = [];
  if (input.heroId) {
    for (const tier of new Set(next)) {
      const pool = draftPool(input.heroId, tier, input.enemyHeroIds, { exclude: owned, owned: ids, eligible });
      const candidates = (pool ?? []).filter(card => card.eligible !== false && !offered.has(card.id) && items.has(card.id));
      const relevance = (id: string) => {
        const e = effects.get(id);
        return (healing >= 3 && !reduction && tagged('anti-heal')(id)) || (bulletRisk && !has('bullet') && e?.bullet)
          || (spiritRisk && !has('spirit') && e?.spirit) || (lacksDefense && e?.defense) || (lacksMobility && e?.mobility)
          || (lacksCooldown && e?.cooldown) || (shred.has('bulletShred') && e?.bulletShred)
          || (shred.has('spiritShred') && e?.spiritShred);
      };
      const ranked = candidates.map(card => ({ ...card, value: card.value + (relevance(card.id) ? 1 : 0) }))
        .sort((a, b) => b.value - a.value);
      targets.push(...ranked.slice(0, next.filter(t => t === tier).length));
    }
  }

  // These small tie-breakers supplement the existing enemy counters and owned pairs.
  // A future partner gets discounted by draw weight and must fit beside this card.
  for (const [id, e] of effects) {
    if (owned.has(id) || !eligible(id)) continue;
    let points = 0, reason = '';
    if (lacksDefense && e.defense && !(bulletRisk && e.bullet || spiritRisk && e.spirit)) {
      points = 0.24; reason = 'Adds protection to a build light on defense.';
    } else if (lacksCooldown && e.cooldown) {
      points = 0.18; reason = 'Adds cooldown reduction to your spirit build.';
    } else if (lacksMobility && e.mobility) {
      points = 0.12; reason = 'Adds mobility to your build.';
    }
    for (const target of targets) {
      if (id === target.id || componentsOf(target.id).includes(id) || componentsOf(id).includes(target.id)) continue;
      if (costsSlot(id) && costsSlot(target.id) && slots < 2) continue;
      const lift = pairSynergy(id, target.id, data) ?? 0;
      if (lift < 0.015) continue;
      const credit = Math.min(0.24, Math.round(lift * WIN_RATE_WEIGHT * Math.min(1, 3 * target.weight) * 100) / 100);
      if (credit > points) {
        points = credit;
        reason = `Pairs well with ${items.get(target.id)!.name} if it appears later.`;
      }
    }
    if (points) priorities.push({ itemId: id, points, reason });
  }
  return { direction, strengths, needs, threats, targets: targets.map(target => items.get(target.id)!.name), priorities };
}
