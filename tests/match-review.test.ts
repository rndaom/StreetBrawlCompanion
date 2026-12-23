import { describe, expect, it } from 'vitest';
import {
  advise, clearHistory, confirmImbue, confirmedImbues, DEFAULT_MOD_SETTINGS, finishReview, matchReview,
  recordChoice, recordDraft, resetMatch, type ModInput,
} from '../src/mod/core';

function fixture() {
  resetMatch();
  const attrs = new Map<string, string>();
  const panel = {
    GetParent: () => null,
    GetAttributeString: (k: string, fallback: string) => attrs.get(k) ?? fallback,
    SetAttributeString: (k: string, v: string) => { attrs.set(k, v); },
  };
  const input: ModInput = {
    heroId: 'hero_bebop', ownedItemNames: ['Extra Spirit'], round: 2, choice: 1, rerolls: 1,
    cards: ['Mystic Expansion', 'Healing Rite', 'Extra Stamina'].map(name => ({ name })),
  };
  const read = (enabled = true) => recordDraft(panel, input, advise(input), '2:1/3', { ...DEFAULT_MOD_SETTINGS, matchReview: enabled });
  return { panel, input, read, review: () => matchReview(panel) };
}

describe('local draft history', () => {
  it('keeps the current plan without saving history by default and refreshes it on the last pick', () => {
    const { panel, read, review, input } = fixture();
    expect(DEFAULT_MOD_SETTINGS.matchReview).toBe(false);
    read(false);
    expect(review()!.entries).toEqual([]);
    expect(review()!.plan.direction).toBe('Open');
    recordChoice(panel, input.cards[0]!);
    expect(review()!.plan.direction).toBe('Spirit');
    confirmImbue(panel, 'Mystic Expansion', 2);
    expect(confirmedImbues(panel)).toEqual({ 'Mystic Expansion': 2 });
    finishReview(panel);
    expect(review()).toBeNull();
    expect(confirmedImbues(panel)).toEqual({});
  });

  it('records one offer when cards arrive before the next choice label', () => {
    const { panel, read, input, review } = fixture();
    read();
    recordChoice(panel, input.cards[0]!);
    input.cards = ['Enduring Speed', 'Improved Spirit', 'Opening Rounds'].map(name => ({ name }));
    read();
    input.choice = 2;
    recordDraft(panel, input, advise(input), '2:2/3', { ...DEFAULT_MOD_SETTINGS, matchReview: true });
    expect(review()!.entries.map(e => e.stage)).toEqual(['2:1/3', '2:2/3']);
  });

  it('starts a new record when the round drops back, even if the last match was never closed', () => {
    const { panel, read, input, review } = fixture();
    read();
    recordChoice(panel, input.cards[0]!);
    confirmImbue(panel, 'Mystic Expansion', 2);
    input.round = 1;
    input.ownedItemNames = [];
    recordDraft(panel, input, advise(input), '1:1/3', { ...DEFAULT_MOD_SETTINGS, matchReview: true });
    expect(review()!.entries.map(e => e.stage)).toEqual(['1:1/3']);
    expect(confirmedImbues(panel)).toEqual({});
  });

  it('merges transient reads and distinguishes a reroll from a pick or a manual bonus read', () => {
    const { panel, read, review, input } = fixture();
    read();
    input.rerolls = 0;
    read();
    input.cards = [{ name: 'Unread' }, { name: 'Healbane' }, { name: 'Opening Rounds' }];
    read();
    expect(review()!.entries).toHaveLength(2);
    expect(review()!.entries[0]!.selected).toBe('Re-rolled');
    expect(review()!.entries[1]!.warning).toMatch(/not read/);
    input.cards[0] = { name: 'Enduring Speed', bonusNames: ['Mystic Expansion'] };
    read();
    recordChoice(panel, input.cards[0]);
    confirmImbue(panel, 'Mystic Expansion', 2);
    confirmImbue(panel, 'Unowned', 1);
    confirmImbue(panel, 'Mystic Expansion', 9);
    expect(confirmedImbues(panel)).toEqual({ 'Mystic Expansion': 2 });
    finishReview(panel);
    finishReview(panel);
    expect(confirmedImbues(panel)).toEqual({});
    expect(review()?.complete).toBe(true);
    expect(review()?.entries.map(e => e.selected)).toEqual(['Re-rolled', 'Enduring Speed + Mystic Expansion']);
    read();
    expect(review()!.entries).toHaveLength(1);
    expect(review()!.complete).toBe(false);
    clearHistory(panel);
    expect(review()!.entries).toHaveLength(0);
  });
});
