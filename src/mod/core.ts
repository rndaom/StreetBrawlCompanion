import { itemDetails } from './card-details';
import { APP_CATALOG } from '../app/catalog';
import { evaluateScreenOffers, resetDraftMemory, type TeamBuildSummary, type StreetBrawlAdvice } from '../screen/screen-advice';
import type { ScreenOffer } from '../shared/screen-reading';
import { abilityPlan, type PrecomputedAbilityState } from '../screen/ability-plan';
import { buildPlan, type BuildPlan } from '../screen/build-plan';
import { adaptAbilityPlan } from '../screen/adaptive-abilities';
export * from './match-review';
import { absorbedComponents } from '../screen/item-bundles';
import { streetBrawlData } from '../screen/street-brawl-data';
import { CONTEXT_CATALOG } from '../shared/context-catalog';
import type { ShownPick } from '../screen/pick-hold';
import { BROKER_ACTIVE_SLOTS, BROKER_ITEMS, brokerAdvice, type BrokerItem } from './broker';
import { DEFAULT_MOD_SETTINGS, normalizeModSettings, type ModSettings } from './settings';

export { DEFAULT_MOD_SETTINGS, normalizeModSettings, type ModSettings };

/**
 * Pick & ability upgrade advice for the in-game mod (mod/src/sbc_draft.js).
 * The mod reads the match from Deadlock's Panorama panels and hands it over as plain values;
 * this maps them onto the catalog and runs the advisor with full ICU safety (no Intl / locale calls).
 */
export interface ModCard {
  /** The card's item name as the game shows it. */
  name: string;
  enhanced?: boolean; legendary?: boolean; rare?: boolean;
  /** The card carries a free bonus item (which one is not read unless passed in bonusNames). */
  bonus?: boolean;
  /** One entry per visible bonus slot. Empty while the icon is unresolved. */
  bonusNames?: readonly string[];
  bonusEnhanced?: readonly boolean[];
}
export interface ModInput {
  /** Left, middle, right. */
  cards: ModCard[];
  /** The game's numeric hero id (the top bar's hero badge). */
  heroId: number | string | null;
  enemySeats?: readonly {
    heroId: string | number; itemNames: string[]; newItems: string[];
    weaponItems?: number; spiritItems?: number; vitalityItems?: number;
  }[];
  /** Zero-based slots confirmed by the player in the Match tab. */
  imbuedSlots?: Record<string, number>;
  enemyHeroIds?: readonly (number | string)[];
  allyHeroIds?: readonly (number | string)[];
  /** The game's numeric item ids of the items you own (when available). */
  ownedItemIds?: readonly (number | string)[];
  /** Items you own, by display name (from draft tracking + active/passive HUD rows). */
  ownedItemNames?: readonly string[];
  /** Enemy items observed via purchase feed or tooltips (numeric ids or display names). */
  enemyItemIds?: readonly (number | string)[];
  enemyItemNames?: readonly string[];
  /** Allied items observed via purchase feed or tooltips (numeric ids or display names). */
  allyItemIds?: readonly (number | string)[];
  allyItemNames?: readonly string[];
  /** Aggregate category counts & live resists observed for enemies/allies from top-bar panels. */
  enemyBuildSummary?: TeamBuildSummary | null;
  allyBuildSummary?: TeamBuildSummary | null;
  round?: number | null; choice?: number | null; rerolls?: number | null;
  draftAbilityChart?: boolean;
  /** Upgrade tiers (0-3) you have on abilities 1-4, when the mod could read them. */
  abilityRanks?: readonly (number | null)[] | null;
  /** Live unspent ability points read from #APContainer, if available. */
  abilityPoints?: number | null;
  /** Max active items (with a button to press) the player wants to own, 0-4 (4 = no limit), or 5 while the Broker's extra slot is there. */
  maxActiveItems?: number;
  /** When false, skip pick-hold stability against the previous call (useful for stateless tests). */
  holdPick?: boolean;
}
/** An item or ability to draw: its name, colour group and the game's own icon. */
export interface ModIcon { name: string; category: string; icon: string | null }
export interface ModAbility {
  name: string; icon: string | null;
  /** Tiers you already have (0 when the levels were not read). */
  rank: number;
  /** For tiers 1-3: the step (1-12) at which the suggested order takes it. */
  steps: number[];
}
export interface ModAbilityStep {
  slot: number; name: string; tier: number; cost: number;
}
export interface ModAbilityNext {
  slot: number; name: string; tier: number; cost: number; reason: string;
  /** Subsequent recommended ability names after this upgrade. */
  then: string[];
  /** All immediately affordable planned steps in order when you have enough AP for multiple upgrades. */
  spendNow: ModAbilityStep[];
  /** True when live AP is known and >= cost. */
  canAfford: boolean;
  /** How many more AP are needed (0 if affordable or AP unread). */
  needMoreAp: number;
}
export interface ModAbilityAdvice {
  abilities: ModAbility[];
  /** False when the levels were not read: the order then starts from nothing. */
  ranksRead: boolean;
  /** How many upgrades you have; the next one is step `done + 1`. */
  done: number;
  /** Live unspent ability points, when read. */
  abilityPoints: number | null;
  /** The next upgrade, as ability slot (0-3), with its tier, AP cost, affordability, and reason. */
  next: ModAbilityNext | null;
}
export interface ModCardAdvice {
  position: number; name: string;
  /** False when the catalogue does not know the card (a new item, or a name in another language). */
  known: boolean;
  /** Composite score relative to the tier average, absent without hero data. */
  edge: number | null; percentile: number | null;
  reasons: string[];
  main: ReturnType<typeof itemDetails> | null;
  bonuses: ((ReturnType<typeof itemDetails> & { edge: number | null }) | null)[];
  bonusEdge: number | null;
  absorbs: string[];
}
export interface ModAdvice extends Pick<StreetBrawlAdvice, 'confidence' | 'decision' | 'decisiveReason' |
  'alternativePosition' | 'rerollChance' | 'bonusImpact'> {
  buildPlan: BuildPlan;
  /** Zero-based position of the card to take, or null when no card could be judged. */
  pick: number | null;
  /** True when the best card only narrowly leads the runner-up ("Lean"). */
  closeCall: boolean;
  title: string; reasons: string[]; caveat: string | null; imbue: string | null;
  reroll: boolean; rerollReason: string;
  /** Top unoffered high-value items in this draft's tier worth rolling toward. */
  rerollTargets: string[];
  cards: ModCardAdvice[];
  hero: string | null; enemies: string[]; allies: string[];
  owned: string[]; enemyItems: string[]; allyItems: string[];
  /** The pick's colour group (weapon, vitality, spirit), and the owned items with their icons. */
  pickCategory: string | null; build: ModIcon[];
  abilityAdvice: ModAbilityAdvice | null;
  /** Numeric ids or item names the catalogue does not know. */
  unknownOwned: string[];
  catalogClient: string;
  /** Set for an offer of the holiday Broker; `edge` is then win-rate points against the same tier's other items. */
  broker?: true;
}

const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '');
const ITEMS_BY_NAME = new Map(APP_CATALOG.items.map(item => [key(item.name), item]));
const ITEMS_BY_ID = new Map(APP_CATALOG.items.map(item => [item.id, item]));
const ITEMS_BY_NUMBER = new Map(APP_CATALOG.items.map(item => [String(item.numericId), item]));
const ITEMS_BY_ICON = new Map(APP_CATALOG.items.map(item => [gameIcon(item.imageUrl), item]));
// Holiday items are looked up apart, so nothing built on the catalogue maps above can score or offer one.
const BROKER_BY_KEY = new Map<string, BrokerItem>();
// Some never-offered variants share a name or picture with an offered item, which then wins.
for (const item of [...BROKER_ITEMS].sort((a, b) => Number(a.offered) - Number(b.offered))) {
  for (const id of [key(item.name), item.id, String(item.numericId), gameIcon(item.imageUrl)]) if (id) BROKER_BY_KEY.set(id, item);
}
const HEROES_BY_NUMBER = new Map(APP_CATALOG.heroes.map(hero => [String(hero.numericId), hero]));
const HEROES_BY_ID = new Map(APP_CATALOG.heroes.map(hero => [hero.id, hero]));

function whole(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * The game's own image for a catalogue picture: both name them alike (".../images/items/weapon/heroic_aura.png" is
 * the game's "panorama/images/items/weapon/heroic_aura_psd.vtex"; ability pictures sit under "hud/").
 */
function gameIcon(imageUrl: string | undefined, folder = ''): string | null {
  const path = imageUrl?.split('/images/')[1]?.replace(/\.(png|webp)$/, '');
  return path ? `s2r://panorama/images/${folder}${path}_psd.vtex` : null;
}

const ABILITIES_BY_HERO = new Map<string, { heroId: string; slot: number; name: string; imageUrl?: string }[]>();
for (const ability of CONTEXT_CATALOG.abilities as unknown as { heroId: string; slot: number; name: string; imageUrl?: string }[]) {
  let list = ABILITIES_BY_HERO.get(ability.heroId);
  if (!list) { list = []; ABILITIES_BY_HERO.set(ability.heroId, list); }
  list.push(ability);
}
for (const list of ABILITIES_BY_HERO.values()) list.sort((a, b) => a.slot - b.slot);

/** Unpack compact precomputed ability-state table (<=255 states/hero, 100% of match coverage) on first use. */
function unpackOrders(heroId: string): void {
  const hero = streetBrawlData().heroes[heroId] as {
    abilityOrders?: unknown;
    abilityOrdersPacked?: string;
    abilityTablePacked?: string;
    usualPos?: number[];
    abilityTable?: PrecomputedAbilityState;
  } | undefined;
  if (!hero) return;
  if (typeof hero.abilityTablePacked === 'string') {
    const states: PrecomputedAbilityState['states'] = {};
    for (const entry of hero.abilityTablePacked.split('|')) {
      if (!entry) continue;
      const parts = entry.split(':');
      const keyStr = parts[0]!;
      const rec: PrecomputedAbilityState['states'][string] = {
        slot: Number(parts[1]), wins: Number(parts[2]), matches: Number(parts[3]),
      };
      if (parts.length >= 7) {
        rec.popSlot = Number(parts[4]);
        rec.popWins = Number(parts[5]);
        rec.popMatches = Number(parts[6]);
      }
      rec.peers = Number(parts[parts.length >= 7 ? 7 : 4]) || 0;
      states[keyStr] = rec;
    }
    hero.abilityTable = { states, usualPos: hero.usualPos ?? new Array(12).fill(99), hasData: hero.abilityTablePacked.length > 0 || (hero.usualPos ?? []).some(v => v < 99) };
    delete hero.abilityTablePacked;
    delete hero.usualPos;
    return;
  }
  if (typeof hero.abilityOrdersPacked === 'string') {
    hero.abilityOrders = hero.abilityOrdersPacked.split('|').filter(Boolean).map(row => {
      const [order, wins, matches] = row.split(':');
      return { order: order!, wins: Number(wins), matches: Number(matches) };
    });
    delete hero.abilityOrdersPacked;
  }
}

function brokerItem(raw: string): BrokerItem | undefined {
  return BROKER_BY_KEY.get(raw) ?? BROKER_BY_KEY.get(key(raw));
}

/** Resolve an item by exact catalog id, numeric id, or English display name. Holiday items carry `broker`. */
export function resolveItem(nameOrId: string | number | null | undefined): { id: string; name: string; category: string; icon: string | null; broker?: true } | null {
  if (nameOrId === null || nameOrId === undefined) return null;
  const raw = String(nameOrId).trim();
  if (!raw || raw === '0') return null;
  const path = raw.match(/(?:^|\/)(items\/(?:weapon|spirit|vitality|brawl|seasonal\/christmas)\/[a-z0-9_]+?)(?:_psd\.vtex(?:_c)?|\.png|\.psd)$/i);
  const icon = path && `s2r://panorama/images/${path[1]!.toLowerCase()}_psd.vtex`;
  const item = icon ? ITEMS_BY_ICON.get(icon)
    : ITEMS_BY_ID.get(raw) ?? ITEMS_BY_NUMBER.get(raw) ?? ITEMS_BY_NAME.get(key(raw));
  if (item) return { id: item.id, name: item.name, category: item.category, icon: gameIcon(item.imageUrl) };
  const holiday = icon ? BROKER_BY_KEY.get(icon) : brokerItem(raw);
  return holiday ? { id: holiday.id, name: holiday.name, category: holiday.category, icon: gameIcon(holiday.imageUrl), broker: true } : null;
}

/** Lower-tier icons for manually identifying a bonus the HUD could not name. */
export function bonusOptions(category: string, mainId: string) {
  const tier = ITEMS_BY_ID.get(mainId)?.tier ?? 5;
  return APP_CATALOG.items.filter(item => item.category === category && item.tier && item.tier < tier)
    .sort((a, b) => a.tier! - b.tier!).map(item => ({ name: item.name, icon: gameIcon(item.imageUrl) }));
}

/** Resolve a hero by numeric id (HeroBadge.heroid) or catalog id (`hero_bebop`). */
function resolveHero(heroId: string | number | null | undefined) {
  if (heroId === null || heroId === undefined) return null;
  const raw = String(heroId).trim();
  if (!raw) return null;
  return HEROES_BY_NUMBER.get(raw) ?? HEROES_BY_ID.get(raw) ?? null;
}

/**
 * Display names of owned items that buying `cardName` absorbs as upgrade components.
 * Lets the HUD's item tracker automatically remove absorbed components on purchase.
 */
export function absorbedNames(cardName: string, ownedNames: readonly string[]): string[] {
  const card = ITEMS_BY_NAME.get(key(cardName));
  if (!card) return [];
  const ownedIds = ownedNames.map(n => ITEMS_BY_NAME.get(key(n))?.id).filter((id): id is string => !!id);
  return absorbedComponents(card.id, ownedIds).map(id => ITEMS_BY_ID.get(id)?.name).filter((n): n is string => !!n);
}

const ABILITY_TIER_COSTS = [1, 2, 5] as const;

/** Fallback upgrade path for a brand-new hero with no Street Brawl ability-order statistics yet. */
function fallbackAbilityPath(mine: { name: string }[], ranks: number[]): number[] {
  const cur = [...ranks];
  const path: number[] = [];
  // Prefer cheaper tiers (1 -> 2 -> 5 AP) across all 4 slots so new heroes always get sensible Tab/AP guidance.
  for (let tier = 0; tier < 3; tier++) {
    for (let slot = 0; slot < mine.length; slot++) {
      while (cur[slot]! <= tier) {
        cur[slot]!++;
        path.push(slot);
      }
    }
  }
  return path;
}

/** The suggested upgrade order for the rest of the match, from the levels you have (or from none). */
export function abilityAdvice(
  heroIdOrNumber: string | number | null,
  input?: readonly (number | null)[] | null,
  abilityPoints?: number | null,
  context?: Partial<ModInput>,
): ModAbilityAdvice | null {
  const hero = resolveHero(heroIdOrNumber);
  if (!hero) return null;
  const heroId = hero.id;
  unpackOrders(heroId);
  const mine = ABILITIES_BY_HERO.get(heroId);
  if (!mine || mine.length !== 4) return null;
  const read = !!input && input.length === 4 && input.every(rank => typeof rank === 'number' && Number.isInteger(rank) && rank >= 0 && rank <= 3);
  const ranks = read ? input as number[] : [0, 0, 0, 0];
  const done = ranks.reduce((sum, rank) => sum + rank, 0);
  const base = abilityPlan(heroId, ranks);
  const plan = base && read && context ? adaptAbilityPlan(heroId, ranks, base, {
    owned: resolveItemList(context.ownedItemIds, context.ownedItemNames, true).resolved,
    enemyItems: resolveItemList(context.enemyItemIds, context.enemyItemNames).resolved,
    enemies: (context.enemyHeroIds ?? []).map(resolveHero).filter(h => h !== null),
    imbuedSlots: context.imbuedSlots ?? {},
  }) : base;
  const path = plan?.path ?? (done < 12 ? fallbackAbilityPath(mine, ranks) : []);
  const steps = mine.map(() => [0, 0, 0]);
  const reached = [...ranks];
  path.forEach((slot, index) => { const tier = reached[slot]!++; if (tier < 3) steps[slot]![tier] = done + index + 1; });
  const ap = whole(abilityPoints);
  let next: ModAbilityNext | null = null;
  if (path.length > 0) {
    const firstSlot = plan ? plan.slot : path[0]!;
    const firstTier = plan ? plan.tier : ranks[firstSlot]! + 1;
    const firstCost = plan ? plan.cost : ABILITY_TIER_COSTS[firstTier - 1]!;
    const firstName = plan ? plan.ability : mine[firstSlot]!.name;
    const firstReason = plan ? plan.reason : 'Fallback order (no Street Brawl ability stats for this hero yet).';
    // Build the full immediately affordable spend chain when holding multiple AP (e.g. 6 AP -> T1, T2, T2).
    const spendNow: ModAbilityStep[] = [];
    if (ap !== null && ap > 0) {
      let rem = ap;
      const sim = [...ranks];
      for (const slot of path) {
        const t = sim[slot]! + 1;
        if (t > 3) continue;
        const cost = ABILITY_TIER_COSTS[t - 1]!;
        if (cost > rem) break;
        rem -= cost;
        sim[slot] = t;
        spendNow.push({ slot, name: mine[slot]!.name, tier: t, cost });
      }
    }
    const thenNames = plan ? plan.then : path.slice(1, 3).map(slot => mine[slot]!.name);
    next = {
      slot: firstSlot, name: firstName, tier: firstTier, cost: firstCost, reason: firstReason,
      then: thenNames, spendNow,
      canAfford: ap !== null && ap >= firstCost,
      needMoreAp: ap !== null && ap < firstCost ? firstCost - ap : 0,
    };
  }
  return {
    abilities: mine.map((ability, slot) => ({ name: ability.name, icon: gameIcon(ability.imageUrl, 'hud/'), rank: ranks[slot]!, steps: steps[slot]! })),
    ranksRead: read, done, abilityPoints: ap, next,
  };
}

let lastShownPick: ShownPick | null = null;
let lastHeroId: string | null = null;

/** Reset cross-draft memory when starting a new match or hero. */
export function resetMatch(): void {
  lastShownPick = null;
  lastHeroId = null;
  resetDraftMemory();
}

function resolveItemList(ids?: readonly (number | string)[], names?: readonly string[], dedupe = false) {
  const resolved: typeof APP_CATALOG.items[number][] = [];
  const unknown: string[] = [];
  const broker = new Set<BrokerItem>();
  const seen = new Set<string>();
  const push = (item: typeof APP_CATALOG.items[number] | undefined, raw: string) => {
    if (!item) {
      const holiday = brokerItem(raw);
      if (holiday) broker.add(holiday); else unknown.push(raw);
      return;
    }
    if (dedupe && seen.has(item.id)) return;
    seen.add(item.id);
    resolved.push(item);
  };
  for (const id of ids ?? []) {
    const raw = String(id).trim();
    if (!raw || raw === '0') continue;
    push(ITEMS_BY_NUMBER.get(raw) ?? ITEMS_BY_ID.get(raw), raw);
  }
  for (const name of names ?? []) {
    const raw = String(name).trim();
    if (!raw) continue;
    push(ITEMS_BY_NAME.get(key(raw)), raw);
  }
  return { resolved, unknown, broker: [...broker] };
}

/** 0-4 from the settings, 5 with the Broker's extra slot; anything else is no limit. */
function activeLimit(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= BROKER_ACTIVE_SLOTS ? value : undefined;
}

/** Advice for a Broker offer. Reads and writes none of the normal draft's memory. */
export function adviseBroker(input: ModInput): ModAdvice {
  const hero = resolveHero(input.heroId);
  const owned = resolveItemList(input.ownedItemIds, input.ownedItemNames, true);
  const facts = streetBrawlData().items;
  const actives = owned.resolved.filter(item => facts[item.id]?.active === true).length + owned.broker.filter(item => item.active).length;
  return {
    ...brokerAdvice(input.cards.map(({ name }) => ({ name, item: brokerItem(name) ?? null })), hero, actives, activeLimit(input.maxActiveItems)),
    broker: true, buildPlan: { direction: '', strengths: [], needs: [], targets: [], threats: [], priorities: [] },
    rerollChance: null, bonusImpact: 'none', imbue: null, reroll: false, rerollReason: '', rerollTargets: [],
    hero: hero?.name ?? null, enemies: [], allies: [],
    owned: owned.resolved.map(item => item.name), enemyItems: [], allyItems: [],
    build: owned.resolved.map(item => ({ name: item.name, category: item.category, icon: gameIcon(item.imageUrl) })),
    abilityAdvice: input.draftAbilityChart === false ? null : abilityAdvice(hero?.id ?? null, input.abilityRanks, input.abilityPoints, input),
    unknownOwned: owned.unknown, catalogClient: APP_CATALOG.clientVersion,
  };
}

export function advise(input: ModInput): ModAdvice {
  const hero = resolveHero(input.heroId);
  if ((hero?.id ?? null) !== lastHeroId) {
    lastShownPick = null;
    lastHeroId = hero?.id ?? null;
    resetDraftMemory();
  }
  const enemies = (input.enemyHeroIds ?? []).map(id => resolveHero(id)).filter((found): found is NonNullable<typeof found> => found !== null);
  const allies = (input.allyHeroIds ?? []).map(id => resolveHero(id)).filter((found): found is NonNullable<typeof found> => found !== null);
  const ownedRes = resolveItemList(input.ownedItemIds, input.ownedItemNames, true);
  // Keep duplicates across enemy/ally seats so multiple teammates carrying healing or spirit items all count.
  const enemyItemRes = resolveItemList(input.enemyItemIds, input.enemyItemNames, false);
  const allyItemRes = resolveItemList(input.allyItemIds, input.allyItemNames, false);
  const ownedIds = ownedRes.resolved.map(item => item.id);

  const cards = input.cards.slice(0, 3).map((card, position) => {
    const item = ITEMS_BY_NAME.get(key(card.name)) ?? null;
    const bonusNames = card.bonusNames?.length ? card.bonusNames.slice(0, 2) : card.bonus ? [''] : [];
    const bonuses = bonusNames.map((raw, i) => {
      const bonus = resolveItem(raw);
      return bonus && !bonus.broker ? itemDetails(bonus.id, bonus.name, !!card.bonusEnhanced?.[i], hero?.id ?? null) : null;
    });
    const absorbsIds = item ? absorbedComponents(item.id, ownedIds) : [];
    return { card, position, item, bonuses, absorbsIds };
  });
  const offers: ScreenOffer[] = cards.filter(entry => entry.item !== null).map(({ card, position, item, bonuses, absorbsIds }) => {
    const known = bonuses.filter(bonus => bonus !== null);
    const unreadBonuses = bonuses.length - known.length;
    return {
      position, itemId: item!.id, name: item!.name,
      bonusIds: known.length || !unreadBonuses ? known.map(bonus => bonus.id) : null,
      bonusEnhanced: known.map(bonus => bonus.enhanced), unreadBonuses, bonusExpected: bonuses.length > 0,
      ...(absorbsIds.length ? { absorbsIds } : {}),
      variant: card.enhanced ? 'enhanced' : item!.tier === 5 || card.legendary ? 'legendary' : 'base',
      variantRead: !card.legendary || item!.tier === 5,
      rare: card.rare === true || item!.tier === 5, confidence: 1, warning: null,
    };
  });

  const maxActive = activeLimit(input.maxActiveItems);
  const context = {
    heroId: hero?.id ?? null, round: whole(input.round), choice: whole(input.choice), rerolls: whole(input.rerolls),
    enemyHeroIds: enemies.map(enemy => enemy.id),
    allyHeroIds: allies.map(ally => ally.id),
    ownedItemIds: ownedIds,
    enemyItemIds: enemyItemRes.resolved.map(item => item.id),
    allyItemIds: allyItemRes.resolved.map(item => item.id),
    enemyBuildSummary: input.enemyBuildSummary ?? null,
    allyBuildSummary: input.allyBuildSummary ?? null,
    ...(maxActive !== undefined ? { maxActiveItems: maxActive } : {}),
  };
  const plan = buildPlan({ ...context, offeredItemIds: offers.map(o => o.itemId),
    // The Broker's own active items use some of the five slots.
    ...(maxActive === BROKER_ACTIVE_SLOTS ? { maxActiveItems: maxActive - ownedRes.broker.filter(item => item.active).length } : {}),
    enemyPlayers: (input.enemySeats ?? []).flatMap(seat => {
      const enemy = resolveHero(seat.heroId);
      return enemy ? [{
        heroId: enemy.id, itemIds: resolveItemList([], seat.itemNames, true).resolved.map(i => i.id),
        newItemIds: resolveItemList([], seat.newItems, true).resolved.map(i => i.id),
        weaponItems: seat.weaponItems, spiritItems: seat.spiritItems, vitalityItems: seat.vitalityItems,
      }] : [];
    }),
  });
  const advice = evaluateScreenOffers(offers, APP_CATALOG, {
    ...context, buildPlan: plan, incompleteCards: offers.length !== cards.length,
    ...(input.holdPick === true && lastShownPick ? { shownPick: lastShownPick } : {}),
  });

  if (input.holdPick === true && advice && advice.preferredPosition !== null) {
    lastShownPick = { position: advice.preferredPosition, offers };
  } else if (!offers.length) {
    lastShownPick = null;
  }

  const ranked = new Map((advice?.ranked ?? []).map(entry => [entry.position, entry]));
  return {
    buildPlan: plan, confidence: advice?.confidence ?? 'unknown', decision: advice?.decision ?? 'incomplete',
    decisiveReason: advice?.decisiveReason ?? 'No readable cards.', alternativePosition: advice?.alternativePosition ?? null,
    rerollChance: advice?.rerollChance ?? null, bonusImpact: advice?.bonusImpact ?? 'none',
    pick: advice?.preferredPosition ?? null,
    closeCall: advice?.closeCall === true,
    title: advice?.title ?? 'No card could be judged',
    reasons: advice?.reasons ?? [], caveat: advice?.caveat ?? null, imbue: advice?.imbue ?? null,
    reroll: advice?.rerollSuggested === true, rerollReason: advice?.rerollReason ?? '',
    rerollTargets: advice?.rerollTargets ?? [],
    cards: cards.map(({ card, position, item, bonuses, absorbsIds }) => {
      const entry = ranked.get(position);
      let knownIndex = 0;
      return {
        position, name: item?.name ?? card.name, known: item !== null,
        main: item ? itemDetails(item.id, item.name, !!card.enhanced, hero?.id ?? null, card.rare) : null,
        bonuses: bonuses.map(bonus => bonus && { ...bonus, edge: entry?.bonusEdges?.[knownIndex++] ?? null }),
        bonusEdge: entry?.bonusEdge ?? null, absorbs: absorbsIds.map(id => ITEMS_BY_ID.get(id)!.name),
        edge: entry?.edge ?? null, percentile: entry?.tierPercentile ?? null, reasons: entry?.reasons ?? [],
      };
    }),
    hero: hero?.name ?? null,
    enemies: enemies.map(enemy => enemy.name),
    allies: allies.map(ally => ally.name),
    owned: ownedRes.resolved.map(item => item.name),
    enemyItems: enemyItemRes.resolved.map(item => item.name),
    allyItems: allyItemRes.resolved.map(item => item.name),
    pickCategory: cards.find(entry => entry.position === advice?.preferredPosition)?.item?.category ?? null,
    build: ownedRes.resolved.map(item => ({ name: item.name, category: item.category, icon: gameIcon(item.imageUrl) })),
    abilityAdvice: input.draftAbilityChart === false ? null : abilityAdvice(hero?.id ?? null, input.abilityRanks, input.abilityPoints, input),
    unknownOwned: ownedRes.unknown,
    catalogClient: APP_CATALOG.clientVersion,
  };
}
export const catalogClient = APP_CATALOG.clientVersion;

declare const __SBC_MOD_VERSION__: string | undefined;
export const modVersion = typeof __SBC_MOD_VERSION__ === 'string' ? __SBC_MOD_VERSION__ : '0.9.0';
