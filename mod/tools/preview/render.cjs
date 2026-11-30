// Runs the real sbc_draft.js + sbc_store.js against fake panels built from the real layout skeleton, and writes HTML.
const fs = require('fs'), vm = require('vm');
const [, , scratch, scenario] = process.argv;
function P(type, id, cls = [], kids = []) {
  const p = {
    paneltype: type, id, visible: true, style: {}, IsValid: () => true,
    BHasClass: c => p._cls.includes(c),
    AddClass: c => { if (!p._cls.includes(c)) p._cls.push(c); },
    RemoveClass: c => { p._cls = p._cls.filter(x => x !== c); },
    SetHasClass: (c, on) => { p._cls = p._cls.filter(x => x !== c); if (on) p._cls.push(c); },
    GetChildCount: () => p._kids.length, GetChild: i => p._kids[i], GetParent: () => p._parent || null,
    GetAttributeString: (n, d) => (p._attrs || {})[n] ?? d,
    SetAttributeString: (n, v) => { p._attrs = p._attrs || {}; p._attrs[n] = String(v); },
    RemoveAndDeleteChildren: () => { p._kids = []; }, SetImage: s => { p._src = s; },
    SetPanelEvent: () => {}, BLoadLayout: () => {}, DeleteAsync: () => {},
    FindChildTraverse(i) { for (const k of p._kids) { if (k.id === i) return k; const r = k.FindChildTraverse(i); if (r) return r; } return null; },
    FindChildrenWithClassTraverse(c) { const out = []; for (const k of p._kids) { if (k._cls.includes(c)) out.push(k); out.push(...k.FindChildrenWithClassTraverse(c)); } return out; },
  };
  for (const k of ['_cls', '_kids', '_parent', '_attrs', '_src']) Object.defineProperty(p, k, { enumerable: false, writable: true, value: k === '_cls' ? cls : k === '_kids' ? kids : null });
  kids.forEach(k => k._parent = p);
  return p;
}
const L = (id, t, cls = []) => { const l = P('Label', id, cls); l.text = t ?? ''; return l; };
const fromSkel = n => { const p = P(n.type, n.id, [...n.cls], n.kids.map(fromSkel)); if (n.type === 'Label') p.text = n.text; return p; };
const skel = JSON.parse(fs.readFileSync(scratch + '/skeleton.json'));
const sc = JSON.parse(fs.readFileSync(scenario));
const card = c => P('CitadelItemDraftOption', '', [...c.cls], [
  P('Panel', 'SbcCardHalo'), L('ItemName', c.name), P('Panel', 'SbcBadge', [], [L('SbcBadgeText', 'Best pick'), L('SbcBadgeEdge')]),
]);
const pip = (i, on) => P('Panel', 'Pip' + i, on ? ['upgraded'] : []);
const player = (cls, id, ranks) => {
  const b = P('CitadelHeroBadge', 'HeroBadge'); b.heroid = id;
  return P('CitadelHudTopBarPlayer', '', cls, [b, ...(ranks ? [1, 2, 3, 4].map(s => P('CitadelAbilityIcon', 'AbilityButton' + s, [], [pip(3, ranks[s - 1] > 2), pip(2, ranks[s - 1] > 1), pip(1, ranks[s - 1] > 0)])) : []), P('Panel', 'PlayerModsContainer', [], [])]);
};
const box = P('Panel', 'OptionsContainer'), count = L('CountLabel', 'CHOICE ' + sc.choice + ' OF 3'), rr = L('', sc.rerolls + ' Re-Roll Remaining'), rl = L('', 'ROUND ' + sc.round);
const set = cs => { box._kids = cs; cs.forEach(k => k._parent = box); };
const sbc = skel.draft.map(fromSkel);
const root = P('CitadelItemDraftPanel', 'ItemDraft', [], [P('Panel', 'DraftPanelContents', [], [P('Panel', 'TitleContainer', [], [count]), box, P('Panel', 'ReRollPanel', [], [rr])]), ...sbc]);
const bar = P('CitadelHudTopBar', 'TopBar', [], [P('Panel', 'GameClock', [], [rl]), P('CitadelHudTopBarTeam', 'A', [], [player(['LocalPlayer'], sc.hero, sc.ranks)]), P('CitadelHudTopBarTeam', 'B', [], sc.enemies.map(e => player([], e)))]);
P('CitadelHud', 'Hud', [], [bar, root, P('Panel', 'ModsContainer', [], [])]);
const handlers = {};
const scheduled = [];
const ctx = vm.createContext({
  $: {
    GetContextPanel: () => root,
    Msg(m) { if (/failed/.test(m)) console.log('MSG', m); },
    Schedule: (t, f) => { const id = scheduled.length + 1; scheduled.push({ id, t, f }); return id; },
    CancelScheduled: id => { const idx = scheduled.findIndex(x => x.id === id); if (idx >= 0) scheduled.splice(idx, 1); },
    RegisterForUnhandledEvent: (ev, f) => { handlers[ev] = f; },
    RegisterEventHandler: () => {},
    DispatchEvent: () => {},
    CreatePanel: (t, parent, id) => { const p = P(t, id || '', [], []); p._parent = parent; parent._kids.push(p); return p; },
  },
});
vm.runInContext(fs.readFileSync('mod/dist/sbc_core.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync('mod/src/sbc_store.js', 'utf8'), ctx);
if (sc.draftAbilityChart) vm.runInContext('SbcStore.set(null, { draftAbilityChart: true });', ctx);
set([]);
vm.runInContext(fs.readFileSync('mod/src/sbc_draft.js', 'utf8'), ctx);
const flushDraft = () => { if (handlers.GlobalClassChanged) handlers.GlobalClassChanged('gItemDraftOpen', true); };
(sc.taken || []).forEach(name => {
  rl.text = 'ROUND ' + Math.max(1, sc.round - 1); count.text = 'CHOICE 1 OF 3';
  const c = card({ name, cls: [] });
  set([c, card({ name: 'Extra Charge', cls: [] }), card({ name: 'Healing Rite', cls: [] })]);
  flushDraft(); c._cls.push('selected'); flushDraft(); set([]); flushDraft();
});
rl.text = 'ROUND ' + sc.round; count.text = 'CHOICE ' + sc.choice + ' OF 3';
const cards = sc.cards.map(card); set(cards); flushDraft();
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const html = p => {
  const tag = p.paneltype === 'Label' ? 'span' : p.paneltype === 'Image' ? 'img' : 'div';
  return `<${tag}${p.id ? ` id="${p.id}"` : ''} class="${p._cls.join(' ')}">${p.paneltype === 'Label' ? esc(p.text || '') : ''}${p._kids.map(html).join('')}</${tag}>`;
};
const pos = [[335, 475], [760, 228], [1185, 475]];
const out = sbc.map(html).join('') + cards.map((c, i) => `<div class="Card ${c._cls.join(' ')}" style="left:${pos[i][0]}px;top:${pos[i][1]}px">${c._kids.filter(k => k.id.startsWith('Sbc')).map(html).join('')}</div>`).join('');
fs.writeFileSync(scratch + '/dom.html', out);
fs.writeFileSync(scratch + '/rootcls.txt', root._cls.join(' '));
console.log('root:', root._cls.join(' '));
