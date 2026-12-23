import type { ModAdvice, ModCard, ModInput } from './core';
import type { ModSettings } from './settings';
import { BROKER_ACTIVE_SLOTS, BROKER_ITEMS } from './broker';
import { APP_CATALOG } from '../app/catalog';
import { CONTEXT_CATALOG } from '../shared/context-catalog';
import { buildPlan, type BuildPlanInput } from '../screen/build-plan';
import { absorbedComponents } from '../screen/item-bundles';
import { isImbueItem } from '../screen/imbue-advice';

// Panorama scripts can have separate JS contexts. Keep this state on the shared window only.
// It must never enter SbcStore's persisted settings or the update request.
interface Panel {
  GetParent(): Panel | null;
  GetAttributeString(key: string, fallback: string): string;
  SetAttributeString(key: string, value: string): void;
}
interface Entry {
  stage: string; roll: number | null; cards: string[]; offers: string[]; recommended: string;
  reason: string; alternative: string; warning: string; selected: string | null;
  direction: string; threats: string[]; owned: string[];
}
interface Review {
  hero: string | null; complete: boolean; round: number | null; entries: Entry[];
  plan: Pick<ModAdvice['buildPlan'], 'direction' | 'strengths' | 'needs' | 'targets' | 'threats'>;
  imbues: string[]; abilities: string[]; slots: Record<string, number>;
}
const attribute = 'SbcMatchReview';
const slotAttribute = 'SbcImbueSlots';
const pending = new WeakMap<Panel, BuildPlanInput>();
const items = new Map(APP_CATALOG.items.map(i => [i.name, i.id]));
const ids = (names: string[]) => names.flatMap(name => items.get(name) ?? []);
const imbues = new Set(APP_CATALOG.items.filter(item => isImbueItem(item.id)).map(item => item.name));

function top(panel: Panel) {
  for (let n = 0; n < 40; n++) {
    const parent = panel.GetParent();
    if (!parent || parent === panel) break;
    panel = parent;
  }
  return panel;
}
function save(panel: Panel, review: Review | null) {
  try {
    const window = top(panel);
    window.SetAttributeString(attribute, review ? JSON.stringify(review) : '');
    window.SetAttributeString(slotAttribute, review ? JSON.stringify(review.slots) : '');
  } catch { /* window retired */ }
}
export function matchReview(panel: Panel): Review | null {
  try { return JSON.parse(top(panel).GetAttributeString(attribute, '') || 'null'); } catch { return null; }
}

export function recordDraft(panel: Panel, input: ModInput, advice: ModAdvice, stage: string, settings: ModSettings) {
  if (!settings.enabled || input.cards.length !== 3 || !advice.hero) return;
  const old = matchReview(panel);
  // An earlier round means a new match: a reloaded HUD can miss the end of the last one.
  const restarted = old?.round != null && input.round != null && input.round < old.round;
  const current = old && !old.complete && old.hero === advice.hero && !restarted ? old : null;
  const entries = settings.matchReview ? current?.entries ?? [] : [];
  const { direction, strengths, needs, targets, threats } = advice.buildPlan;
  const heroId = APP_CATALOG.heroes.find(hero => hero.name === advice.hero)?.id;
  // The Broker's own active items use some of the five slots.
  const brokerActives = input.maxActiveItems === BROKER_ACTIVE_SLOTS
    ? new Set(BROKER_ITEMS.filter(item => item.active && input.ownedItemNames?.includes(item.name)).map(item => item.name)).size : 0;
  pending.set(panel, {
    heroId: heroId ?? null, ownedItemIds: ids(advice.owned), enemyItemIds: ids(advice.enemyItems), allyItemIds: ids(advice.allyItems),
    enemyHeroIds: APP_CATALOG.heroes.filter(h => advice.enemies.includes(h.name)).map(h => h.id),
    allyHeroIds: APP_CATALOG.heroes.filter(h => advice.allies.includes(h.name)).map(h => h.id),
    enemyBuildSummary: input.enemyBuildSummary, allyBuildSummary: input.allyBuildSummary,
    round: input.round ?? null, choice: input.choice ?? null, maxActiveItems: input.maxActiveItems === undefined ? undefined : input.maxActiveItems - brokerActives,
  });
  const abilities = current?.abilities ?? CONTEXT_CATALOG.abilities.filter(a => a.heroId === heroId)
    .sort((a, b) => a.slot - b.slot).map(a => a.name);
  const review: Review = { hero: advice.hero, complete: false, round: input.round ?? current?.round ?? null, entries, slots: current?.slots ?? {},
    plan: { direction, strengths, needs, targets, threats }, abilities, imbues: advice.owned.filter(name => imbues.has(name)) };
  if (settings.matchReview) {
    const last = entries[entries.length - 1];
    const cards = advice.cards.map(c => c.name);
    const offers = advice.cards.map(c => {
      const main = (c.main?.enhanced ? 'Enhanced ' : '') + c.name;
      return [main, ...c.bonuses.map(b => b ? (b.enhanced ? 'Enhanced ' : '') + b.name : '?')].join(' + ');
    });
    const same = last && last.cards.join('|') === cards.join('|');
    // Choice labels, reroll counts and recycled card panels can change on different frames.
    const roll = input.rerolls ?? null;
    const spent = last && last.stage === stage && last.roll !== null && roll !== null && roll < last.roll;
    if (same && (last.selected || spent)) return;
    if (last && !last.selected && (last.stage === stage || same)) {
      if (spent) {
        last.selected = 'Re-rolled';
      } else {
        // Replace incomplete, hover and tooltip reads for this offer.
        entries.pop();
      }
    }
    const pick = advice.pick === null ? '' : cards[advice.pick];
    entries.push({ stage, roll, cards, offers, selected: null, direction, threats, owned: advice.owned,
      recommended: advice.reroll && settings.showReroll ? 'Re-roll' : pick || 'Undecided',
      alternative: advice.reroll && settings.showReroll ? pick : cards[advice.alternativePosition ?? -1] ?? '',
      reason: advice.reroll && settings.showReroll ? advice.rerollReason : advice.decisiveReason,
      warning: advice.caveat || (advice.decision === 'incomplete' ? 'Incomplete read' : '') });
    if (entries.length > 40) entries.shift();
  }
  save(panel, review);
}
export function recordChoice(panel: Panel, card: ModCard) {
  const review = matchReview(panel);
  if (!review || review.complete) return;
  const last = review.entries[review.entries.length - 1];
  const names = [card.name, ...(card.bonusNames ?? []).filter(Boolean)];
  if (last && !last.selected && last.cards.includes(card.name)) last.selected = names.join(' + ');
  // Refresh immediately, including the final choice when no further draft will run.
  const context = pending.get(panel);
  if (context) {
    pending.delete(panel);
    const owned = new Set(context.ownedItemIds);
    for (const id of ids(names)) {
      for (const component of absorbedComponents(id, [...owned])) owned.delete(component);
      owned.add(id);
    }
    const { direction, strengths, needs, targets } = buildPlan({ ...context, ownedItemIds: [...owned] });
    review.plan = { ...review.plan, direction, strengths, needs, targets };
    review.imbues = [...imbues].filter(name => owned.has(items.get(name)!));
    for (const name of Object.keys(review.slots)) if (!review.imbues.includes(name)) delete review.slots[name];
  }
  save(panel, review);
}
export function finishReview(panel: Panel) {
  pending.delete(panel);
  const review = matchReview(panel);
  if (!review || review.complete) return;
  save(panel, review.entries.length ? { ...review, slots: {}, complete: true } : null);
}
export function clearHistory(panel: Panel) {
  const review = matchReview(panel);
  if (review?.entries.length) save(panel, review.complete ? null : { ...review, entries: [] });
}
export function confirmedImbues(panel: Panel) {
  try { return JSON.parse(top(panel).GetAttributeString(slotAttribute, '') || '{}'); } catch { return {}; }
}
export function confirmImbue(panel: Panel, name: string, slot: number) {
  const review = matchReview(panel);
  if (!review || review.complete || !review.imbues.includes(name)) return;
  if (slot === -1) delete review.slots[name];
  else if (Number.isInteger(slot) && review.abilities[slot]) review.slots[name] = slot;
  save(panel, review);
}
