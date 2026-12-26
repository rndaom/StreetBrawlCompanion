import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MOD_SETTINGS } from '../src/mod/settings';

const load = (file: string) => import(pathToFileURL(path.resolve(process.cwd(), file)).href);
const { decodeKv3, readResourceBlocks } = await load('scripts/lib/kv3.mjs') as {
  decodeKv3(buf: Buffer): unknown; readResourceBlocks(buf: Buffer): { blocks: { type: string; data: Buffer }[] };
};
const { readVpkIndex, vpkRead, vpkWrite } = await load('scripts/lib/vpk.mjs') as {
  readVpkIndex(file: string): { entries: Map<string, unknown> }; vpkRead(file: string, want: string): Buffer; vpkWrite(files: Record<string, Buffer>): Buffer;
};
const { buildMod, bundleCore, checkAddonCollisions } = await load('scripts/build-mod.mjs') as {
  buildMod(options: { debug?: boolean; writeManifest?: boolean }): Promise<unknown>;
  bundleCore(out: string, debug?: boolean): Promise<void>;
  checkAddonCollisions(dir: string, target: string, files: string[]): string[];
};

const VPK = path.resolve('mod/dist/street_brawl_companion_dir.vpk');
const hasVpk = fs.existsSync(VPK);
const RELEASE = 'https://github.com/rndaom/StreetBrawlCompanion/releases/tag/v9.9.0';
const PAGE = 'panorama/layout/sbc_settings.vxml_c';

interface AstNode { eType: string; name?: string; child?: { name?: string }; vecChildren?: AstNode[] }
const settingsPage = () => (decodeKv3(readResourceBlocks(vpkRead(VPK, PAGE)).blocks.find(b => b.type === 'LaCo')!.data) as { m_AST: { m_pRoot: AstNode } })
  .m_AST.m_pRoot.vecChildren!.find(k => k.eType === 'PANEL')!;
const script = (name: string) => readResourceBlocks(vpkRead(VPK, `panorama/scripts/${name}.vjs_c`)).blocks.find(b => b.type === 'DATA')!.data.toString('utf8');

class Panel {
  kids: Panel[] = [];
  parent: Panel | null = null;
  classes = new Set<string>();
  events: Record<string, () => void> = {};
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  text = '';
  hittest = true;
  hittestchildren = true;
  selected = false;
  alive = true;
  slider: { min: number; max: number; value: number; mousedown: boolean } | null = null;
  constructor(public game: Game, public paneltype: string, public id = '', classes = '', kids: Panel[] = []) {
    classes.split(/\s+/).filter(Boolean).forEach(c => this.classes.add(c));
    kids.forEach(k => this.add(k));
    if (paneltype === 'Slider' && game.sliders) this.slider = { min: 0, max: 1, value: 0, mousedown: false };
  }
  add(p: Panel) { p.parent = this; this.kids.push(p); return p; }
  IsValid() { return this.alive; }
  BHasClass(c: string) { return this.classes.has(c); }
  AddClass(c: string) { this.classes.add(c); }
  SetHasClass(c: string, on: boolean) { if (on) this.classes.add(c); else this.classes.delete(c); }
  GetParent() { return this.parent; }
  GetChildCount() { return this.kids.length; }
  GetChild(i: number) { return this.kids[i]; }
  all(): Panel[] { return this.kids.flatMap(k => [k, ...k.all()]); }
  FindChildTraverse(id: string) { return this.all().find(p => p.id === id) ?? null; }
  FindChildrenWithClassTraverse(c: string) { return this.all().filter(p => p.classes.has(c)); }
  GetAttributeString(k: string, d: string) { return this.attrs[k] ?? d; }
  SetAttributeString(k: string, v: string) { this.attrs[k] = v; }
  SetPanelEvent(name: string, fn: () => void) { this.events[name] = fn; }
  MoveChildBefore(a: Panel, b: Panel) { this.kids = this.kids.filter(k => k !== a); this.kids.splice(this.kids.indexOf(b), 0, a); }
  DeleteAsync() { this.alive = false; if (this.parent) this.parent.kids = this.parent.kids.filter(k => k !== this); }
  ClearPropertyFromCode(name: string) { if (name === 'z-index') delete this.style.zIndex; }
  SetAcceptsFocus() {}
  SetFocus() { this.game.focus = this; }
  BHasKeyFocus() { return this.game.focus === this; }
  BHasDescendantKeyFocus() { return this.all().includes(this.game.focus!); }
  SetSelected(on: boolean) { if (on) this.parent!.kids.forEach(k => { k.selected = false; }); this.selected = on; }
  get min() { return this.slider!.min; } set min(v) { this.slider!.min = v; }
  get max() { return this.slider!.max; } set max(v) { this.slider!.max = v; }
  get value() { return this.slider?.value ?? NaN; }
  get mousedown() { return this.slider?.mousedown ?? false; }
  SetValueNoEvents(v: number) { this.slider!.value = Math.max(this.slider!.min, Math.min(this.slider!.max, v)); }
  SetURL(url: string) { this.game.request(this, url); }
  BLoadLayout() {
    // As in the game: only the children of the layout's root arrive, and the panel keeps its own id.
    if (!this.game.layoutLoads) return;
    const create = (node: AstNode): Panel => {
      const attrs: Record<string, string> = {};
      node.vecChildren?.filter(c => c.eType === 'PANEL_ATTRIBUTE').forEach(c => { attrs[c.name!] = c.child?.name ?? ''; });
      const p = new Panel(this.game, node.name!, attrs.id, attrs.class, node.vecChildren?.filter(c => c.eType === 'PANEL').map(create));
      p.text = attrs.text ?? '';
      return p;
    };
    settingsPage().vecChildren!.filter(c => c.eType === 'PANEL').forEach(c => this.add(create(c)));
  }
  /** A click, if the panel can be reached at all. */
  click() {
    for (let p = this.parent; p; p = p.parent) if (!p.hittestchildren) return;
    this.events.onactivate?.();
  }
}

class Game {
  sliders = true;
  layoutLoads = true;
  focus: Panel | null = null;
  saved: string | null = null;
  update: Record<string, string> | null = null;
  dispatched: unknown[][] = [];
  timers: { id: number; at: number; run: () => void }[] = [];
  now = 0;
  nextTimer = 1;
  titles = new Map<Panel, (p: Panel, title: string) => void>();
  unhandled: ((name: string) => void)[] = [];
  hud!: Panel; escape!: Panel; menu!: Panel; sub!: Panel; hero!: Panel; party!: Panel;
  ctx!: vm.Context;

  request(p: Panel, url: string) {
    const reply = this.titles.get(p)!;
    if (!url.includes('#')) { reply(p, 'SBC_READY'); return; }
    const req = JSON.parse(decodeURIComponent(url.split('#')[1]!)) as { id: number; op: string; value?: string };
    const send = (body: object) => reply(p, 'SBC:' + JSON.stringify({ id: req.id, ...body }));
    if (req.op === 'set') { this.saved = req.value!; send({ ok: true }); }
    else send({ value: req.op === 'get' ? this.saved : this.update });
  }

  start(extraLines: string[] = []) {
    const P = (type: string, id = '', cls = '', kids: Panel[] = []) => new Panel(this, type, id, cls, kids);
    this.hero = P('Button', 'changehero', 'nav_menu_item primary');
    this.sub = P('Panel', 'SubOptions', '', [
      P('Panel', '', 'FeedbackRow', [P('Button', 'PlayerFeedback', 'nav_menu_item minor')]),
      ...extraLines.map(id => P('Panel', '', '', [P('Button', id, 'nav_menu_item minor')])),
      P('Panel', '', 'SettingsRow', [P('Button', 'settings', 'nav_menu_item minor'), P('Button', 'QuickMute', 'nav_menu_item minor')]),
      P('Panel', '', 'XmasSnowCapsExit'), P('Button', 'quit'),
    ]);
    this.menu = P('Panel', 'Menu', '', [P('Panel', 'ContextualMenu'), P('Button', 'play', 'nav_menu_item primary'), this.hero, this.sub]);
    this.escape = P('CitadelHudEscapeMenu', 'EscapeMenu', '', [P('Panel', 'LeftStripe', '', [this.menu])]);
    this.party = P('Panel', 'CitadelPartyContainer');
    this.hud = P('CitadelHud', 'Hud', '', [this.escape, this.party]);
    this.ctx = vm.createContext({
      $: {
        GetContextPanel: () => this.hud, Msg: () => {},
        Schedule: (delay: number, run: () => void) => { this.timers.push({ id: this.nextTimer, at: this.now + delay, run }); return this.nextTimer++; },
        CancelScheduled: (id: number) => { this.timers = this.timers.filter(t => t.id !== id); },
        RegisterForUnhandledEvent: (_: string, fn: (name: string) => void) => { this.unhandled.push(fn); },
        RegisterEventHandler: (_: string, p: Panel, fn: (p: Panel, title: string) => void) => { this.titles.set(p, fn); },
        DispatchEvent: (...args: unknown[]) => { this.dispatched.push(args); if (args[0] === 'DropInputFocus') this.focus = null; },
        CreatePanel: (type: string, parent: Panel, id: string) => parent.add(P(type, id)),
      },
    });
    for (const name of ['sbc_core', 'sbc_store', 'sbc_settings_ui']) vm.runInContext(script(name), this.ctx);
    this.js('SbcStore.load()');
    return this;
  }
  js(code: string) { return vm.runInContext(code, this.ctx) as unknown; }
  wait(seconds: number) {
    const end = this.now + seconds;
    for (;;) {
      const next = this.timers.filter(t => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.now = Math.max(this.now, next.at);
      this.timers = this.timers.filter(t => t !== next);
      next.run();
    }
    this.now = end;
  }
  showMenu(on: boolean) { this.hud.SetHasClass('ShowEscapeMenu', on); this.unhandled.forEach(fn => fn('ShowEscapeMenu')); }
  open() { this.showMenu(true); this.find('SbcMenuButton').click(); this.wait(0.05); return this; }
  find(id: string) { return this.hud.FindChildTraverse(id)!; }
  row(key: string) { return this.find(`SbcRow_${key}`); }
  toggle(key: string) { return this.row(key).FindChildrenWithClassTraverse('SbcToggle')[0]!; }
  choices(key: string) { return this.row(key).FindChildrenWithClassTraverse('SbcChoices')[0]!.kids; }
  undo(key: string) { return this.row(key).FindChildrenWithClassTraverse('SettingsRowResetButton')[0]!; }
  get settings() { return JSON.parse(this.js('JSON.stringify(SbcStore.get())') as string) as Record<string, unknown>; }
  get stored() { return JSON.parse(this.saved!) as Record<string, unknown>; }
  get isOpen() { return this.hud.FindChildTraverse('SbcSettingsHost')?.BHasClass('SbcOpen') ?? false; }
}

const SWITCHES = ['recommendItems', 'showReason', 'showReroll', 'showTeamItems', 'recommendUpgrades', 'recommendImbues', 'animations'] as const;

describe.skipIf(!hasVpk)('settings page (from the built VPK)', () => {
  it('lists every setting once, in three groups, with one tooltip', () => {
    const game = new Game().start().open();
    const texts = (cls: string) => game.find('SbcSettingsPage').FindChildrenWithClassTraverse(cls).map(p => p.text);
    expect(texts('SettingsSectionSubtitle')).toEqual(['Draft', 'Abilities', 'Display']);
    expect(texts('SettingLabel')).toEqual(['Recommend items', 'Active items', 'Show reason', 'Recommend re-rolls', 'Show everyone\u2019s items',
      'Recommend upgrades', 'Recommend imbues', 'Animations', 'Size']);
    const rows = game.find('SbcSettingsPage').FindChildrenWithClassTraverse('SettingsRow');
    expect(rows.map(r => r.id.slice(7)).sort()).toEqual(Object.keys(DEFAULT_MOD_SETTINGS).filter(k => k !== 'v' && k !== 't').sort());
    rows.forEach(r => r.events.onmouseover!());
    const tips = game.dispatched.filter(d => d[0] === 'UIShowTextTooltipStyled');
    expect(tips.map(d => [(d[1] as Panel).id, d[2]])).toEqual([['SbcRow_maxActiveItems', 'The most items with a button to press it will recommend.']]);
  });

  it.each(SWITCHES)('switches %s at once, saves it and restores it with its arrow', key => {
    const game = new Game().start().open();
    const usual = DEFAULT_MOD_SETTINGS[key];
    expect(game.row(key).BHasClass('SbcOn')).toBe(usual);
    expect(game.row(key).BHasClass('SettingsRowModified')).toBe(false);
    game.toggle(key).click();
    expect(game.settings[key]).toBe(!usual);
    expect(game.stored).toMatchObject({ v: 2, [key]: !usual });
    expect(JSON.parse(game.hud.attrs.SbcSettingsSession!)).toMatchObject({ [key]: !usual });
    expect(game.row(key).BHasClass('SbcOn')).toBe(!usual);
    expect(game.row(key).BHasClass('SettingsRowModified')).toBe(true);
    game.undo(key).click();
    expect(game.settings[key]).toBe(usual);
    expect(game.stored[key]).toBe(usual);
    expect(game.row(key).BHasClass('SettingsRowModified')).toBe(false);
  });

  it('chooses the number of active items', () => {
    const game = new Game().start().open();
    const selected = () => game.choices('maxActiveItems').findIndex(b => b.selected);
    expect(selected()).toBe(4);
    for (const n of [0, 1, 2, 3]) {
      game.choices('maxActiveItems')[n]!.click();
      expect(game.stored.maxActiveItems).toBe(n);
      expect(selected()).toBe(n);
      expect(game.row('maxActiveItems').BHasClass('NotDefaultValue')).toBe(true);
    }
    game.undo('maxActiveItems').click();
    expect(game.settings.maxActiveItems).toBe(4);
    expect(selected()).toBe(4);
  });

  it('sets the size with the slider in steps of 5', () => {
    const game = new Game().start().open();
    const slider = game.find('Slider').slider!;
    const shown = () => game.row('uiScale').FindChildrenWithClassTraverse('SbcSizeValue')[0]!.text;
    expect([slider.min, slider.max, slider.value, shown()]).toEqual([85, 120, 100, '100%']);
    Object.assign(slider, { mousedown: true, value: 111.7 });
    game.wait(0.2);
    expect(game.stored.uiScale).toBe(110);
    expect(shown()).toBe('110%');
    expect(slider.value).toBe(111.7);
    slider.mousedown = false;
    game.wait(0.2);
    expect(slider.value).toBe(110);
    game.undo('uiScale').click();
    expect([slider.value, shown(), game.settings.uiScale]).toEqual([100, '100%', 100]);
  });

  it('offers the sizes as choices when a script cannot use the slider', () => {
    const game = new Game();
    game.sliders = false;
    game.start().open();
    expect(game.row('uiScale').BHasClass('SbcNoSlider')).toBe(true);
    const sizes = game.choices('uiScale');
    expect(sizes).toHaveLength(8);
    sizes[0]!.click();
    expect(game.stored.uiScale).toBe(85);
    sizes[7]!.click();
    expect(game.stored.uiScale).toBe(120);
  });

  it('greys out what needs Recommend items while that is off', () => {
    const game = new Game().start().open();
    const off = () => game.find('SbcSettingsPage').FindChildrenWithClassTraverse('SbcOff').map(r => r.id.slice(7));
    expect(off()).toEqual([]);
    game.toggle('recommendItems').click();
    expect(off()).toEqual(['maxActiveItems', 'showReason', 'showReroll']);
    game.toggle('showReason').click();
    game.choices('maxActiveItems')[1]!.click();
    expect(game.settings).toMatchObject({ showReason: true, maxActiveItems: 4 });
    game.toggle('recommendItems').click();
    expect(off()).toEqual([]);
    game.toggle('showReason').click();
    expect(game.settings.showReason).toBe(false);
  });

  it('restores all defaults', () => {
    const game = new Game().start().open();
    game.toggle('animations').click();
    game.toggle('showTeamItems').click();
    game.choices('maxActiveItems')[0]!.click();
    game.find('SbcResetAll').click();
    expect({ ...game.settings, t: 0 }).toEqual(DEFAULT_MOD_SETTINGS);
    expect({ ...game.stored, t: 0 }).toEqual(DEFAULT_MOD_SETTINGS);
    expect(game.find('SbcSettingsPage').FindChildrenWithClassTraverse('SettingsRowModified')).toEqual([]);
  });

  it('carries a version 1 save over and rewrites it as version 2', () => {
    const game = new Game();
    game.saved = JSON.stringify({ v: 1, t: 123, enabled: true, maxActiveItems: 2, showReroll: false, reasonDetail: 'pick', showTeamItems: true,
      matchReview: true, tabAbilityGuide: false, apReminder: false, animations: 'reduced', uiScale: 115, debugProbe: true });
    game.start();
    const expected = { v: 2, t: 123, recommendItems: true, maxActiveItems: 2, showReason: false, showReroll: false, showTeamItems: false,
      recommendUpgrades: false, recommendImbues: true, animations: false, uiScale: 115 };
    expect(game.settings).toEqual(expected);
    expect(game.stored).toEqual(expected);
  });

  it('leaves a version 2 save as it is', () => {
    const game = new Game();
    game.saved = JSON.stringify({ ...DEFAULT_MOD_SETTINGS, t: 5, animations: false });
    const before = game.saved;
    game.start();
    expect(game.settings.animations).toBe(false);
    expect(game.saved).toBe(before);
  });

  it('shows the version, the statistics date and a newer release on one line', () => {
    const version = (JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string }).version;
    const line = (game: Game) => ['SbcVersion', 'SbcStats', 'SbcUpdateText'].map(id => {
      const p = game.find(id);
      return p.BHasClass('SbcEmpty') || p.parent!.BHasClass('SbcEmpty') ? null : p.text;
    });
    const plain = new Game().start();
    plain.js('SbcCore = Object.assign({}, SbcCore, { statsThrough: undefined })');
    expect(line(plain.open())).toEqual([`Version ${version}`, null, null]);

    const game = new Game();
    game.update = { version: '9.9.0', clientVersion: '9999', releaseUrl: RELEASE };
    game.start();
    game.js('SbcCore = Object.assign({}, SbcCore, { statsThrough: "2026-12-04T10:00:00.000Z" })');
    expect(line(game.open())).toEqual([`Version ${version}`, 'Stats through Dec 4', 'Version 9.9.0 available']);
    game.find('SbcUpdateOpen').click();
    game.find('SbcUpdateCopy').click();
    expect(game.dispatched).toContainEqual(['ExternalBrowserGoToURL', RELEASE]);
    expect(game.dispatched).toContainEqual(['CopyStringToClipboard', RELEASE, '']);
    expect(game.find('SbcUpdateCopyLabel').text).toBe('Copied');
    game.wait(2.1);
    expect(game.find('SbcUpdateCopyLabel').text).toBe('Copy link');

    const rebuilt = new Game();
    rebuilt.update = { version, clientVersion: '99999' };
    expect(line(rebuilt.start().open())[2]).toBe('Update available');
  });

  it('closes by Escape, Back, a click outside and with the menu, and gives the focus back', () => {
    const game = new Game().start();
    game.showMenu(true);
    game.focus = game.find('SbcMenuButton');
    const closers = [
      () => game.find('SbcSettingsHost').events.oncancel!(),
      () => game.find('SbcBack').click(),
      () => game.find('SbcBackdrop').click(),
    ];
    for (const closer of closers) {
      game.find('SbcMenuButton').click();
      game.wait(0.05);
      expect(game.isOpen).toBe(true);
      expect(game.focus!.id).toBe('SbcSettingsHost');
      expect(game.party.style.zIndex).toBe('-1');
      closer();
      expect(game.isOpen).toBe(false);
      expect(game.focus!.id).toBe('EscapeMenu');
      expect(game.party.style.zIndex).toBeUndefined();
      game.wait(0.3);
      expect(game.find('SbcSettingsHost').BHasClass('SbcClosed')).toBe(true);
    }
    game.find('SbcMenuButton').click();
    game.wait(0.05);
    game.find('SbcSettingsPage').click();
    expect(game.isOpen).toBe(true);
    game.showMenu(false);
    expect(game.isOpen).toBe(false);
    expect(game.focus).toBeNull();
    // The menu can also go away without the event.
    game.open();
    game.hud.SetHasClass('ShowEscapeMenu', false);
    game.wait(0.2);
    expect(game.isOpen).toBe(false);
  });

  it('takes no focus when the menu had none, and stays closed outside the menu', () => {
    const game = new Game().start();
    game.find('SbcMenuButton').click();
    expect(game.hud.FindChildTraverse('SbcSettingsHost')).toBeNull();
    game.open();
    expect(game.isOpen).toBe(true);
    expect(game.focus).toBeNull();
  });

  it('opens one page however often it is asked to, and none if the layout does not load', () => {
    const game = new Game().start().open();
    game.find('SbcMenuButton').click();
    game.wait(1);
    game.showMenu(false);
    game.wait(1);
    game.open();
    expect(game.hud.all().filter(p => p.id === 'SbcSettingsHost')).toHaveLength(1);
    expect(game.isOpen).toBe(true);

    const broken = new Game();
    broken.layoutLoads = false;
    broken.start().open();
    expect(broken.hud.FindChildTraverse('SbcSettingsHost')).toBeNull();
  });

  it('adds one line above Settings and raises what stands above the lines', () => {
    const game = new Game().start();
    game.showMenu(true);
    game.showMenu(false);
    game.showMenu(true);
    const lines = (g: Game) => g.sub.FindChildrenWithClassTraverse('nav_menu_item').map(p => p.id);
    expect(lines(game)).toEqual(['PlayerFeedback', 'SbcMenuButton', 'settings', 'QuickMute']);
    expect(game.find('SbcMenuButton').kids.map(k => k.text)).toEqual(['STREET BRAWL']);
    expect(game.hero.style.marginBottom).toBe('312px');
    expect(game.find('play').style.transform).toBe('translateY( -32px )');

    const other = new Game().start(['HudppMenuButton']);
    expect(lines(other)).toEqual(['PlayerFeedback', 'HudppMenuButton', 'SbcMenuButton', 'settings', 'QuickMute']);
    expect(other.hero.style.marginBottom).toBe('344px');
  });

  it('leaves the Escape menu layout to other mods', () => {
    expect([...readVpkIndex(VPK).entries.keys()].filter(k => /escape_menu/.test(k))).toEqual([]);
  });
});

describe('settings defaults without the core script', () => {
  it('match DEFAULT_MOD_SETTINGS, also for a save it cannot carry over', () => {
    const context = vm.createContext({ $: { GetContextPanel: () => null } });
    vm.runInContext(fs.readFileSync('mod/src/sbc_store.js', 'utf8'), context);
    const normalize = (raw: unknown) => JSON.parse(vm.runInContext(`JSON.stringify(SbcStore.normalize(${JSON.stringify(raw)}))`, context) as string) as unknown;
    expect(normalize(null)).toEqual(DEFAULT_MOD_SETTINGS);
    expect(normalize({ v: 1, enabled: false, animations: 'off' })).toEqual(DEFAULT_MOD_SETTINGS);
    expect(normalize({ v: 2, animations: false })).toEqual({ ...DEFAULT_MOD_SETTINGS, animations: false });
  });
});

describe('debug builds and add-on checks', () => {
  const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sbc-build-'));

  it('has the diagnostics only when asked for', async () => {
    const dir = temp();
    try {
      for (const debug of [false, true]) {
        const out = path.join(dir, `core-${debug}.js`);
        await bundleCore(out, debug);
        expect(vm.runInNewContext(`${fs.readFileSync(out, 'utf8')};SbcCore.debug`)).toBe(debug);
      }
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  it('refuses to write the release manifest from a debug build', async () => {
    const before = fs.readFileSync('docs/version.json');
    await expect(buildMod({ debug: true, writeManifest: true })).rejects.toThrow(/debug build/);
    expect(fs.readFileSync('docs/version.json').equals(before)).toBe(true);
  });

  it('finds collisions in version 1 add-ons too', () => {
    const dir = temp();
    try {
      const v2 = vpkWrite({ [PAGE]: Buffer.from('x') });
      const header = Buffer.from(v2.subarray(0, 12));
      header.writeUInt32LE(1, 4);
      fs.writeFileSync(path.join(dir, 'pak25_dir.vpk'), Buffer.concat([header, v2.subarray(28)]));
      expect(vpkRead(path.join(dir, 'pak25_dir.vpk'), PAGE).toString()).toBe('x');
      expect(checkAddonCollisions(dir, 'pak30_dir.vpk', [PAGE])).toEqual([`pak25_dir.vpk shadows ${PAGE}`]);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });
});
