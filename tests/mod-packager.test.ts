import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { abilityPlan, precomputeAbilityTable } from '../src/screen/ability-plan';
import { setStreetBrawlData, streetBrawlData, type StreetBrawlData } from '../src/screen/street-brawl-data';
import { APP_CATALOG } from '../src/app/catalog';

const kv3Mod = await import(pathToFileURL(path.resolve(process.cwd(), 'scripts/lib/kv3.mjs')).href) as {
  decodeKv3(buf: Buffer): unknown;
  encodeKv3(root: unknown): Buffer;
  Kv3String: new (v: string, flag?: number) => { value: string; flag: number };
  readResourceBlocks(buf: Buffer): { blocks: { type: string; data: Buffer }[] };
  u32(v: number): { value: number };
};
const vpkMod = await import(pathToFileURL(path.resolve(process.cwd(), 'scripts/lib/vpk.mjs')).href) as {
  vpkRead(dirPath: string, wantPath: string): Buffer;
  vpkWrite(files: Record<string, Buffer>): Buffer;
};
const { decodeKv3, encodeKv3, Kv3String, readResourceBlocks, u32 } = kv3Mod;
const { vpkRead, vpkWrite } = vpkMod;

const heroNumber = (name: string) => Number(APP_CATALOG.heroes.find(h => h.name === name)!.numericId!);

describe('pure Node KV3 & VPK packager', () => {
  it('round-trips KV3 v5 structures including u32 and flagged strings', () => {
    const sample = {
      m_AST: {
        m_pRoot: {
          eType: 'ROOT',
          vecChildren: [
            { eType: 'STYLES', vecChildren: [{ eType: 'INCLUDE', child: { eType: 'REFERENCE_COMPILED', name: new Kv3String('panorama/styles/sbc.vcss', 4) } }] },
            { eType: 'PANEL', name: 'Panel', count: 42, zero: 0, one: 1, flag: true, off: false, empty: null, crc: u32(0xdeadbeef) },
          ],
        },
      },
    };
    const encoded = encodeKv3(sample);
    const decoded = decodeKv3(encoded) as typeof sample;
    expect(decoded.m_AST.m_pRoot.eType).toBe('ROOT');
    const panel = decoded.m_AST.m_pRoot.vecChildren[1] as Record<string, unknown>;
    expect(panel).toMatchObject({ name: 'Panel', count: 42, zero: 0, one: 1, flag: true, off: false, empty: null });
    expect((panel.crc as { value: number }).value).toBe(0xdeadbeef);
    const ref = (decoded.m_AST.m_pRoot.vecChildren[0] as { vecChildren: { child: { name: { value: string; flag: number } } }[] }).vecChildren[0]!.child.name;
    expect(ref.value).toBe('panorama/styles/sbc.vcss');
    expect(ref.flag).toBe(4);
  });

  it('round-trips VPK v2 archives cleanly', () => {
    const files = {
      'addoninfo.txt': Buffer.from('"AddonInfo" {}'),
      'panorama/scripts/test.vjs_c': Buffer.from('console.log(1);'),
      'panorama/styles/test.vcss_c': Buffer.from('.a { opacity: 1; }'),
    };
    const packed = vpkWrite(files);
    const tmp = path.join('/tmp', `sbc-vpk-test-${process.pid}.vpk`);
    try {
      fs.writeFileSync(tmp, packed);
      for (const [k, expected] of Object.entries(files)) {
        expect(vpkRead(tmp, k).equals(expected)).toBe(true);
      }
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  });
});

describe('precomputed ability state table parity', () => {
  it('matches unfiltered raw abilityOrders 100% identically across all 44 heroes and multiple rank states', () => {
    const original = streetBrawlData();
    const probes: number[][] = [[0, 0, 0, 0], [1, 0, 0, 0], [1, 0, 2, 0], [2, 1, 1, 0], [0, 0, 3, 3], [3, 2, 1, 1]];
    const precomputedHeroes: StreetBrawlData['heroes'] = {};
    for (const [heroId, hero] of Object.entries(original.heroes)) {
      const table = precomputeAbilityTable(hero.abilityOrders ?? []);
      precomputedHeroes[heroId] = { ...hero, abilityOrders: [], abilityTable: table } as StreetBrawlData['heroes'][string];
    }
    const swapped: StreetBrawlData = { ...original, heroes: precomputedHeroes };

    try {
      for (const heroId of Object.keys(original.heroes)) {
        for (const ranks of probes) {
          setStreetBrawlData(original);
          const expected = abilityPlan(heroId, ranks);
          setStreetBrawlData(swapped);
          const actual = abilityPlan(heroId, ranks);
          expect(actual).toEqual(expected);
        }
      }
    } finally {
      setStreetBrawlData(original);
    }
  });
});

describe('end-to-end Panorama runtime harness (extracted from built VPK)', () => {
  const vpkPath = path.resolve(process.cwd(), 'mod/dist/street_brawl_companion_dir.vpk');
  const hasVpk = fs.existsSync(vpkPath);

  function extractScript(name: string): string {
    const raw = vpkRead(vpkPath, `panorama/scripts/${name}.vjs_c`);
    const { blocks } = readResourceBlocks(raw);
    return blocks.find(b => b.type === 'DATA')!.data.toString('utf8');
  }

  function makeFakePanorama() {
    type FakePanel = {
      paneltype: string; id: string; visible: boolean; text: string; heroid?: number;
      hittest?: boolean; hittestchildren?: boolean; acceptsfocus?: boolean;
      style: Record<string, string | null>;
      _cls: string[]; _kids: FakePanel[]; _parent: FakePanel | null; _attrs: Record<string, string>;
      _events: Record<string, (() => void)[]>; _url?: string;
      IsValid(): boolean; BHasClass(c: string): boolean; AddClass(c: string): void; RemoveClass(c: string): void;
      SetHasClass(c: string, on: boolean): void; GetChildCount(): number; GetChild(i: number): FakePanel;
      GetParent(): FakePanel | null; GetAttributeString(k: string, d: string): string; SetAttributeString(k: string, v: string): void;
      RemoveAndDeleteChildren(): void; DeleteAsync(d: number): void; SetImage(s: string): void; SetScaling(s: string): void;
      SetURL(u: string): void; BLoadLayout(path: string, a: boolean, b: boolean): void;
      SetPanelEvent(ev: string, fn: () => void): void; MoveChildBefore(a: FakePanel, b: FakePanel): void;
      FindChildTraverse(id: string): FakePanel | null; FindChildrenWithClassTraverse(c: string): FakePanel[];
    };
    const panelEvents = new Map<FakePanel, Record<string, ((...a: unknown[]) => void)[]>>();
    const unhandled: Record<string, ((...a: unknown[]) => void)[]> = {};

    function P(type: string, id = '', cls: string[] = [], kids: FakePanel[] = []): FakePanel {
      const p: FakePanel = {
        paneltype: type, id, visible: true, text: '', style: {},
        _cls: [...cls], _kids: [...kids], _parent: null, _attrs: {}, _events: {},
        IsValid: () => true,
        BHasClass: c => p._cls.includes(c),
        AddClass: c => { if (!p._cls.includes(c)) p._cls.push(c); },
        RemoveClass: c => { p._cls = p._cls.filter(x => x !== c); },
        SetHasClass: (c, on) => { p._cls = p._cls.filter(x => x !== c); if (on) p._cls.push(c); },
        GetChildCount: () => p._kids.length,
        GetChild: i => p._kids[i]!,
        GetParent: () => p._parent,
        GetAttributeString: (k, d) => (k in p._attrs ? p._attrs[k]! : d),
        SetAttributeString: (k, v) => { p._attrs[k] = String(v); },
        RemoveAndDeleteChildren: () => { p._kids = []; },
        DeleteAsync: () => { if (p._parent) p._parent._kids = p._parent._kids.filter(x => x !== p); },
        SetImage: () => {}, SetScaling: () => {},
        SetURL: u => {
          p._url = u;
          const handlers = panelEvents.get(p)?.HTMLTitle ?? [];
          if (!u.includes('#')) {
            handlers.forEach(fn => fn(p, 'SBC_READY'));
          } else {
            const req = JSON.parse(decodeURIComponent(u.split('#')[1]!));
            if (req.op === 'get') handlers.forEach(fn => fn(p, `SBC:${JSON.stringify({ id: req.id, value: null })}`));
            if (req.op === 'set') handlers.forEach(fn => fn(p, `SBC:${JSON.stringify({ id: req.id, ok: true })}`));
          }
        },
        BLoadLayout: layoutPath => {
          // Simulate REAL Source 2 Panorama BLoadLayout: load the compiled .vxml_c AST root panel's CHILDREN
          // directly into `p`, preserving `p.id`! This catches any layout that relied on the XML root panel's id.
          const rel = layoutPath.replace(/^file:\/\/\{resources\}\//, 'panorama/').replace(/\.xml$/, '.vxml_c');
          const raw = vpkRead(vpkPath, rel);
          const laco = readResourceBlocks(raw).blocks.find(b => b.type === 'LaCo')!.data;
          const ast = decodeKv3(laco) as { m_AST: { m_pRoot: { vecChildren: { eType: string; name?: string; vecChildren?: unknown[] }[] } } };
          const rootPanel = ast.m_AST.m_pRoot.vecChildren.find(k => k.eType === 'PANEL')!;
          const instantiate = (node: { name?: string; vecChildren?: { eType: string; name?: string; child?: { name?: string }; vecChildren?: unknown[] }[] }): FakePanel => {
            const attrs: Record<string, string> = {};
            const childPanels: FakePanel[] = [];
            for (const ch of node.vecChildren ?? []) {
              if (ch.eType === 'PANEL_ATTRIBUTE' && ch.name) attrs[ch.name] = ch.child?.name ?? '';
              else if (ch.eType === 'PANEL') childPanels.push(instantiate(ch as typeof node));
            }
            const panel = P(node.name ?? 'Panel', attrs.id ?? '', (attrs.class ?? '').split(/\s+/).filter(Boolean), childPanels);
            if (attrs.text) panel.text = attrs.text;
            return panel;
          };
          for (const ch of (rootPanel.vecChildren ?? []) as { eType: string }[]) {
            if (ch.eType === 'PANEL') {
              const created = instantiate(ch as never);
              created._parent = p;
              p._kids.push(created);
            }
          }
        },
        SetPanelEvent: (ev, fn) => { (p._events[ev] ||= []).push(fn); },
        MoveChildBefore: (a, b) => {
          p._kids = p._kids.filter(x => x !== a);
          const idx = p._kids.indexOf(b);
          if (idx >= 0) p._kids.splice(idx, 0, a); else p._kids.push(a);
        },
        FindChildTraverse(want) {
          for (const k of p._kids) { if (k.id === want) return k; const r = k.FindChildTraverse(want); if (r) return r; }
          return null;
        },
        FindChildrenWithClassTraverse(c) {
          const out: FakePanel[] = [];
          for (const k of p._kids) { if (k._cls.includes(c)) out.push(k); out.push(...k.FindChildrenWithClassTraverse(c)); }
          return out;
        },
      };
      kids.forEach(k => { k._parent = p; });
      return p;
    }
    const L = (id: string, text: string, cls: string[] = []) => { const l = P('Label', id, cls); l.text = text; return l; };
    const card = (name: string, cls: string[] = []) => P('CitadelItemDraftOption', '', cls, [
      P('Panel', 'SbcCardHalo'), L('ItemName', name), P('Panel', 'SbcBadge', [], [L('SbcBadgeText', 'Best pick'), L('SbcBadgeEdge', '')]),
    ]);
    const sigBtn = (rank: number) => P('CitadelHudAbilityButton', '', [], [
      P('Panel', 'AbilityUpgradePips', [], [
        P('Panel', 'AbilityUnlock1', rank >= 1 ? ['hasAbilityUpgrade'] : []),
        P('Panel', 'AbilityUnlock2', rank >= 2 ? ['hasAbilityUpgrade'] : []),
        P('Panel', 'AbilityUnlock3', rank >= 3 ? ['hasAbilityUpgrade'] : []),
      ]),
      P('Panel', 'SbcAbilityMark', [], [L('SbcAbilityMarkText', '')]),
    ]);
    const modIcon = (cls: string[]) => P('CitadelModIcon', '', ['hasAbility', ...cls], [P('Panel', 'modIconContainer')]);
    const player = (cls: string[], hid: number, iconCls: string[][] = [], bRes = 10, sRes = 10) => {
      const badge = P('CitadelHeroBadge', 'HeroBadge'); badge.heroid = hid;
      const br = P('Panel', 'Stat_BulletResist', [], [L('', `${bRes}%`, ['statNumberSm'])]);
      const sr = P('Panel', 'Stat_SpiritResist', [], [L('', `${sRes}%`, ['statNumberSm'])]);
      const nw = P('Panel', 'PlayerNameNWContainer', [], [
        P('Panel', '', ['PlayerInfoContainer']),
        P('CitadelTopBarPlayerDetails', 'PlayerStatDetails', [], [br, sr]),
        P('Panel', 'PlayerAbilitiesContainer'),
        P('Panel', 'PlayerModsContainer', [], iconCls.map(c => modIcon(c))),
      ]);
      return P('CitadelHudTopBarPlayer', '', cls, [badge, nw]);
    };

    const optBox = P('Panel', 'OptionsContainer');
    const countLbl = L('CountLabel', 'CHOICE 1 OF 3');
    const rerollLbl = L('', '1 Re-Roll Remaining');
    const roundLbl = L('', 'ROUND 2');
    const sbcTree = P('Panel', 'Sbc', [], [
      P('Panel', 'SbcLeft', [], [
        L('SbcVerb', ''), L('SbcItem', ''), L('SbcAlt', ''), L('SbcReason', ''), P('Panel', 'SbcReasons'),
        P('Panel', 'SbcBuildSection', ['SbcSection'], [P('Panel', 'SbcBuild'), L('SbcBuildNote', '')]),
      ]),
      P('Panel', 'SbcReroll', [], [L('SbcRerollText', 'Recommended')]),
      P('Panel', 'SbcRight', [], [P('Panel', 'SbcAbilities'), L('SbcAbilityNext', ''), L('SbcAbilityNote', '')]),
    ]);
    const draftPanel = P('CitadelItemDraftPanel', 'ItemDraft', [], [
      P('Panel', 'DraftPanelContents', [], [P('Panel', 'TitleContainer', [], [countLbl]), optBox, P('Panel', 'ReRollPanel', [], [rerollLbl])]),
      sbcTree,
    ]);
    const apLbl = L('', '2', ['APCurrencyAmount']);
    const sigButtons = [sigBtn(1), sigBtn(0), sigBtn(2), sigBtn(0)];
    const abilitiesContainer = P('Panel', 'AbilitiesContainer', [], [
      P('CitadelHudPassiveAbilities', 'hud_passive_items', [], [
        P('CitadelAbilityIcon', 'upgrade_restorative_shot', [], [L('', 'Restorative Shot', ['ability_name'])]),
      ]),
      P('CitadelHudAbilities', 'hud_signature', [], [P('Panel', 'abilities', [], sigButtons)]),
      P('ActiveAbilitiesMenu', 'ActiveAbilitiesMenu', [], []),
      P('Panel', 'APContainer', [], [apLbl]),
    ]);
    const recentContainer = P('Panel', 'RecentPurchasesContainer', [], []);
    const heroShop = P('CitadelHudHeroShop', 'CitadelHudHeroShop', [], [recentContainer]);
    const settingsRow = P('Panel', '', ['SettingsRow']);
    const subOptions = P('Panel', 'SubOptions', [], [P('Panel', '', ['FeedbackRow']), settingsRow]);
    const escapeMenu = P('CitadelHudEscapeMenu', 'EscapeMenu', [], [P('Panel', 'LeftStripe', [], [P('Panel', 'Menu', [], [subOptions])])]);

    const bar = P('CitadelHudTopBar', 'TopBar', [], [
      P('Panel', 'StretBrawlContainer', [], [roundLbl]),
      P('CitadelHudTopBarTeam', 'TeamFriendly', [], [
        player(['LocalPlayer'], heroNumber('Bebop')),
        player([], heroNumber('Abrams'), [['isWeapon'], ['isWeapon']]),
      ]),
      P('CitadelHudTopBarTeam', 'TeamEnemy', [], [
        player([], heroNumber('Haze'), [['isTech'], ['isTech'], ['isTech']], 35, 12),
        player([], heroNumber('Kelvin'), [['isTech'], ['isTech'], ['isTech']], 33, 18),
      ]),
    ]);
    const hud = P('CitadelHud', 'Hud', [], [bar, draftPanel, abilitiesContainer, heroShop, escapeMenu]);

    const logs: string[] = [];
    const ctx = vm.createContext({
      $: {
        GetContextPanel: () => draftPanel,
        Msg: (m: string) => logs.push(String(m)),
        Schedule: () => 1,
        CancelScheduled: () => {},
        RegisterForUnhandledEvent: (ev: string, fn: (...a: unknown[]) => void) => { (unhandled[ev] ||= []).push(fn); },
        RegisterEventHandler: (ev: string, p: FakePanel, fn: (...a: unknown[]) => void) => {
          const map = panelEvents.get(p) ?? {}; (map[ev] ||= []).push(fn); panelEvents.set(p, map);
        },
        DispatchEvent: () => {},
        CreatePanel: (t: string, parent: FakePanel, id: string) => { const p = P(t, id || '', [], []); p._parent = parent; parent._kids.push(p); return p; },
      },
    });
    // Strip Intl / locale functions to prove ICU-safety inside Panorama V8!
    vm.runInContext(`
      const fail = () => { throw new TypeError("Internal error. Icu error."); };
      Number.prototype.toLocaleString = fail;
      String.prototype.localeCompare = fail;
      String.prototype.normalize = fail;
      String.prototype.toLocaleLowerCase = fail;
      String.prototype.toLocaleUpperCase = fail;
      Date.prototype.toLocaleString = fail;
      globalThis.Intl = undefined;
    `, ctx);

    return {
      ctx, hud, bar, draftPanel, optBox, countLbl, rerollLbl, roundLbl, apLbl, sigButtons,
      abilitiesContainer, recentContainer, subOptions, escapeMenu, settingsRow, logs, card, P, L,
      fireGlobal: (name: string, state: boolean) => {
        hud.SetHasClass(name, state);
        (unhandled.GlobalClassChanged ?? []).forEach(fn => fn(name, state));
      },
      setCards: (cs: FakePanel[]) => { optBox._kids = cs; cs.forEach(c => { c._parent = optBox; }); },
    };
  }

  it.skipIf(!hasVpk)('loads all 4 compiled VPK scripts in ICU-less V8, tracks everyone\'s items, highlights Tab upgrades, and wires Escape settings', () => {
    const env = makeFakePanorama();
    const t0 = performance.now();
    vm.runInContext(extractScript('sbc_core'), env.ctx);
    vm.runInContext(extractScript('sbc_store'), env.ctx);
    vm.runInContext(extractScript('sbc_settings_ui'), env.ctx);
    vm.runInContext(extractScript('sbc_draft'), env.ctx);
    const loadMs = performance.now() - t0;
    expect(loadMs).toBeLessThan(1500);
    expect(env.logs.some(l => /failed/i.test(l))).toBe(false);

    // 1. Escape-menu button injected cleanly right before .SettingsRow
    const menuRow = env.subOptions.FindChildTraverse('SbcMenuRow');
    expect(menuRow).not.toBeNull();
    expect(env.subOptions._kids.indexOf(menuRow!)).toBeLessThan(env.subOptions._kids.indexOf(env.settingsRow));

    // 2. Add a RecentPurchasesContainer row for an enemy + verify draft advice & speed
    const purchaseRow = env.P('Panel', '', ['recentPurchase'], [
      Object.assign(env.P('CitadelHeroImage', 'RecentPurchaseHeroImage'), { heroid: heroNumber('Haze') }),
      env.L('', 'Leech', ['recentModPurchaseName']),
    ]);
    purchaseRow._parent = env.recentContainer;
    env.recentContainer._kids.push(purchaseRow);

    const cards = [
      env.card('Spirit Shielding', ['isArmor']),
      env.card('Armor Piercer', ['isWeapon']),
      env.card('Quicksilver Reload', ['isTech']),
    ];
    env.setCards(cards);
    const tAdv0 = performance.now();
    env.fireGlobal('gItemDraftOpen', true);
    const advMs = performance.now() - tAdv0;
    expect(advMs).toBeLessThan(80);
    expect(env.draftPanel.BHasClass('SbcOn')).toBe(true);
    // Top-bar items opened cleanly without pak01 collision!
    expect(env.bar.BHasClass('SbcDraft')).toBe(true);
    // Own HUD item (Restorative Shot from #hud_passive_items) automatically populated into #SbcBuild!
    expect(env.draftPanel.FindChildTraverse('SbcBuild')!.GetChildCount()).toBeGreaterThanOrEqual(1);
    // Draft ability chart collapsed by default (since Tab guidance is on!)
    expect(env.draftPanel.FindChildTraverse('SbcRight')!.BHasClass('SbcEmpty')).toBe(true);

    // 3. Close draft, verify AP reminder shows outside Tab when AP=2 can afford next upgrade
    env.setCards([]);
    env.fireGlobal('gItemDraftOpen', false);
    expect(env.bar.BHasClass('SbcDraft')).toBe(false);
    const nudgeHost = env.abilitiesContainer.FindChildTraverse('SbcApNudgeHost');
    expect(nudgeHost).not.toBeNull();
    expect(nudgeHost!.BHasClass('SbcShow')).toBe(true);
    expect(nudgeHost!.FindChildTraverse('SbcApNudgeText')!.text).toContain('HOLD TAB');

    // 4. Press Tab (gScoreboardOpen): AP nudge hides, exact ability & tier pill highlight natively!
    env.fireGlobal('gScoreboardOpen', true);
    expect(nudgeHost!.BHasClass('SbcShow')).toBe(false);
    const highlighted = env.sigButtons.filter(b => b.BHasClass('SbcUpgradeNext'));
    expect(highlighted).toHaveLength(1);
    const mark = highlighted[0]!.FindChildTraverse('SbcAbilityMark')!;
    expect(mark.BHasClass('SbcVisible')).toBe(true);
    expect(mark.FindChildTraverse('SbcAbilityMarkText')!.text).toMatch(/NEXT · \d AP|SAVE · \+\d AP/);

    // 5. Open Escape menu settings & toggle Draft Ability Chart ON -> updates draft screen live!
    env.fireGlobal('gScoreboardOpen', false);
    env.fireGlobal('ShowEscapeMenu', true);
    const menuBtn = env.subOptions.FindChildTraverse('SbcMenuButton')!;
    menuBtn._events.onactivate![0]!();
    const settingsPanel = env.escapeMenu.FindChildTraverse('SbcSettingsPanel');
    expect(settingsPanel).not.toBeNull();
    expect(settingsPanel!.BHasClass('SbcOpen')).toBe(true);

    vm.runInContext('SbcStore.set(null, { draftAbilityChart: true });', env.ctx);
    env.setCards(cards);
    env.fireGlobal('gItemDraftOpen', true);
    expect(env.draftPanel.FindChildTraverse('SbcRight')!.BHasClass('SbcEmpty')).toBe(false);
  });
});
