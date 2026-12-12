import { CONTEXT_CATALOG } from '../shared/context-catalog';
import { imbueTarget } from '../screen/imbue-advice';
import { grouped } from '../screen/street-brawl-fit';
import { streetBrawlData } from '../screen/street-brawl-data';

const items = new Map(CONTEXT_CATALOG.items.map(item => [item.id, item]));

// Short enough to keep the trade-off visible alongside the numbers in the draft.
const legendaryEffects: Record<string, string> = {
  upgrade_celestial_guidance: 'Cleanse and heal allies across the map.',
  upgrade_cloak_of_opportunity: 'Block incoming control and gain a barrier and Unstoppable.',
  upgrade_electric_slippers: 'Slide to evade bullets and damage nearby enemies.',
  upgrade_eternal_gift: 'Gain permanent random buffs over time and respawn faster after your next death.',
  upgrade_shivas_bracelet: 'Freeze targets and deal extra damage with the imbued ability.',
  upgrade_eldritch_shot: 'Pierce enemies and cut their damage, healing and speed.',
  upgrade_infinite_rounds: 'Fire without reloading. Some shots pierce and ignore bullet resist.',
  upgrade_patrons_blessing: 'Boost nearby allies’ abilities and heal the group by dealing damage.',
  upgrade_mystical_piano: 'Stun, drain stamina and daze enemies in an area.',
  upgrade_nullification_aura: 'Strip buffs and deny healing and stamina use.',
  upgrade_omnicharge_pendant: 'Add casts to a non-ultimate. Charged abilities get more.',
  upgrade_prism_blast: 'Become invincible while rotating lasers hit nearby enemies.',
  upgrade_runed_gauntlets: 'Heavy melee pierces parry and cuts running cooldowns.',
  upgrade_icarus_wings: 'Stay airborne for more damage, less damage taken and unlimited air movement.',
  upgrade_shadow_strike: 'Spend stamina to vanish, then melee to steal resists.',
  upgrade_shrink_ray: 'Shrink yourself or an ally for speed and tunnel access.',
  upgrade_unstable_concoction: 'Gain Unstoppable and a burst of power, then die and explode. Half respawn time.',
};

export function itemDetails(id: string, name: string, enhanced: boolean, heroId: string | null, rare = false) {
  const item = items.get(id)!;
  const legendary = item.tier === 5;
  const variant = [enhanced && 'Enhanced', legendary ? 'Legendary' : rare && 'Rare', 'T' + item.tier].filter(Boolean).join(' ');
  const stats = enhanced ? item.enhancedStats : item.baseStats;
  const data = streetBrawlData();
  const split = enhanced && data.enhanced?.items[id];
  const hero = heroId && data.heroes[heroId];
  const sample = split || (hero && hero.itemStats[id]) || data.globalItemStats[id];
  const scope = split ? 'Enhanced, all heroes' : hero && hero.itemStats[id] ? hero.name : 'all heroes';
  return {
    id, name, variant, stats, enhanced, special: rare || legendary || enhanced,
    effect: legendaryEffects[id] ?? item.tooltipSections[0]?.text ?? '',
    imbue: imbueTarget(id, heroId),
    result: sample ? `${Math.round(sample.winRate * 1000) / 10}% wins in ${grouped(sample.matches)} games (${scope})` : '',
  };
}
