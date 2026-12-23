// Runs the real sbc_draft.js + sbc_store.js against fake panels built from the real layout skeleton, and writes HTML.
const fs = require('fs'), vm = require('vm');
const [, , scratch, scenario, width = '1920'] = process.argv;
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
  P('Panel', 'SbcCardNotes', ['SbcEmpty'], [L('SbcMainNote'), L('SbcBonusOne'), L('SbcBonusTwo')]),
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
if (sc.settings) vm.runInContext(`SbcStore.set(null, ${JSON.stringify(sc.settings)});`, ctx);
set([]);
vm.runInContext(fs.readFileSync('mod/src/sbc_draft.js', 'utf8'), ctx);
const flushDraft = () => { if (handlers.GlobalClassChanged) handlers.GlobalClassChanged('gItemDraftOpen', true); };
(sc.taken || []).forEach(name => {
  rl.text = 'ROUND ' + Math.max(1, sc.round - 1); count.text = 'CHOICE 1 OF 3';
  const c = card({ name, cls: [] });
  set([c, card({ name: 'Extra Charge', cls: [] }), card({ name: 'Healing Rite', cls: [] })]);
  flushDraft(); c._cls.push('selected'); flushDraft(); set([]); flushDraft();
});
root.SetHasClass('christmas', !!sc.broker);
rl.text = 'ROUND ' + sc.round; count.text = 'CHOICE ' + sc.choice + ' OF 3';
const cards = sc.cards.map(card); set(cards);
if (sc.hover !== undefined) cards[sc.hover].BHasHoverStyle = () => true;
flushDraft();
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const html = p => {
  const tag = p.paneltype === 'Label' ? 'span' : p.paneltype === 'Image' ? 'img' : 'div';
  return `<${tag}${p.id ? ` id="${p.id}"` : ''} class="${p._cls.join(' ')}">${p.paneltype === 'Label' ? esc(p.text || '') : ''}${p._kids.map(html).join('')}</${tag}>`;
};
// Panorama's height is always 1080, so only the width changes with the screen shape. The cards stay centred.
const mid = width / 2;
const pos = sc.broker ? [[mid - 626, 415], [mid - 200, 238], [mid + 226, 415]] : [[mid - 626, 475], [mid - 200, 228], [mid + 226, 475]];
const out = sbc.map(html).join('') + cards.map((c, i) => `<div class="Card ${c._cls.join(' ')}" style="left:${pos[i][0]}px;top:${pos[i][1]}px">${c._kids.filter(k => k.id.startsWith('Sbc')).map(html).join('')}</div>`).join('');
fs.writeFileSync(scratch + '/dom.html', out);

// Plain stand-ins for the game's own parts, at the places its style sheets put them, for scenes without a screenshot.
const stock = (x, y, w, h, text, css = '') => `<div style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;${css}">${text}</div>`;
const tint = { isWeapon: '#ffb13d', isArmor: '#8ce043', isTech: '#d49eff' };
const cardStock = (c, i) => {
  const [x, y] = pos[i], colour = tint[c.cls[0]];
  return stock(x + 15, y + 15, 370, 370, '', `border:6px solid ${colour};border-radius:50%;background:#1a1420`)
    + stock(x + 130, y + 95, 140, 140, '', `border:3px solid ${colour};border-radius:5px`)
    + stock(x + 230, y + 95, 40, 40, c.tier || '', `background:${colour};color:#111`)
    + stock(x + 30, y + 245, 340, 55, esc(c.name), 'font:700 34px GOracle,sans-serif')
    + (c.cls.includes('isEnhanced') ? stock(x + 120, y + 296, 160, 40, 'ENHANCED', 'color:#6cf') : '');
};
const heading = sc.broker
  ? stock(mid + (width < 1800 ? 30 : 0) - 800, 190, 550, 150, 'THE BROKER', 'font:700 90px GOracle,sans-serif;rotate:-8deg;border:1px solid #fff')
    + stock(mid + (width < 1800 ? 30 : 0) - 700, 350, 400, 32, 'INVULNERABLE FOR 0:25', 'rotate:-8deg;background:#0e100c')
    + stock(mid + (width < 1800 ? 30 : 0) + 230, 160, 570, 150, 'Broker description', 'background:#0e100c80;border:1px solid #fff')
  : stock(Math.max(0, mid - 900) + (width < 1800 ? 30 : 0) + 12, 196, 420, 70, 'SELECT ITEMS', 'font:700 60px GOracle,sans-serif')
    + stock(Math.max(0, mid - 900) + (width < 1800 ? 30 : 0) + 15, 278, 230, 44, count.text, 'font:36px GOracle,sans-serif;color:#fc48fc');
fs.writeFileSync(scratch + '/stock.html', heading + sc.cards.map(cardStock).join('')
  + stock(mid - 106, 684, 212, 68, 'Use Re-Roll', 'border:2px solid #998;border-radius:34px') + stock(mid - 100, 768, 200, 22, rr.text)
  + (sc.broker ? stock(mid - 90, 810, 180, 50, 'Skip', 'border:2px solid #a44;border-radius:25px') : ''));
fs.writeFileSync(scratch + '/rootcls.txt', root._cls.join(' '));
console.log('root:', root._cls.join(' '));
