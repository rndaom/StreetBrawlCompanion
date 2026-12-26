// Runs the real sbc_core.js, sbc_store.js and sbc_draft.js against fake panels built from the mod's own layout parts
// (skeleton.json), and writes the marks they made as HTML.
const fs = require('fs'), vm = require('vm');
const [, , work, scenario, size = '1920'] = process.argv;
const width = +size;
function P(type, id = '', cls = [], kids = [], text = '') {
  const p = {
    paneltype: type, id, text, visible: true, IsValid: () => true,
    BHasClass: c => p.cls.includes(c),
    SetHasClass: (c, on) => { p.cls = p.cls.filter(x => x !== c); if (on) p.cls.push(c); },
    GetChildCount: () => p.kids.length, GetChild: i => p.kids[i], GetParent: () => p.up || null,
    GetAttributeString: (n, d) => d, SetAttributeString: () => {},
    RemoveAndDeleteChildren: () => { p.kids = []; }, DeleteAsync: () => {}, SetImage: s => { p.src = s; },
    SetPanelEvent: () => {}, BLoadLayout: () => {},
    FindChildTraverse(i) { for (const k of p.kids) { if (k.id === i) return k; const r = k.FindChildTraverse(i); if (r) return r; } return null; },
    FindChildrenWithClassTraverse: c => p.kids.flatMap(k => [...(k.cls.includes(c) ? [k] : []), ...k.FindChildrenWithClassTraverse(c)]),
  };
  p.cls = [...cls];
  p.style = {};
  p.kids = [];
  kids.forEach(k => add(p, k));
  return p;
}
const add = (parent, k) => { k.up = parent; parent.kids.push(k); return k; };
const ENGLISH = { '#Citadel_HeroBuilds_AP_Next_Indicator': 'Recommended', '#item_info_imbue': 'Imbue', '#Citadel_Ability_IsImbued': 'Imbued' };
const localize = text => ENGLISH[text] || text;
const fromSkeleton = n => P(n.type, n.id, n.cls, n.kids.map(fromSkeleton), localize(n.text));
const skeleton = JSON.parse(fs.readFileSync(work + '/skeleton.json'));
const scene = JSON.parse(fs.readFileSync(scenario));
const label = (id, text, cls) => P('Label', id, cls, [], text);

const card = c => P('CitadelItemDraftOption', '', ['DraftOption', ...(c.cls || [])],
  [...skeleton.optionFirst.map(fromSkeleton), label('ItemName', c.name), ...skeleton.optionLast.map(fromSkeleton)]);
const player = (cls, hero) => { const b = P('CitadelHeroBadge', 'HeroBadge'); b.heroid = hero; return P('CitadelHudTopBarPlayer', '', cls, [b]); };
const icons = [0, 1, 2, 3].map(i => P('CitadelAbilityIcon', 'slot_signature_' + (i + 1), [], [
  ...skeleton.abilityIcon.map(fromSkeleton),
  P('CitadelHudAbilityUpgradePips', '', [], [P('Panel', 'AbilityUpgradePips', [], [1, 2, 3].map(t =>
    P('Panel', 'AbilityUnlock' + t, (scene.ranks || [0, 0, 0, 0])[i] >= t ? ['hasAbilityUpgrade'] : [])))]),
]));
const options = P('Panel', 'OptionsContainer'), count = label('CountLabel', '');
const reroll = P('Panel', 'ReRollPanel', [], [P('Button', 'ReRollButton'), label('ReRollCount', (scene.rerolls || 0) + ' Re-Roll Remaining')]);
const root = P('CitadelItemDraftPanel', 'ItemDraft', [], [count, options, reroll]);
const hud = P('CitadelHud', 'Hud', ['gStreetBrawl'], [
  P('CitadelHudTopBar', 'TopBar', [], [
    P('Panel', 'StretBrawlContainer', [], [label('', 'ROUND ' + (scene.round || 1), ['roundTitle'])]),
    P('CitadelHudTopBarTeam', 'A', [], [player(['LocalPlayer'], scene.hero)]),
    P('CitadelHudTopBarTeam', 'B', [], scene.enemies.map(e => player([], e))),
  ]),
  root,
  P('Panel', 'AbilitiesContainer', [], [P('Panel', 'hud_signature', [], icons), P('Panel', 'APContainer', [], [label('', String(scene.ap ?? 0), ['APCurrencyAmount'])])]),
]);

const handlers = {};
const ctx = vm.createContext({ $: {
  GetContextPanel: () => root, Localize: localize,
  Msg: m => { if (/failed|marks:/.test(m)) console.log(m); },
  Schedule: () => 1, CancelScheduled: () => {}, RegisterEventHandler: () => {}, DispatchEvent: () => {},
  RegisterForUnhandledEvent: (event, f) => { handlers[event] = f; },
  CreatePanel: (type, parent, id) => add(parent, P(type, id)),
} });
const run = code => vm.runInContext(code, ctx);
run('var clock = 1e9; Date.now = function () { return clock; };');
for (const file of ['mod/dist/sbc_core.js', 'mod/src/sbc_store.js']) run(fs.readFileSync(file, 'utf8'));
// A scene can fix the call it shows, so its picture does not change with the statistics.
ctx.scene = scene;
run(`SbcCore = Object.assign({}, SbcCore, { debug: true });
  if (scene.advice) { var advise = SbcCore.advise; SbcCore.advise = function (input) { return Object.assign(advise(input), scene.advice); }; }
  if (scene.next !== undefined) SbcCore.abilityAdvice = function () { return { ranksRead: true, next: scene.next }; };
  SbcStore.set(null, scene.settings || {});`);
run(fs.readFileSync('mod/src/sbc_draft.js', 'utf8'));
const read = () => { for (let i = 0; i < 2; i++) { handlers.GlobalClassChanged('gItemDraftOpen', true); run('clock += 500'); } };
const deal = cards => { options.kids = []; cards.forEach(c => add(options, c)); return cards; };
const take = name => { const c = deal([name, 'Extra Charge', 'Healing Rite'].map(n => card({ name: n }))); read(); c[0].cls.push('selected'); read(); };
(scene.taken || []).forEach((name, i) => { count.text = `CHOICE ${i + 1} OF 20`; take(name); });
count.text = scene.choice ? `CHOICE ${scene.choice} OF 3` : 'CHOICE 20 OF 20';
root.SetHasClass('christmas', !!scene.broker);
let cards = [];
if (scene.cards) { cards = deal(scene.cards.map(card)); read(); } else {
  if (scene.imbue) take(scene.imbue);
  deal([]);
  handlers.GlobalClassChanged('gItemDraftOpen', false);
  if (scene.tab) handlers.GlobalClassChanged('gScoreboardOpen', true);
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const html = p => {
  const image = p.src ? ` data-src="${esc(p.src)}"` : '';
  return `<div${p.id ? ` id="${p.id}"` : ''} class="${p.paneltype} ${p.cls.join(' ')}"${image}>${esc(p.paneltype === 'Label' ? p.text : '')}${p.kids.map(html).join('')}</div>`;
};
const ours = kids => kids.filter(k => k.id.startsWith('Sbc')).map(html);
const split = skeleton.optionFirst.length;
fs.writeFileSync(work + '/marks.json', JSON.stringify({
  page: scene.page || '', root: root.cls.join(' '),
  cards: cards.map(c => ({ cls: c.cls.join(' '), under: ours(c.kids).slice(0, split).join(''), over: ours(c.kids).slice(split).join('') })),
  reroll: root.cls.includes('SbcRerollOn') ? ours(reroll.FindChildTraverse('ReRollButton').kids).join('') : '',
  icons: icons.map(icon => ({ cls: icon.cls.join(' '), marks: ours(icon.kids).join(''), pips: [1, 2, 3].map(t => icon.FindChildTraverse('AbilityUnlock' + t).cls.join(' ')) })),
}));

// Plain stand-ins for the game's own parts, at the places its style sheets put them. The height is always 1080, so only
// the width changes with the screen shape; everything here stays centred.
const mid = width / 2;
const box = (x, y, w, h, text, css = '', inner = '') => `<div class="stock" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;${css}">${esc(text)}${inner}</div>`;
const tint = { isWeapon: '#EC9719', isArmor: '#7BBA1D', isTech: '#CE90FF' };
const places = scene.broker ? [[-626, 475], [-200, 298], [226, 475]] : [[-626, 475], [-200, 228], [226, 475]];
fs.writeFileSync(work + '/stock.html', scene.cards
  ? scene.cards.map((c, i) => {
    const colour = scene.broker ? '#C9B37A' : tint[c.cls[0]];
    return `<div class="card" style="left:${mid + places[i][0]}px;top:${places[i][1]}px"><div class="body">`
      + box(30, 30, 340, 340, '', `border:6px solid ${colour};border-radius:50%;background:#1a1420`)
      + box(130, 95, 140, 140, '', `border:3px solid ${colour};border-radius:5px`) + box(30, 245, 340, 55, c.name, 'font-size:34px') + '</div></div>';
  }).join('') + box(mid - 105, 684, 211, 67, 'Use Re-Roll', 'border:2px solid #998;border-radius:34px;font-size:28px', '<div id="reroll-button" style="position:absolute;inset:-2px"></div>')
  : [0, 1, 2, 3].map(i => {
    const x = mid - 134 + 89 * i, y = i === 1 || i === 2 ? 1006 : 1021;
    return `<div class="abil" style="left:${x - 48.6}px;top:${y - 48.6}px"><div class="disc" style="background:#E8E4EA;border-radius:50%;inset:8px"></div><div class="ring"></div></div>`
      + (scene.tab ? [926, 905, 884].map(top => `<div class="pip" style="left:${x - 41}px;top:${top}px"><div class="fill next"></div></div>`).join('') : '');
  }).join(''));
