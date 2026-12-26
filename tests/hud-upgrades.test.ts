import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import * as core from '../src/mod/core';

const script = fs.readFileSync('mod/src/sbc_draft.js', 'utf8');

class Panel {
  children: Panel[] = [];
  classes = new Set<string>();
  /** Every class change, so a test can tell "nothing happened" from "off and on again". */
  changes: string[] = [];
  parent: Panel | null = null;
  text = '';
  visible = true;
  image?: string;
  heroid?: number;
  itemid?: string;
  hover = false;
  constructor(public id: string, public paneltype = 'Panel') {}
  add(id: string, type?: string, text = '', ...classes: string[]) {
    const child = new Panel(id, type);
    child.text = text;
    child.parent = this;
    classes.forEach(c => child.classes.add(c));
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
  GetParent() { return this.parent; }
  GetAttributeString(_name: string, fallback: string) { return fallback; }
  AddClass(c: string) { this.classes.add(c); }
  BHasClass(c: string) { return this.classes.has(c); }
  BHasHoverStyle() { return this.hover; }
  SetHasClass(c: string, on: boolean) {
    if (on !== this.classes.has(c)) this.changes.push((on ? '+' : '-') + c);
    if (on) this.classes.add(c); else this.classes.delete(c);
  }
  SetImage(src: string) { this.image = src; }
  RemoveAndDeleteChildren() { this.children = []; }
  DeleteAsync() { if (this.parent) this.parent.children = this.parent.children.filter(p => p !== this); }
  ours(): string[] {
    return [...[...this.classes].filter(c => /^Sbc(?!Empty|Why_|NoPicture)/.test(c)), ...this.children.flatMap(p => p.ours())];
  }
}

const CARDS = ['Healbane', 'Opening Rounds', 'Enduring Speed'];

function runtime({ localize = (token: string) => token, scripts = {} as Partial<typeof core> } = {}) {
  const hud = new Panel('Hud', 'CitadelHud');
  hud.AddClass('gStreetBrawl');
  const root = hud.add('Draft', 'CitadelItemDraftPanel');
  const options = root.add('OptionsContainer');
  const count = root.add('CountLabel', 'Label', 'CHOICE 1 OF 3');
  const reroll = root.add('ReRollPanel');
  reroll.add('ReRollDescArea').add('ReRollButton', 'Button');
  reroll.add('ReRollCount', 'Label', '1 Re-Roll Remaining');
  const deal = (names: string[]) => {
    options.children = [];
    return names.map(name => {
      const card = options.add('', 'CitadelItemDraftOption');
      card.add('ItemName', 'Label', name);
      const why = card.add('SbcMarks').add('SbcWhy');
      why.add('SbcWhyPicture').add('SbcWhyIcon', 'Image');
      why.add('SbcWhyLead', 'Label');
      why.add('SbcWhyText', 'Label');
      return card;
    });
  };

  const bar = hud.add('TopBar', 'CitadelHudTopBar');
  const round = bar.add('StretBrawlContainer').add('Round', 'Label', 'ROUND 1', 'roundTitle');
  const teams = [bar.add('A', 'CitadelHudTopBarTeam'), bar.add('B', 'CitadelHudTopBarTeam')] as const;
  const player = (team: 0 | 1, hero: number) => {
    const p = teams[team].add('', 'CitadelHudTopBarPlayer');
    p.add('HeroBadge').heroid = hero;
    return p;
  };
  const me = player(0, 13), friend = player(0, 15), enemy = player(1, 8);
  me.AddClass('LocalPlayer');

  const abilities = hud.add('AbilitiesContainer');
  const signature = abilities.add('hud_signature');
  const icons = [0, 1, 2, 3].map(i => {
    const icon = signature.add('slot_signature_' + (i + 1), 'CitadelAbilityIcon');
    icon.add('SbcImbueIcon', 'Image');
    return icon;
  });
  const pips = icons.map(icon => {
    const p = icon.add('', 'CitadelHudAbilityUpgradePips').add('AbilityUpgradePips');
    return [1, 2, 3].map(t => p.add('AbilityUnlock' + t));
  });
  const ap = abilities.add('APContainer').add('', 'Label', '0', 'APCurrencyAmount');

  const settings = { ...core.DEFAULT_MOD_SETTINGS };
  const override: Partial<core.ModAdvice> = {};
  const advise = vi.fn((input: core.ModInput) => ({ ...core.advise(input), ...override }));
  const next = { slot: 2 as number, tier: 2, name: 'Third', cost: 2, canAfford: true };
  const plan = { next: next as typeof next | null };
  const abilityAdvice = vi.fn(() => ({ ranksRead: true, next: plan.next }));
  const logs: string[] = [];
  const clock = { now: 1e9 };
  const listeners: Record<string, (name: string, on: boolean) => void> = {};
  let redraw: () => void = () => {};
  core.resetMatch();
  let cards = deal(CARDS);
  const start = () => vm.runInNewContext(script, {
    Date: { now: () => clock.now },
    $: {
      GetContextPanel: () => root, Msg: (message: string) => logs.push(message), Schedule: () => 1, CancelScheduled: () => {},
      Localize: localize,
      RegisterForUnhandledEvent: (event: string, fn: (name: string, on: boolean) => void) => { listeners[event] = fn; },
      RegisterEventHandler: () => {},
      CreatePanel: (type: string, parent: Panel, id: string) => parent.add(id, type),
    },
    SbcCore: { ...core, debug: true, advise, abilityAdvice, ...scripts },
    SbcStore: { get: () => settings, load: () => {}, onChange: (fn: () => void) => { redraw = fn; } },
  });
  start();
  const env = {
    start, hud, root, count, reroll, bar, round, me, friend, enemy, abilities, icons, pips, ap, settings, override, advise, plan, abilityAdvice, logs, clock,
    get cards() { return cards; },
    draw: (ms = 0) => { clock.now += ms; redraw(); },
    deal: (names: string[]) => { cards = deal(names); return cards; },
    global: (name: string, on: boolean) => listeners.GlobalClassChanged!(name, on),
    /** The marks on the three cards: b(est), s(tar), d(im), or - */
    marks: () => cards.map(c => (c.BHasClass('SbcBest') ? 'b' : '') + (c.BHasClass('SbcAlt') ? 's' : '') + (c.BHasClass('SbcDim') ? 'd' : '') || '-').join(' '),
    errors: () => logs.filter(line => /failed/.test(line)),
  };
  return env;
}
const BEST: Partial<core.ModAdvice> = { pick: 0, alternativePosition: 1, decision: 'best', closeCall: false, reroll: false,
  why: { kind: 'hero', icon: 'hero.png', text: 'Strong on Bebop' } };

describe('marks on the draft', () => {
  it('waits for the deal, then marks the pick, its reason and the other cards', () => {
    const env = runtime();
    Object.assign(env.override, BEST);
    env.cards[2]!.AddClass('anticipation');
    env.draw(5000);
    expect(env.marks()).toBe('- - -');
    env.cards[2]!.SetHasClass('anticipation', false);
    env.draw(100);
    expect(env.marks()).toBe('- - -');
    expect(env.advise).not.toHaveBeenCalled();
    env.draw(500);
    expect(env.marks()).toBe('b d d');
    const at = (id: string) => env.cards[0]!.FindChildTraverse(id)!;
    expect(at('SbcWhyText').text).toBe('Strong on Bebop');
    expect(at('SbcWhyIcon').image).toBe('hero.png');
    expect(at('SbcWhy').BHasClass('SbcWhy_hero')).toBe(true);
    expect(env.logs.some(line => line.includes('marks: best=1:Healbane'))).toBe(true);
  });

  it('changes nothing when the same draft is read again', () => {
    const env = runtime();
    env.draw();
    env.draw(500);
    const calls = env.advise.mock.calls.length;
    env.cards.forEach(c => { c.changes = []; });
    for (let i = 0; i < 20; i++) env.draw(300);
    expect(env.cards.flatMap(c => c.changes)).toEqual([]);
    expect(env.advise.mock.calls.length).toBe(calls);
  });

  it('fades on a click, asks nothing about spent cards, and counts the item once', () => {
    const env = runtime();
    Object.assign(env.override, BEST);
    env.draw();
    env.draw(500);
    const calls = env.advise.mock.calls.length;
    env.cards[0]!.AddClass('selected');
    env.draw(50);
    expect(env.marks()).toBe('- d d');
    // The number moves on while the old cards are still there, with and then without their "selected".
    env.count.text = 'CHOICE 2 OF 3';
    env.draw(300);
    env.cards[0]!.SetHasClass('selected', false);
    env.draw(900);
    expect(env.marks()).toBe('- d d');
    expect(env.advise.mock.calls.length).toBe(calls);
    env.deal(['Extra Stamina', 'Sprint Boots', 'Extra Spirit']);
    env.draw(100);
    env.draw(500);
    expect(env.advise.mock.lastCall![0]).toMatchObject({ choice: 2, ownedItemNames: ['Healbane'] });
    expect(env.logs.filter(line => line.includes('took'))).toHaveLength(1);
    expect(env.marks()).toContain('b');
  });

  it('puts a star on the runner-up of a close call only', () => {
    const env = runtime();
    Object.assign(env.override, BEST, { closeCall: true });
    env.draw();
    env.draw(500);
    expect(env.marks()).toBe('b s d');
  });

  it('lights the re-roll button instead, with a star on the card to keep', () => {
    const env = runtime({ localize: token => token === '#Citadel_HeroBuilds_AP_Next_Indicator' ? 'Empfohlen' : token });
    Object.assign(env.override, BEST, { reroll: true });
    env.draw();
    env.draw(500);
    expect(env.marks()).toBe('s - -');
    expect(env.root.BHasClass('SbcRerollOn')).toBe(true);
    expect(env.root.FindChildTraverse('SbcRerollTag')!.text).toBe('Empfohlen');
    env.reroll.AddClass('depleted');
    env.draw(100);
    expect(env.root.BHasClass('SbcRerollOn')).toBe(false);
    env.reroll.SetHasClass('depleted', false);
    env.settings.showReroll = false;
    env.draw(100);
    expect(env.marks()).toBe('b d d');
    expect(env.root.BHasClass('SbcRerollOn')).toBe(false);
  });

  it('keeps to the best known card of an incomplete draft, and to nothing without one', () => {
    const env = runtime();
    env.deal(['Healbane', 'Brand New Item', 'Enduring Speed']);
    Object.assign(env.override, { reroll: true, closeCall: true });
    env.draw();
    env.draw(500);
    expect(env.marks()).toMatch(/^(b d d|d d b)$/);
    expect(env.root.BHasClass('SbcRerollOn')).toBe(false);
    env.deal(['New One', 'New Two', 'New Three']);
    env.draw(100);
    env.draw(500);
    expect(env.marks()).toBe('- - -');
    env.deal(['Healbane', '', 'Enduring Speed']);
    env.draw(100);
    env.draw(500);
    expect(env.marks()).toBe('- - -');
  });

  it('writes an error to the log, never to the screen', () => {
    const env = runtime({ scripts: { advise: () => { throw new Error('boom'); } } });
    env.draw();
    env.draw(500);
    env.draw(500);
    expect(env.marks()).toBe('- - -');
    expect(env.errors()).toEqual([expect.stringContaining('boom')]);
    const texts = (p: Panel): string[] => [p.text, ...p.children.flatMap(texts)];
    expect(texts(env.hud).join(' ')).not.toContain('boom');
  });

  it('reads item names and numbers in the language of the game', () => {
    const items = core.catalogItems();
    const id = (name: string) => items.find(item => item.name === name)!.id;
    const words: Record<string, string> = { ['#' + id('Healbane')]: 'Heilungsfluch', ['#' + id('Opening Rounds')]: 'Eröffnungssalve' };
    const env = runtime({ localize: token => words[token] ?? token });
    env.round.text = '2라운드';
    env.count.text = '3개 중 2번째 선택';
    env.deal(['HEILUNGSFLUCH', 'Eröffnungssalve', 'Enduring Speed']);
    env.draw();
    env.draw(500);
    const input = env.advise.mock.lastCall![0];
    expect(input).toMatchObject({ round: 2, choice: 2 });
    expect(input.cards.map(card => card.name)).toEqual(CARDS);
  });

  it('follows the settings, and shows no reason, no movement or no marks at all', () => {
    const env = runtime();
    Object.assign(env.override, BEST);
    env.settings.showReason = false;
    env.settings.animations = false;
    env.settings.uiScale = 110;
    env.draw();
    env.draw(500);
    expect(env.cards[0]!.FindChildTraverse('SbcWhy')!.BHasClass('SbcEmpty')).toBe(true);
    expect(env.root.ours()).toEqual(expect.arrayContaining(['SbcStill', 'SbcScale110', 'SbcBest']));
    env.settings.recommendItems = false;
    env.draw(100);
    expect(env.marks()).toBe('- - -');
    expect(env.root.BHasClass('SbcRerollOn')).toBe(false);
  });

  it('reads bonus items and writes a line that can be replayed', () => {
    const env = runtime();
    env.cards[0]!.add('BonusItem1', 'Image').itemid = 'upgrade_quick_silver';
    env.cards[0]!.AddClass('hasBonus1');
    env.enemy.add('PlayerModsContainer').add('', 'CitadelModIcon', '', 'isWeapon');
    env.draw();
    env.draw(500);
    const input = env.advise.mock.lastCall![0];
    expect(input.cards[0]!.bonusNames).toEqual(['Quicksilver Reload']);
    expect(input.enemyBuildSummary).toMatchObject({ weaponItems: 1, spiritItems: 0 });
    const capture = JSON.parse(env.logs.filter(line => line.includes('replay ')).at(-1)!.split('replay ')[1]!);
    expect(capture).toMatchObject({ client: core.catalogClient, reset: true, input: JSON.parse(JSON.stringify(input)) });
  });
});

describe('a reload of the layout', () => {
  it('takes every mark of the old script away', () => {
    const env = runtime();
    Object.assign(env.override, BEST, { reroll: true });
    env.ap.text = '3';
    env.draw();
    env.draw(500);
    env.global('gScoreboardOpen', true);
    expect(env.root.FindChildTraverse('SbcReroll')).toBeDefined();
    expect(env.abilities.ours().length).toBeGreaterThan(0);
    env.global('gScoreboardOpen', false);
    env.settings.recommendItems = env.settings.recommendUpgrades = env.settings.recommendImbues = false;
    env.start();
    expect(env.root.FindChildTraverse('SbcReroll')).toBeUndefined();
    expect(env.hud.ours().filter(c => !/^SbcScale100$/.test(c))).toEqual([]);
  });
});

describe('marks on the abilities', () => {
  /** Out of the draft, with the HUD in view. */
  const inPlay = (options?: Parameters<typeof runtime>[0]) => {
    const env = runtime(options);
    env.deal([]);
    env.draw(3000);
    return env;
  };
  const marked = (env: ReturnType<typeof runtime>) => env.icons.map(icon => +icon.BHasClass('SbcNext')).join('');
  const pip = (env: ReturnType<typeof runtime>, cls: string) => env.pips.map(col => col.map(p => +p.BHasClass(cls)).join('')).join(' ');

  it('marks the upgrade that can be bought and moves on after the purchase', () => {
    const env = inPlay();
    env.ap.text = '3';
    env.draw(100);
    expect(marked(env)).toBe('0010');
    expect(pip(env, 'SbcTierNext')).toBe('000 000 010 000');
    expect(env.icons.every(icon => icon.BHasClass('SbcGuide'))).toBe(true);
    env.pips[2]![0]!.AddClass('hasAbilityUpgrade');
    env.ap.text = '1';
    env.plan.next = { slot: 3, tier: 1, name: 'Fourth', cost: 1, canAfford: true };
    env.draw(100);
    expect(marked(env)).toBe('0001');
    expect(pip(env, 'SbcTierNext')).toBe('000 000 000 100');
  });

  it('marks nothing that cannot be bought, with or without Tab', () => {
    const env = inPlay();
    env.plan.next!.canAfford = false;
    env.ap.text = '1';
    env.draw(100);
    expect(env.abilities.ours()).toEqual([]);
    env.global('gScoreboardOpen', true);
    expect(env.abilities.ours()).toEqual([]);
  });

  it('asks for no advice in combat while nothing can be bought', () => {
    const env = inPlay();
    env.plan.next!.canAfford = false;
    env.ap.text = '1';
    env.draw(100);
    const reads = vi.spyOn(env.enemy, 'BHasClass'), calls = env.abilityAdvice.mock.calls.length;
    for (let i = 0; i < 10; i++) env.draw(1000);
    expect(reads).not.toHaveBeenCalled();
    expect(env.abilityAdvice.mock.calls.length).toBe(calls);
  });

  it('stays off in the hideout, in 6v6, while spectating and while dead behind a teammate', () => {
    const env = inPlay();
    env.ap.text = '3';
    const check = (on: () => void, off: () => void) => {
      env.draw(5000);
      expect(marked(env)).toBe('0010');
      on();
      env.draw(100);
      expect(marked(env)).toBe('0000');
      expect(pip(env, 'SbcTierNext')).toBe('000 000 000 000');
      expect(env.icons.some(icon => icon.BHasClass('SbcGuide'))).toBe(false);
      off();
    };
    const toggle = (panel: Panel, ...classes: string[]) => [
      () => classes.forEach(c => panel.classes.add(c)), () => classes.forEach(c => panel.classes.delete(c)),
    ] as const;
    check(...toggle(env.hud, 'InHideout'));
    check(...toggle(env.hud, 'replay_playback'));
    check(() => { env.me.AddClass('Dead'); env.friend.AddClass('SpectatorTarget'); },
      () => { env.me.classes.delete('Dead'); env.friend.classes.delete('SpectatorTarget'); });
    check(() => env.hud.classes.delete('gStreetBrawl'), () => env.hud.AddClass('gStreetBrawl'));
  });

  it('marks our own upgrade while dead once Tab shows our abilities', () => {
    const env = inPlay();
    env.ap.text = '3';
    env.me.AddClass('Dead');
    env.friend.AddClass('SpectatorTarget');
    env.draw(100);
    expect(marked(env)).toBe('0000');
    env.global('gScoreboardOpen', true);
    expect(marked(env)).toBe('0000');
    env.draw(300);
    expect(marked(env)).toBe('0010');
    expect(pip(env, 'SbcTierNext')).toBe('000 000 010 000');
    env.global('gScoreboardOpen', false);
    env.draw(100);
    expect(env.abilities.ours().filter(c => c === 'SbcNext' || c === 'SbcTierNext')).toEqual([]);
  });

  it('removes everything it added when it stops or the setting is off', () => {
    const env = inPlay();
    env.ap.text = '3';
    env.draw(100);
    expect(env.abilities.ours().length).toBeGreaterThan(0);
    env.settings.recommendUpgrades = false;
    env.draw(100);
    expect(env.abilities.ours()).toEqual([]);
    env.settings.recommendUpgrades = true;
    env.draw(100);
    expect(env.abilities.ours().length).toBeGreaterThan(0);
    env.hud.AddClass('GameStatePostGame');
    env.draw(100);
    env.draw(100);
    expect(env.abilities.ours()).toEqual([]);
  });

  /** An imbue item on the first card, taken `wait` ms after the cards were dealt. */
  function takeImbue({ wait = 500, setup = (_env: ReturnType<typeof runtime>) => {} } = {}) {
    const env = runtime({ scripts: { imbueAdvice: name => name === 'Surge of Power' ? { slot: 3, ability: 'Hyper Beam', icon: 'beam.png' } : null } });
    env.plan.next = null;
    setup(env);
    env.deal(['Surge of Power', 'Opening Rounds', 'Enduring Speed']);
    env.draw();
    env.draw(wait);
    env.cards[0]!.AddClass('selected');
    env.draw(50);
    env.deal([]);
    env.draw(1000);
    return env;
  }
  /** The game's popup for the item, with its four ability icons. */
  function imbuePopup(env: ReturnType<typeof runtime>) {
    const popup = env.hud.add('', 'PopupActivatedAbilitiesSelection', '', 'imbue');
    popup.add('modNameToPurchase', 'Label', 'Surge of Power');
    const slots = popup.add('SignatureSlotMenu');
    const choices = [0, 1, 2, 3].map(() => {
      const icon = slots.add('', 'AbilitySlotIcon').add('AbilityIcon', 'CitadelAbilityIcon');
      icon.add('SbcImbueIcon', 'Image');
      return icon;
    });
    return { popup, choices };
  }
  const imbue = (env: ReturnType<typeof runtime>, cls: string) => env.icons.map(icon => +icon.BHasClass(cls)).join('');

  it('names the ability for an imbue item for a while after the draft', () => {
    const env = takeImbue();
    expect(imbue(env, 'SbcImbue')).toBe('0001');
    expect(env.icons[3]!.FindChildTraverse('SbcImbueIcon')!.image).toMatch(/surge_of_power/);
    env.draw(5000);
    expect(imbue(env, 'SbcImbue')).toBe('0001');
    env.draw(5000);
    expect(imbue(env, 'SbcImbue')).toBe('0000');
  });

  it('shows the ability in the imbue popup, and says so briefly once it is done', () => {
    const env = takeImbue();
    const { popup, choices } = imbuePopup(env);
    env.draw(100);
    expect(choices.map(c => +c.BHasClass('SbcImbue')).join('')).toBe('0001');
    choices[1]!.parent!.hover = true;
    env.draw(100);
    popup.AddClass('Hidden');
    env.draw(100);
    expect(choices.flatMap(c => c.ours())).toEqual([]);
    expect(imbue(env, 'SbcImbued')).toBe('0100');
    expect(imbue(env, 'SbcImbue')).toBe('0000');
    env.draw(2000);
    expect(imbue(env, 'SbcImbued')).toBe('0000');
    env.deal(CARDS);
    env.draw(100);
    env.draw(500);
    expect(env.advise.mock.lastCall![0].imbuedSlots).toEqual({ 'Surge of Power': 1 });
  });

  /** The popup opens on the click, with the cards still up. `over`: the ability under the mouse as it closes. */
  function askedInDraft(over: number | null, take: boolean) {
    const env = runtime({ scripts: { imbueAdvice: name => name === 'Surge of Power' ? { slot: 3, ability: 'Hyper Beam', icon: 'beam.png' } : null } });
    env.plan.next = null;
    env.deal(['Surge of Power', 'Opening Rounds', 'Enduring Speed']);
    env.draw();
    env.draw(500);
    const { popup, choices } = imbuePopup(env);
    env.draw(100);
    expect(choices.map(c => +c.BHasClass('SbcImbue')).join('')).toBe('0001');
    if (over !== null) choices[over]!.parent!.hover = true;
    env.draw(100);
    popup.AddClass('Hidden');
    if (take) env.cards[0]!.AddClass('selected');
    env.draw(100);
    expect(choices.flatMap(c => c.ours())).toEqual([]);
    return env;
  }
  const nextDraft = (env: ReturnType<typeof runtime>) => {
    env.deal(CARDS);
    env.draw(100);
    env.draw(500);
    return env.advise.mock.lastCall![0].imbuedSlots;
  };

  it('marks the ability in the popup that opens over the cards, and keeps the choice once the card is taken', () => {
    const env = askedInDraft(1, true);
    expect(nextDraft(env)).toEqual({ 'Surge of Power': 1 });
    env.deal([]);
    env.draw(1000);
    expect(imbue(env, 'SbcImbue') + imbue(env, 'SbcImbued')).toBe('00000000');
  });

  it('does not ask again when the choice in the popup was not seen', () => {
    const env = askedInDraft(null, true);
    expect(nextDraft(env)).toEqual({});
    env.deal([]);
    env.draw(1000);
    expect(imbue(env, 'SbcImbue')).toBe('0000');
  });

  it('forgets a popup that was cancelled', () => {
    const env = askedInDraft(1, false);
    env.cards[1]!.AddClass('selected');
    env.draw(100);
    expect(nextDraft(env)).toEqual({});
  });

  it('marks the ability after a click that came before the advice', () => {
    expect(imbue(takeImbue({ wait: 100 }), 'SbcImbue')).toBe('0001');
  });

  it.each([true, false])('keeps the choice of a popup that stays open for long (upgrades %s)', upgrades => {
    const env = takeImbue({ setup: e => { e.settings.recommendUpgrades = upgrades; } });
    const { popup, choices } = imbuePopup(env);
    for (let i = 0; i < 12; i++) env.draw(1000);
    expect(choices.map(c => +c.BHasClass('SbcImbue')).join('')).toBe('0001');
    choices[1]!.parent!.hover = true;
    env.draw(100);
    popup.AddClass('Hidden');
    env.draw(100);
    expect(imbue(env, 'SbcImbued')).toBe('0100');
    env.draw(2000);
    expect(imbue(env, 'SbcImbued')).toBe('0000');
  });

  it('marks an upgrade that a new item makes affordable', () => {
    const env = runtime();
    env.deal([]);
    env.ap.text = '2';
    env.plan.next!.canAfford = false;
    env.draw(100);
    expect(env.abilities.ours().filter(c => c === 'SbcNext')).toEqual([]);
    env.deal(CARDS);
    env.draw(100);
    env.draw(500);
    env.cards[0]!.AddClass('selected');
    env.draw(50);
    env.plan.next!.canAfford = true;
    env.deal([]);
    env.draw(1000);
    expect(env.abilities.ours()).toContain('SbcNext');
  });

  it('does not count a component again that the slots show a moment longer than its upgrade', () => {
    const env = runtime();
    const slots = env.hud.add('ActiveAbilitiesMenu');
    slots.add('', 'DraggableAbilityIcon', '', 'ability_container').add('', 'Label', 'Cold Front', 'ability_name');
    env.deal(['Arctic Blast', 'Opening Rounds', 'Enduring Speed']);
    env.draw();
    env.draw(500);
    expect(env.advise.mock.lastCall![0].ownedItemNames).toEqual(['Cold Front']);
    env.cards[0]!.AddClass('selected');
    env.draw(50);
    env.deal(CARDS);
    env.draw(100);
    env.draw(500);
    expect(env.advise.mock.lastCall![0].ownedItemNames).toEqual(['Arctic Blast']);
  });

  it('says nothing about imbue items when that is off', () => {
    const env = takeImbue();
    env.settings.recommendImbues = false;
    env.draw(100);
    expect(imbue(env, 'SbcImbue')).toBe('0000');
  });
});
