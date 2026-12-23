import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import * as core from '../src/mod/core';

const script = fs.readFileSync('mod/src/sbc_draft.js', 'utf8');

class Panel {
  children: Panel[] = [];
  classes = new Set<string>();
  text = '';
  heroid?: number;
  itemid?: string;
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
  FindChildrenWithClassTraverse(c: string) { return this.children.filter(p => p.BHasClass(c)); }
  GetChildCount() { return this.children.length; }
  GetChild(i: number) { return this.children[i]; }
  GetParent() { return null; }
  GetAttributeString(_name: string, fallback: string) { return fallback; }
  AddClass(c: string) { this.classes.add(c); }
  BHasClass(c: string) { return this.classes.has(c); }
  SetHasClass(c: string, on: boolean) { if (on) this.classes.add(c); else this.classes.delete(c); }
  RemoveAndDeleteChildren() { this.children = []; }
}

function runtime() {
  const root = new Panel('Draft');
  const options = root.add('OptionsContainer');
  const cards = ['Healbane', 'Opening Rounds', 'Enduring Speed'].map(name => {
    const card = options.add('', 'CitadelItemDraftOption');
    card.add('ItemName', 'Label', name);
    card.add('SbcBadgeText', 'Label');
    return card;
  });
  for (const id of ['SbcItem', 'SbcAlt', 'SbcReason', 'SbcReasons', 'SbcDetails']) root.add(id);
  root.add('CountLabel', 'Label', 'Choice 1 of 3');
  const bar = root.add('TopBar');
  const round = bar.add('StretBrawlContainer').add('Round', 'Label', 'Round 1');
  const player = (hero: number) => {
    const p = bar.add('', 'CitadelHudTopBarTeam').add('', 'CitadelHudTopBarPlayer');
    p.add('HeroBadge').heroid = hero;
    return p;
  };
  player(13).AddClass('LocalPlayer');
  const mods = player(8).add('PlayerModsContainer');
  mods.add('', 'CitadelModIcon').AddClass('isWeapon');
  const hidden = mods.add('', 'CitadelModIcon');
  hidden.AddClass('isTech');
  hidden.AddClass('isHidden');
  const purchases = root.add('CitadelHudHeroShop').add('RecentPurchasesContainer');
  const settings = { ...core.DEFAULT_MOD_SETTINGS, showTeamItems: false, matchReview: true };
  const override: Partial<core.ModAdvice> = {};
  const advise = vi.fn((input: core.ModInput) => ({ ...core.advise(input), ...override }));
  const finishReview = vi.fn(), recordDraft = vi.fn(), recordChoice = vi.fn();
  const logs: string[] = [];
  let redraw: () => void;
  const $ = {
    GetContextPanel: () => root, Msg: (message: string) => logs.push(message), Schedule: () => 1, CancelScheduled: () => {},
    CreatePanel: (type: string, parent: Panel, id: string) => parent.add(id, type),
  };
  vm.runInNewContext(script, {
    $, SbcCore: { ...core, advise, finishReview, recordDraft, recordChoice },
    SbcStore: { get: () => settings, load: () => {}, onChange: (fn: () => void) => { redraw = fn; } },
  });
  return { root, cards, round, purchases, settings, override, advise, finishReview, recordDraft, recordChoice, logs,
    draw: () => redraw(), label: (id: string) => root.FindChildTraverse(id)!.text };
}

describe('live draft presentation', () => {
  it('keeps warnings ahead of support, avoids dimming close or unread cards and clears styling when disabled', () => {
    const env = runtime();
    const { cards, override, settings } = env;
    Object.assign(override, { pick: 0, alternativePosition: 1, reroll: false, decision: 'best', confidence: 'high',
      closeCall: false, decisiveReason: 'Cuts enemy healing.', caveat: null });
    env.draw();
    expect(env.label('SbcReason')).toBe('Cuts enemy healing.');
    expect(env.label('SbcAlt')).toMatch(/High confidence.*Opening Rounds/);
    expect(cards[1]!.BHasClass('SbcDim')).toBe(true);
    override.decision = 'lean';
    env.draw();
    expect(env.label('SbcBadgeText')).toBe('Lean');
    expect(cards.every(c => !c.BHasClass('SbcDim'))).toBe(true);

    cards[1]!.FindChildTraverse('ItemName')!.text = 'New item';
    override.decision = 'incomplete';
    override.caveat = 'Check the unread card.';
    override.reroll = true;
    settings.reasonDetail = 'compact';
    env.draw();
    expect(env.label('SbcBadgeText')).toBe('Check');
    expect(env.root.BHasClass('SbcRerollOn')).toBe(false);
    expect(cards.every(c => !c.BHasClass('SbcDim'))).toBe(true);
    expect(env.root.FindChildTraverse('SbcReasons')!.children[0]!.children[1]!.text).toBe(override.caveat);
    settings.enabled = false;
    env.draw();
    expect(cards.every(c => !c.BHasClass('SbcBest') && !c.BHasClass('SbcOther'))).toBe(true);
  });

  it('separates modeled redraw odds, composite scores and historical data', () => {
    const env = runtime();
    Object.assign(env.override, { decision: 'best', reroll: true, rerollChance: 0.741, rerollReason: 'It expires after this choice.' });
    env.cards[0]!.AddClass('hover');
    env.settings.uiScale = 120;
    env.draw();
    expect(env.label('SbcReason')).toMatch(/Estimated 74%.*one re-roll.*Last choice/);
    expect(env.root.BHasClass('SbcLarge')).toBe(true);
    const text = env.root.FindChildTraverse('SbcDetails')!.children.map(p => p.text).join(' ');
    expect(text).toMatch(/Pick score.*Historical.*% wins/);
  });

  it('reads flagged bonus IDs, tracks only revealed seat items and finalizes review once after play', () => {
    const env = runtime();
    const card = env.cards[0]!;
    expect(env.logs.some(line => line.startsWith('[SBC] replay '))).toBe(false);
    env.settings.debugProbe = true;
    env.settings.showReroll = false;
    card.add('BonusItem1', 'Image').itemid = 'upgrade_quick_silver';
    env.draw();
    expect(env.advise.mock.lastCall![0].cards[0]!.bonusNames).toEqual([]);
    card.AddClass('hasBonus1');
    card.AddClass('selected');
    env.draw();
    expect(env.advise.mock.lastCall![0].cards[0]!.bonusNames).toEqual(['Quicksilver Reload']);
    card.SetHasClass('selected', false);
    env.round.text = 'Round 2';
    const row = env.purchases.add('row');
    row.add('RecentPurchaseHeroImage').heroid = 8;
    row.add('label', 'Label', 'Leech').AddClass('recentModPurchaseName');
    env.draw();
    expect(env.recordChoice).toHaveBeenCalledOnce();
    expect(env.advise.mock.lastCall![0].enemySeats).toMatchObject([
      { heroId: 8, itemNames: ['Leech'], newItems: ['Leech'], weaponItems: 1, spiritItems: 0 },
    ]);
    expect(env.root.FindChildTraverse('SbcReasons')!.children.some(p => p.BHasClass('SbcNewItem'))).toBe(true);
    const capture = JSON.parse(env.logs.at(-1)!.split('[SBC] replay ')[1]!);
    expect(capture).toMatchObject({ client: core.catalogClient, input: env.advise.mock.lastCall![0], elapsedMs: expect.any(Number) });
    env.round.text = 'Round 3';
    env.draw();
    expect(env.advise.mock.lastCall![0].enemySeats![0]!.newItems).toEqual([]);
    const calls = env.recordDraft.mock.calls.length;
    env.root.AddClass('GameStatePostGame');
    env.draw();
    env.draw();
    expect(env.finishReview).toHaveBeenCalledOnce();
    expect(env.recordDraft).toHaveBeenCalledTimes(calls);
  });
});
