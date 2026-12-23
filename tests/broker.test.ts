import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { BROKER_ITEMS, brokerAdvice, type BrokerItem, type BrokerResults } from '../src/mod/broker';
import * as core from '../src/mod/core';

const holiday = (name: string) => BROKER_ITEMS.find(item => item.name === name && item.offered)!;
const OFFER = ['Jolly Old Elf', 'Christmas Snare', 'Warm Mittens'];
const [elf, snare, mittens] = OFFER.map(holiday) as [BrokerItem, BrokerItem, BrokerItem];
const bebop = { id: 'hero_bebop', name: 'Bebop' };
const sample = (delta: number, matches: number) => ({ winRate: 0.5 + delta, matches, delta });
const results: BrokerResults = {
  heroPriorMatches: 1300,
  all: { [elf.id]: sample(0.043, 35547), [snare.id]: sample(-0.02, 36000), [mittens.id]: sample(0.01, 22000) },
  heroes: { hero_bebop: { [elf.id]: sample(-0.03, 9000), [snare.id]: sample(0.04, 9000), [mittens.id]: sample(0.001, 9000) } },
};
const offer = (names = OFFER) => names.map(name => ({ name, item: holiday(name) ?? null }));

describe('Broker offers', () => {
  it('ranks by the hero\'s results and shows the item facts', () => {
    const advice = brokerAdvice(offer(), bebop, 0, undefined, results);
    expect(advice).toMatchObject({ pick: 1, alternativePosition: 2, decision: 'best', closeCall: false, title: 'Christmas Snare' });
    expect(advice.decisiveReason).toBe('Win rate 4.0 points above the average tier 3 Broker item (Bebop).');
    expect(advice.cards[1]).toMatchObject({ known: true, edge: 4, percentile: null, main: {
      variant: 'Broker T3', stats: snare.stats, effect: snare.description, result: '54% wins in 9,000 games (Bebop)',
    } });
  });

  it('falls back to all heroes, for a hero without results and for one item without them', () => {
    const others = brokerAdvice(offer(), { id: 'hero_other', name: 'Other' }, 0, undefined, results);
    expect(others).toMatchObject({ pick: 0, decision: 'best' });
    expect(others.cards[0]!.main!.result).toBe('54.3% wins in 35,547 games (all heroes)');
    const partial = { ...results, heroes: { hero_bebop: { [snare.id]: sample(0.04, 9000) } } };
    expect(brokerAdvice(offer(), bebop, 0, undefined, partial).cards.map(card => card.main!.result.match(/\((.*)\)/)![1]))
      .toEqual(['all heroes', 'Bebop', 'all heroes']);
  });

  it('gives the facts and no pick without results', () => {
    const advice = brokerAdvice(offer(), bebop, 0, undefined, null);
    expect(advice).toMatchObject({ pick: null, decision: 'incomplete', confidence: 'unknown', title: 'Not enough results', reasons: [] });
    expect(advice.cards.every(card => card.known && card.edge === null && card.main!.effect && card.main!.result === '')).toBe(true);
  });

  it('makes no clear pick from a gap inside noise or a thin sample', () => {
    const close = { ...results, heroes: {}, all: { ...results.all, [mittens.id]: sample(0.041, 22000) } };
    expect(brokerAdvice(offer(), bebop, 0, undefined, close)).toMatchObject({ pick: 0, decision: 'lean', closeCall: true, confidence: 'low' });
    const thin = { ...results, heroes: {}, all: { [elf.id]: sample(0.2, 12), [snare.id]: sample(0, 9), [mittens.id]: sample(0.01, 15) } };
    expect(brokerAdvice(offer(), null, 0, undefined, thin).pick).toBeNull();
  });

  it('judges the other cards when one is unknown, and handles short offers', () => {
    const cards = [{ name: 'Not A Real Item', item: null }, ...offer().slice(1)];
    expect(brokerAdvice(cards, bebop, 0, undefined, results)).toMatchObject({ pick: 1, decision: 'incomplete', caveat: 'Not compared: Not A Real Item.' });
    expect(brokerAdvice(offer().slice(0, 1), bebop, 0, undefined, results)).toMatchObject({ pick: 0, decision: 'lean', alternativePosition: null });
    expect(brokerAdvice([], bebop, 0, undefined, results)).toMatchObject({ pick: null, cards: [] });
    expect(brokerAdvice([{ name: 'Not A Real Item', item: null }], bebop, 0, undefined, results).title).toBe('No card could be judged');
  });

  it('says so at five active items, or at the player\'s own lower limit, and passes active cards over', () => {
    expect(snare.active).toBe(true);
    expect(brokerAdvice(offer(), bebop, 4, 5, results)).toMatchObject({ pick: 1, caveat: null });
    expect(brokerAdvice(offer(), bebop, 5, 5, results)).toMatchObject({ pick: 2,
      caveat: 'You already have 5 active items, so Christmas Snare is passed over.' });
    expect(brokerAdvice(offer(), bebop, 1, 1, results).caveat).toBe('You already have 1 active item (you want at most 1), so Christmas Snare is passed over.');
    expect(brokerAdvice(offer().slice(1, 2), bebop, 5, 5, results)).toMatchObject({ pick: 0, decision: 'situational',
      caveat: 'You already have 5 active items. This is another one.' });
  });
});

const script = fs.readFileSync('mod/src/sbc_draft.js', 'utf8');

class Panel {
  children: Panel[] = [];
  classes = new Set<string>();
  text = '';
  heroid?: number;
  src?: string;
  constructor(public id: string, public paneltype = 'Panel') {}
  add(id: string, type?: string, text = '') {
    const child = new Panel(id, type);
    child.text = text;
    this.children.push(child);
    return child;
  }
  FindChildTraverse(id: string): Panel | undefined {
    for (const child of this.children) {
      const match = child.id === id ? child : child.FindChildTraverse(id);
      if (match) return match;
    }
  }
  FindChildrenWithClassTraverse(c: string): Panel[] {
    return this.children.flatMap(p => [...(p.BHasClass(c) ? [p] : []), ...p.FindChildrenWithClassTraverse(c)]);
  }
  GetChildCount() { return this.children.length; }
  GetChild(i: number) { return this.children[i]; }
  GetParent() { return null; }
  GetAttributeString(_name: string, fallback: string) { return fallback; }
  AddClass(c: string) { this.classes.add(c); }
  BHasClass(c: string) { return this.classes.has(c); }
  SetHasClass(c: string, on: boolean) { if (on) this.classes.add(c); else this.classes.delete(c); }
  RemoveAndDeleteChildren() { this.children = []; }
}

const FIRST = ['Healbane', 'Opening Rounds', 'Enduring Speed'], SECOND = ['Quicksilver Reload', 'Heroic Aura', 'Restorative Shot'];

function runtime() {
  const root = new Panel('Draft');
  const options = root.add('OptionsContainer');
  for (const id of ['SbcItem', 'SbcAlt', 'SbcReason', 'SbcReasons', 'SbcDetails']) root.add(id);
  const count = root.add('CountLabel', 'Label');
  const bar = root.add('TopBar');
  bar.add('StretBrawlContainer').add('Round', 'Label', 'Round 2');
  const player = (hero: number) => {
    const p = bar.add('', 'CitadelHudTopBarTeam').add('', 'CitadelHudTopBarPlayer');
    p.add('HeroBadge').heroid = hero;
    return p;
  };
  player(13).AddClass('LocalPlayer');
  const mods = player(8).add('PlayerModsContainer');
  mods.add('', 'CitadelModIcon').AddClass('isWeapon');
  const actives = root.add('ActiveAbilitiesMenu');
  root.add('CitadelHudHeroShop').add('RecentPurchasesContainer');
  const settings = { ...core.DEFAULT_MOD_SETTINGS, showTeamItems: false, matchReview: true };
  const advise = vi.fn((input: core.ModInput) => core.advise(input)), adviseBroker = vi.fn(core.adviseBroker);
  const recordDraft = vi.fn(), recordChoice = vi.fn(), finishReview = vi.fn(), resetMatch = vi.fn(core.resetMatch);
  const logs: string[] = [];
  let redraw: () => void;
  const deal = (names: string[]) => {
    options.children = [];
    return names.map(name => {
      const card = options.add('', 'CitadelItemDraftOption');
      card.add('ItemName', 'Label', name);
      card.add('SbcBadgeText', 'Label');
      return card;
    });
  };
  core.resetMatch();
  deal(FIRST);
  count.text = 'Choice 1 of 3';
  vm.runInNewContext(script, {
    $: { GetContextPanel: () => root, Msg: (message: string) => logs.push(message), Schedule: () => 1, CancelScheduled: () => {},
      CreatePanel: (type: string, parent: Panel, id: string) => parent.add(id, type) },
    SbcCore: { ...core, advise, adviseBroker, finishReview, recordDraft, recordChoice, resetMatch },
    SbcStore: { get: () => settings, load: () => {}, onChange: (fn: () => void) => { redraw = fn; } },
  });
  return { root, count, mods, actives, settings, advise, adviseBroker, finishReview, recordDraft, recordChoice, resetMatch, logs, deal,
    draw: () => redraw(), label: (id: string) => root.FindChildTraverse(id)!.text };
}

/** A first normal pick, optionally the Broker, then the second normal draft. */
function play(broker?: (env: ReturnType<typeof runtime>) => void) {
  const env = runtime();
  env.draw();
  env.root.FindChildTraverse('OptionsContainer')!.children[0]!.AddClass('selected');
  env.draw();
  broker?.(env);
  env.root.SetHasClass('christmas', false);
  env.count.text = 'Choice 2 of 3';
  env.deal(SECOND);
  env.draw();
  return env;
}

describe('the draft panel around a Broker offer', () => {
  it('leaves the next normal draft exactly as it would have been', () => {
    const plain = play();
    const env = play(e => {
      e.root.AddClass('christmas');
      e.count.text = 'Choice 1 of 1';
      const cards = e.deal(OFFER);
      e.draw();
      expect(e.adviseBroker.mock.lastCall![0]).toMatchObject({ cards: OFFER.map(name => ({ name })), heroId: 13, ownedItemNames: ['Healbane'] });
      expect(e.label('SbcReason')).toMatch(/average tier 3 Broker item/);
      expect(e.root.BHasClass('SbcRerollOn')).toBe(false);
      cards[0]!.AddClass('selected');
      e.draw();
    });
    const { ownedItemNames, maxActiveItems, ...input } = env.advise.mock.lastCall![0];
    const { ownedItemNames: plainOwned, maxActiveItems: plainMax, ...plainInput } = plain.advise.mock.lastCall![0];
    expect(input).toEqual(plainInput);
    expect([plainOwned, plainMax]).toEqual([['Healbane'], 4]);
    expect([ownedItemNames, maxActiveItems]).toEqual([['Healbane', 'Jolly Old Elf'], 5]);
    expect(env.advise.mock.results.at(-1)!.value).toEqual(plain.advise.mock.results.at(-1)!.value);
    expect(env.recordDraft.mock.calls.map(call => call[3])).toEqual(plain.recordDraft.mock.calls.map(call => call[3]));
    expect(env.recordChoice.mock.calls.map(call => call[1].name)).toEqual(['Healbane']);
    expect(plain.recordChoice).toHaveBeenCalledOnce();
    expect(env.resetMatch).not.toHaveBeenCalled();
    expect(env.finishReview).not.toHaveBeenCalled();
    expect(plain.adviseBroker).not.toHaveBeenCalled();
    expect(env.logs.filter(line => /failed/.test(line))).toEqual([]);
  });

  it('goes by the cards when the class comes late or stays behind', () => {
    const env = runtime();
    env.deal(OFFER);
    env.draw();
    expect(env.adviseBroker).toHaveBeenCalledOnce();
    env.root.AddClass('christmas');
    env.deal(SECOND);
    const calls = env.advise.mock.calls.length;
    env.draw();
    expect(env.advise.mock.calls.length).toBe(calls + 1);
    env.deal(['Not Yet Known', 'Nor This One']);
    env.draw();
    expect(env.adviseBroker).toHaveBeenCalledTimes(2);
    expect(env.label('SbcItem')).toBe('No card could be judged');
  });

  it('reads an icon the label does not name, and keeps Broker items out of builds seen in the top bar', () => {
    const env = runtime();
    const icon = env.deal(['Translated Name', ...OFFER.slice(1)])[0]!.add('Item', 'CitadelModIcon');
    icon.src = 's2r://panorama/images/items/seasonal/christmas/' + elf.imageUrl.split('/').at(-1)!.replace('.png', '_psd.vtex');
    env.draw();
    expect(env.adviseBroker.mock.lastCall![0].cards[0]).toEqual({ name: 'Jolly Old Elf' });
    env.mods.add('mod_christmas_broker').add('', 'CitadelModIcon').AddClass('isTech');
    env.deal(FIRST);
    env.draw();
    expect(env.advise.mock.lastCall![0].enemySeats).toMatchObject([{ weaponItems: 1, spiritItems: 0 }]);
  });

  it('counts a Broker item in the fifth active slot, keeps a lower limit, and forgets both after the match', () => {
    const env = runtime();
    const slot = env.actives.add('item_5');
    slot.AddClass('ability_container');
    slot.add('', 'Label', 'Christmas Snare').AddClass('ability_name');
    env.draw();
    env.draw();
    expect(env.advise.mock.lastCall![0]).toMatchObject({ ownedItemNames: ['Christmas Snare'], maxActiveItems: 5 });
    env.settings.maxActiveItems = 2;
    env.draw();
    expect(env.advise.mock.lastCall![0].maxActiveItems).toBe(2);
    env.settings.maxActiveItems = 4;
    slot.children = [];
    env.root.AddClass('GameStatePostGame');
    env.draw();
    env.root.SetHasClass('GameStatePostGame', false);
    env.draw();
    expect(env.advise.mock.lastCall![0]).toMatchObject({ ownedItemNames: [], maxActiveItems: 4 });
  });

  it('says nothing for the Broker of a 6v6 match, which opens the same panel', () => {
    const env = runtime();
    const teams = env.root.FindChildTraverse('TopBar')!.children.filter(child => child.paneltype === 'CitadelHudTopBarTeam');
    for (const hero of [1, 2, 3, 4, 6]) teams[1]!.add('', 'CitadelHudTopBarPlayer').add('HeroBadge').heroid = hero;
    env.root.AddClass('christmas');
    env.deal(OFFER);
    env.draw();
    expect(env.adviseBroker).not.toHaveBeenCalled();
    expect(env.root.BHasClass('SbcOn')).toBe(false);
    expect(env.logs.filter(line => /failed/.test(line))).toEqual([]);
  });

  it('keeps the item columns of the top bar away from his sign', () => {
    const env = runtime();
    env.settings.showTeamItems = true;
    env.root.AddClass('christmas');
    env.deal(OFFER);
    env.draw();
    expect(env.adviseBroker).toHaveBeenCalledOnce();
    expect(env.root.FindChildTraverse('TopBar')!.BHasClass('SbcDraft')).toBe(false);
  });
});
