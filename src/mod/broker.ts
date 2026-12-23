import brokerData from '../../data/broker-items.json';
import { grouped } from '../screen/street-brawl-fit';
import type { ModAdvice, ModCardAdvice } from './core';

/** The Broker's holiday items (data/broker-items.json). They never enter the normal draft's catalogue. */
export interface BrokerItem {
  id: string; numericId: string; name: string; category: string; tier: number;
  description: string; stats: string; active: boolean; offered: boolean; imageUrl: string;
}
interface Sample { winRate: number; matches: number; delta: number }
/** By item id, or in the built mod (scripts/build-mod.mjs) [winRate, matches, delta] in item order. */
type Samples = Record<string, Sample> | ([number, number, number] | 0)[];
export interface BrokerResults { heroPriorMatches: number; all: Samples; heroes: Record<string, Samples> }

export const BROKER_ITEMS = brokerData.items as BrokerItem[];
const RESULTS = brokerData.results as unknown as BrokerResults | null;
const ORDER = new Map(BROKER_ITEMS.map((item, index) => [item.id, index]));

/** The weight that already pulls every all-hero delta toward its tier average (scripts/sync-broker-items.mjs). */
const PRIOR_MATCHES = 750;
/** Fewer games than this across all heroes say nothing about an item yet. */
const MIN_MATCHES = 200;
/** The lead over the runner-up, in standard errors, that makes a pick clear: about 9 in 10 that it is really better. */
const CLEAR_LEAD = 1.28;
const STRONG_LEAD = 2;
/** Active slots while the event runs; a lower limit in the settings is the player's own wish. */
export const BROKER_ACTIVE_SLOTS = 5;

function sampleOf(samples: Samples | undefined, id: string): Sample | null {
  if (!Array.isArray(samples)) return samples?.[id] ?? null;
  const row = samples[ORDER.get(id)!];
  return row ? { winRate: row[0], matches: row[1], delta: row[2] } : null;
}

const points = (value: number) => Math.abs(value * 100).toFixed(1);

function standing(delta: number, tier: number, scope: string): string {
  const gap = points(delta);
  return gap === '0.0' ? `Wins as often as the average tier ${tier} Broker item (${scope}).`
    : `Win rate ${gap} points ${delta > 0 ? 'above' : 'below'} the average tier ${tier} Broker item (${scope}).`;
}

export type BrokerAdvice = Pick<ModAdvice, 'pick' | 'closeCall' | 'decision' | 'confidence' | 'decisiveReason' |
  'alternativePosition' | 'title' | 'reasons' | 'caveat' | 'cards' | 'pickCategory'>;

/** Advice for the one to three cards of a Broker offer, ranked by real results against the same tier's other items. */
export function brokerAdvice(
  offer: readonly { name: string; item: BrokerItem | null }[],
  hero: { id: string; name: string } | null,
  activeOwned: number,
  maxActive: number | undefined,
  results: BrokerResults | null = RESULTS,
): BrokerAdvice {
  const entries = offer.slice(0, 3).map(({ name, item }, position) => {
    const all = item && results ? sampleOf(results.all, item.id) : null;
    const own = item && results && hero ? sampleOf(results.heroes[hero.id], item.id) : null;
    const sample = own ?? all;
    const scope = own ? hero!.name : 'all heroes';
    const judged = !!results && !!sample && !!all && all.matches >= MIN_MATCHES;
    // What the smoothing leaves open: the item's all-hero result, plus how far this hero may differ from it.
    const variance = judged ? 0.25 / (all.matches + PRIOR_MATCHES) + (hero ? 0.25 / ((own?.matches ?? 0) + results.heroPriorMatches) : 0) : 0;
    const card: ModCardAdvice = {
      position, name: item?.name ?? name, known: item !== null,
      edge: judged ? sample.delta * 100 : null, percentile: null,
      reasons: judged ? [standing(sample.delta, item!.tier, scope)] : [],
      main: item && {
        id: item.id, name: item.name, variant: `Broker T${item.tier}`, stats: item.stats, enhanced: false, special: true,
        effect: item.description, imbue: null,
        result: sample ? `${Math.round(sample.winRate * 1000) / 10}% wins in ${grouped(sample.matches)} games (${scope})` : '',
      },
      bonuses: [], bonusEdge: null, absorbs: [],
    };
    return { position, item, card, judged, delta: sample?.delta ?? 0, variance };
  });
  const cards = entries.map(entry => entry.card);
  const judged = entries.filter(entry => entry.judged).sort((a, b) => b.delta - a.delta || a.position - b.position);
  const missing = entries.filter(entry => !entry.judged);

  const ownLimit = maxActive !== undefined && maxActive < 4;
  const full = activeOwned >= (ownLimit ? maxActive : BROKER_ACTIVE_SLOTS);
  const fullLine = ownLimit && maxActive === 0 ? 'You want no active items'
    : `You already have ${activeOwned} active item${activeOwned === 1 ? '' : 's'}${ownLimit ? ` (you want at most ${maxActive})` : ''}`;
  const passive = full ? judged.filter(entry => !entry.item!.active) : judged;
  const order = passive.length ? passive : judged;
  const activeOffered = full && entries.some(entry => entry.item?.active);

  const best = order[0], runner = order[1];
  if (!best || (judged.length < 2 && entries.length > 1)) {
    return {
      pick: null, closeCall: false, decision: 'incomplete', confidence: 'unknown', alternativePosition: null, pickCategory: null, cards,
      title: entries.some(entry => entry.item) ? 'Not enough results' : 'No card could be judged',
      decisiveReason: 'Too few results to compare these items. Hover a card for its details.',
      reasons: [], caveat: activeOffered ? `${fullLine}.` : null,
    };
  }
  const lead = runner ? best.delta - runner.delta : 0;
  const errors = runner ? lead / Math.sqrt(best.variance + runner.variance) : 0;
  const clear = errors >= CLEAR_LEAD;
  const reasons = [...best.card.reasons];
  if (runner) {
    reasons.push(clear ? `Leads ${runner.card.name} by ${points(lead)} points.`
      : `Close to ${runner.card.name}: ${points(lead)} points apart, too little to be sure.`);
  }
  reasons.push('Each item has a random downside. Win rates include the average one.');
  const passed = judged.filter(entry => !order.includes(entry));
  const caveat = activeOffered
    ? `${fullLine}${best.item!.active ? '. This is another one.' : passed.length ? `, so ${passed.map(entry => entry.card.name).join(' and ')} ${passed.length > 1 ? 'are' : 'is'} passed over.` : '.'}`
    : missing.length ? `Not compared: ${missing.map(entry => entry.card.name).join(', ')}.` : null;
  const certain = clear && !missing.length;
  return {
    pick: best.position, closeCall: !clear,
    decision: missing.length ? 'incomplete' : full && best.item!.active ? 'situational' : clear ? 'best' : 'lean',
    confidence: certain ? errors >= STRONG_LEAD ? 'high' : 'medium' : 'low',
    decisiveReason: reasons[0]!, alternativePosition: runner?.position ?? null,
    title: best.card.name, reasons, caveat, cards, pickCategory: best.item!.category,
  };
}
