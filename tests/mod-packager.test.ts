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
const buildModApi = await import(pathToFileURL(path.resolve(process.cwd(), 'scripts/build-mod.mjs')).href) as {
  packAbilityTable(rows: unknown[]): { abilityTablePacked: string; usualPos: number[] };
};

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
  it('matches unfiltered raw abilityOrders 100% identically across all 44 heroes and multiple rank states (including build-mod packAbilityTable)', () => {
    const original = streetBrawlData();
    const probes: number[][] = [[0, 0, 0, 0], [1, 0, 0, 0], [1, 0, 2, 0], [2, 1, 1, 0], [0, 0, 3, 3], [3, 2, 1, 1]];
    const precomputedHeroes: StreetBrawlData['heroes'] = {};
    for (const [heroId, hero] of Object.entries(original.heroes)) {
      const table = precomputeAbilityTable(hero.abilityOrders ?? []);
      const packed = buildModApi.packAbilityTable(hero.abilityOrders ?? []);
      expect(packed.usualPos).toEqual(table.usualPos);
      expect(packed.abilityTablePacked.split('|').filter(Boolean).length).toBe(Object.keys(table.states).length);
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

  function makeFakePanorama(opts?: {
    updateReply?: { version?: string; clientVersion?: string; releaseUrl?: string; notes?: string; error?: string };
  }) {
    const pkgVersion = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')).version as string;
    const dispatchedEvents: { event: string; args: unknown[] }[] = [];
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
            if (req.op === 'checkUpdate') {
              const ur = opts?.updateReply;
              if (ur?.error) {
                handlers.forEach(fn => fn(p, `SBC:${JSON.stringify({ id: req.id, error: ur.error })}`));
              } else {
                handlers.forEach(fn => fn(p, `SBC:${JSON.stringify({
                  id: req.id,
                  value: {
                    version: ur?.version ?? pkgVersion,
                    clientVersion: ur?.clientVersion ?? '6894',
                    releaseUrl: ur?.releaseUrl ?? 'https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest',
                    notes: ur?.notes ?? '',
                  },
                })}`));
              }
            }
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
    // Real Deadlock 6891 #hud_signature uses CitadelAbilityIcon wrapping CitadelHudAbilityUpgradePips (single #SbcAbilityMark on Pips!).
    const sigBtn = (rank: number) => P('CitadelAbilityIcon', '', ['ability_container'], [
      P('CitadelHudAbilityUpgradePips', '', [], [
        P('Panel', 'AbilityUpgradePips', [], [
          P('Panel', 'AbilityUnlock1', rank >= 1 ? ['hasAbilityUpgrade'] : []),
          P('Panel', 'AbilityUnlock2', rank >= 2 ? ['hasAbilityUpgrade'] : []),
          P('Panel', 'AbilityUnlock3', rank >= 3 ? ['hasAbilityUpgrade'] : []),
        ]),
        P('Panel', 'SbcAbilityMark', [], [L('SbcAbilityMarkText', '')]),
      ]),
    ]);
    const modIcon = (cls: string[]) => P('CitadelModIcon', '', [...cls], [
      P('Panel', 'modIconContainer'),
      P('Panel', 'ItemHidden', [], [L('', '?')]),
    ]);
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
    const rerollLbl = L('ReRollCount', '1 Re-Roll Remaining');
    const roundLbl = L('', 'ROUND 2');
    const sbcTree = P('Panel', 'Sbc', [], [
      P('Panel', 'SbcLeft', [], [
        L('SbcVerb', ''), L('SbcItem', ''), L('SbcAlt', ''), L('SbcReason', ''), P('Panel', 'SbcReasons'),
        P('Panel', 'SbcBuildSection', ['SbcSection'], [P('Panel', 'SbcBuild'), L('SbcBuildNote', '')]),
        P('Panel', 'SbcDraftUpdate', ['SbcEmpty'], [P('Panel', 'SbcDraftUpdateDot'), L('SbcDraftUpdateText', '')]),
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
    // Real Deadlock 6891 + CompLock active/passive HUD rows:
    //   - #hud_passive_items: <Panel class="ability_container"> (+ .empty slot that MUST be skipped!)
    //   - #ActiveAbilitiesMenu & CompLock #HudppRowActives: <DraggableAbilityIcon class="ability_container"> (+ .NoAbility slot!)
    const abilitiesContainer = P('Panel', 'AbilitiesContainer', [], [
      P('CitadelHudPassiveAbilities', 'hud_passive_items', [], [
        P('Panel', '', ['ability_container'], [L('', 'Restorative Shot', ['ability_name'])]),
        P('Panel', '', ['ability_container', 'empty'], [L('', 'Monster Rounds', ['ability_name'])]),
      ]),
      P('CitadelHudAbilities', 'hud_signature', [], [P('Panel', 'abilities', [], sigButtons)]),
      P('ActiveAbilitiesMenu', 'ActiveAbilitiesMenu', [], [
        P('DraggableAbilityIcon', '', ['ability_container'], [L('', 'Fleetfoot', ['ability_name'])]),
        P('DraggableAbilityIcon', '', ['ability_container', 'NoAbility'], [L('', 'Echo Shard', ['ability_name'])]),
      ]),
      P('Panel', 'APContainer', [], [apLbl]),
    ]);
    const recentContainer = P('Panel', 'RecentPurchasesContainer', [], []);
    const heroShop = P('CitadelHudHeroShop', 'CitadelHudHeroShop', [], [recentContainer]);
    const settingsRow = P('Panel', '', ['SettingsRow']);
    const subOptions = P('Panel', 'SubOptions', [], [P('Panel', '', ['FeedbackRow']), settingsRow]);
    const escapeMenu = P('CitadelHudEscapeMenu', 'EscapeMenu', [], [P('Panel', 'LeftStripe', [], [P('Panel', 'Menu', [], [subOptions])])]);

    const enemyHaze = player([], heroNumber('Haze'), [
      ['hasAbility', 'isTech'], ['hasAbility', 'isTech'], ['hasAbility', 'isTech'],
      // Hidden "?" enemy slot MUST NOT be counted even if isWeapon is set!
      ['hasAbility', 'isHidden', 'isWeapon'],
    ], -15, 12);
    const enemyKelvin = player([], heroNumber('Kelvin'), [
      ['hasAbility', 'isTech'], ['hasAbility', 'isTech'], ['hasAbility', 'isTech'],
    ], 33, 18);
    const bar = P('CitadelHudTopBar', 'TopBar', ['gamemode_streetbrawl'], [
      P('Panel', 'StretBrawlContainer', [], [roundLbl]),
      P('CitadelHudTopBarTeam', 'TeamFriendly', [], [
        player(['LocalPlayer'], heroNumber('Bebop')),
        player([], heroNumber('Abrams'), [['hasAbility', 'isWeapon'], ['hasAbility', 'isWeapon']]),
      ]),
      P('CitadelHudTopBarTeam', 'TeamEnemy', [], [enemyHaze, enemyKelvin]),
    ]);
    // Real Deadlock hierarchy: WindowRoot -> HudCore (gameplay HUD) + sibling TooltipManager!
    const tooltipOwnedList = P('Panel', 'OwnedByList', [], [
      Object.assign(P('CitadelHeroImage', ''), { heroid: heroNumber('Haze') }),
    ]);
    const modTooltip = P('CitadelTooltipModDetails', '', [], [
      L('ModName', 'Healbane', ['ModName']),
      tooltipOwnedList,
    ]);
    modTooltip.visible = false;
    const tooltipManager = P('CitadelTooltipManager', 'TooltipManager', [], [modTooltip]);
    const hudCore = P('Panel', '', ['HudCore'], [bar, draftPanel, abilitiesContainer, heroShop, escapeMenu]);
    const hud = P('CitadelHud', 'Hud', ['WindowRoot', 'gStreetBrawl'], [hudCore, tooltipManager]);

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
        DispatchEvent: (ev: string, ...args: unknown[]) => { dispatchedEvents.push({ event: ev, args }); },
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
      ctx, hud, hudCore, bar, draftPanel, optBox, countLbl, rerollLbl, roundLbl, apLbl, sigButtons,
      abilitiesContainer, recentContainer, subOptions, escapeMenu, settingsRow, tooltipManager, modTooltip,
      enemyHaze, logs, dispatchedEvents, pkgVersion, card, P, L,
      fireGlobal: (name: string, state: boolean) => {
        hud.SetHasClass(name, state);
        (unhandled.GlobalClassChanged ?? []).forEach(fn => fn(name, state));
      },
      firePanelEvent: (p: FakePanel, ev: string) => {
        (panelEvents.get(p)?.[ev] ?? []).forEach(fn => fn());
      },
      setCards: (cs: FakePanel[]) => { optBox._kids = cs; cs.forEach(c => { c._parent = optBox; }); },
    };
  }

  it.skipIf(!hasVpk)('loads all 4 compiled VPK scripts in ICU-less V8, tracks everyone\'s items (incl. CompLock topbar, active items, tooltips, negative resists), highlights Tab upgrades, and guards 6v6/spectator/0-AP', () => {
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

    // 2. Add a RecentPurchasesContainer row for an enemy + enable debugProbe to verify item & resist reads
    vm.runInContext('SbcStore.set(null, { debugProbe: true });', env.ctx);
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
    // CompLock-safe top-bar visibility: PlayerNameNWContainer MUST get visibility: "visible"!
    expect(env.bar.BHasClass('SbcDraft')).toBe(true);
    const hazeNw = env.enemyHaze.FindChildTraverse('PlayerNameNWContainer')!;
    expect(hazeNw.style.visibility).toBe('visible');
    expect(hazeNw.style.worldBlur).toBe('none');
    // Both own passive (Restorative Shot) AND active (Fleetfoot) items populated into #SbcBuild; empty/NoAbility skipped!
    expect(env.draftPanel.FindChildTraverse('SbcBuild')!.GetChildCount()).toBe(2);
    // Hidden "?" enemy weapon icon excluded (0W/6S/0V) and negative -15% bullet resist averaged with 33% -> +9% (NOT +24%!)
    const probeLog = env.logs.find(l => l.includes('enemyBar='))!;
    expect(probeLog).toContain('own=[Restorative Shot, Fleetfoot]');
    expect(probeLog).toContain('enemyFeed=[Leech]');
    expect(probeLog).toContain('enemyBar=0W/6S/0V');
    expect(probeLog).toContain('res=9/15');
    // Draft ability chart collapsed by default (since Tab guidance is on!)
    expect(env.draftPanel.FindChildTraverse('SbcRight')!.BHasClass('SbcEmpty')).toBe(true);

    // 3. Close draft: top-bar inline visibility restored cleanly, AP reminder shows outside Tab when AP=2
    env.setCards([]);
    env.fireGlobal('gItemDraftOpen', false);
    expect(env.bar.BHasClass('SbcDraft')).toBe(false);
    expect(hazeNw.style.visibility).toBeNull();
    const nudgeHost = env.abilitiesContainer.FindChildTraverse('SbcApNudgeHost');
    expect(nudgeHost).not.toBeNull();
    expect(nudgeHost!.BHasClass('SbcShow')).toBe(true);
    expect(nudgeHost!.FindChildTraverse('SbcApNudgeText')!.text).toContain('HOLD TAB');

    // 4. Press Tab (gScoreboardOpen): AP nudge hides, ability column & tier pill highlight, AND hovered tooltip captured from WindowRoot -> #TooltipManager!
    env.modTooltip.visible = true;
    env.fireGlobal('gScoreboardOpen', true);
    expect(nudgeHost!.BHasClass('SbcShow')).toBe(false);
    const highlighted = env.sigButtons.filter(b => b.BHasClass('SbcUpgradeNext'));
    expect(highlighted).toHaveLength(1);
    const mark = highlighted[0]!.FindChildTraverse('SbcAbilityMark')!;
    expect(mark.BHasClass('SbcVisible')).toBe(true);
    expect(mark.FindChildTraverse('SbcAbilityMarkText')!.text).toMatch(/NEXT · \d AP|SAVE · \+\d AP/);

    // 4b. At AP == 0 on Tab, tier pill gets neutral brass (SbcTierNeutral), NEVER emerald SbcTierNext!
    env.apLbl.text = '0';
    env.fireGlobal('gScoreboardOpen', true);
    const nextPill = [1, 2, 3].map(t => highlighted[0]!.FindChildTraverse(`AbilityUnlock${t}`)!).find(p => p.BHasClass('SbcTierNeutral'));
    expect(nextPill).toBeDefined();
    expect(nextPill!.BHasClass('SbcTierNext')).toBe(false);
    env.apLbl.text = '2';

    // 4c. While dead waiting to respawn (LocalPlayer + Dead), Tab upgrade guide STILL works!
    //     While watching a replay (.replay_playback) or pure spectator mode, Tab marks & AP nudge stay off!
    const localPlayer = env.bar.FindChildTraverse('TeamFriendly')!._kids[0]!;
    localPlayer.AddClass('Dead');
    env.fireGlobal('gScoreboardOpen', true);
    expect(env.sigButtons.some(b => b.BHasClass('SbcUpgradeNext'))).toBe(true);
    localPlayer.RemoveClass('Dead');

    env.hud.AddClass('replay_playback');
    env.fireGlobal('gScoreboardOpen', true);
    expect(env.sigButtons.some(b => b.BHasClass('SbcUpgradeNext'))).toBe(false);
    env.hud.RemoveClass('replay_playback');

    // 5. Open Escape menu settings & toggle Draft Ability Chart ON -> updates draft screen live, AND tooltip-captured Healbane appears in enemyFeed!
    env.fireGlobal('gScoreboardOpen', false);
    env.fireGlobal('ShowEscapeMenu', true);
    const menuBtn = env.subOptions.FindChildTraverse('SbcMenuButton')!;
    menuBtn._events.onactivate![0]!();
    const settingsPanel = env.escapeMenu.FindChildTraverse('SbcSettingsPanel');
    expect(settingsPanel).not.toBeNull();
    expect(settingsPanel!.BHasClass('SbcOpen')).toBe(true);

    env.logs.length = 0;
    vm.runInContext('SbcStore.set(null, { draftAbilityChart: true });', env.ctx);
    env.setCards(cards);
    env.fireGlobal('gItemDraftOpen', true);
    expect(env.draftPanel.FindChildTraverse('SbcRight')!.BHasClass('SbcEmpty')).toBe(false);
    const afterTooltipLog = env.logs.find(l => l.includes('enemyFeed='))!;
    expect(afterTooltipLog).toContain('Healbane');
  });

  it.skipIf(!hasVpk)('suppresses 6v6 ability nudges, removes absorbed components on pick commit, and resets cleanly on a rematch without Hideout', () => {
    const env = makeFakePanorama();
    // Simulate a normal 6v6 match (no gStreetBrawl / gamemode_streetbrawl, 6 enemies)
    env.hud.RemoveClass('gStreetBrawl');
    env.bar.RemoveClass('gamemode_streetbrawl');
    const teamEnemy = env.bar.FindChildTraverse('TeamEnemy')!;
    for (const hName of ['Abrams', 'Dynamo', 'Infernus', 'Lash']) {
      const badge = env.P('CitadelHeroBadge', 'HeroBadge');
      badge.heroid = heroNumber(hName);
      const p = env.P('CitadelHudTopBarPlayer', '', [], [badge]);
      p._parent = teamEnemy;
      teamEnemy._kids.push(p);
    }
    vm.runInContext(extractScript('sbc_core'), env.ctx);
    vm.runInContext(extractScript('sbc_store'), env.ctx);
    vm.runInContext(extractScript('sbc_settings_ui'), env.ctx);
    vm.runInContext(extractScript('sbc_draft'), env.ctx);

    env.fireGlobal('gScoreboardOpen', true);
    expect(env.sigButtons.some(b => b.BHasClass('SbcUpgradeNext'))).toBe(false);
    const nudgeHost = env.abilitiesContainer.FindChildTraverse('SbcApNudgeHost');
    expect(!nudgeHost || !nudgeHost.BHasClass('SbcShow')).toBe(true);
    env.fireGlobal('gScoreboardOpen', false);

    // Now test absorbed component removal & rematch reset in Street Brawl
    const env2 = makeFakePanorama();
    // Clear passive/active HUD items so build comes purely from draft tracking
    env2.abilitiesContainer.FindChildTraverse('hud_passive_items')!.RemoveAndDeleteChildren();
    env2.abilitiesContainer.FindChildTraverse('ActiveAbilitiesMenu')!.RemoveAndDeleteChildren();
    vm.runInContext(extractScript('sbc_core'), env2.ctx);
    vm.runInContext(extractScript('sbc_store'), env2.ctx);
    vm.runInContext(extractScript('sbc_settings_ui'), env2.ctx);
    vm.runInContext(extractScript('sbc_draft'), env2.ctx);
    vm.runInContext('SbcStore.set(null, { debugProbe: true });', env2.ctx);

    // Choice 1: select Headshot Booster
    env2.roundLbl.text = 'ROUND 1';
    env2.countLbl.text = 'CHOICE 1 OF 3';
    const c1 = env2.card('Headshot Booster', ['isWeapon']);
    env2.setCards([c1, env2.card('Extra Charge', ['isTech']), env2.card('Healing Rite', ['isArmor'])]);
    env2.fireGlobal('gItemDraftOpen', true);
    c1.AddClass('selected');
    env2.fireGlobal('gItemDraftOpen', true);

    // Choice 2: Headshot Booster committed; now select Headhunter (which absorbs Headshot Booster!)
    env2.countLbl.text = 'CHOICE 2 OF 3';
    const c2 = env2.card('Headhunter', ['isWeapon']);
    env2.setCards([c2, env2.card('Enduring Speed', ['isArmor']), env2.card('Mystic Burst', ['isTech'])]);
    env2.fireGlobal('gItemDraftOpen', true);
    c2.AddClass('selected');
    env2.fireGlobal('gItemDraftOpen', true);

    // Choice 3: Headhunter committed -> Headshot Booster MUST be absorbed (NOT resurrected!)
    env2.logs.length = 0;
    env2.countLbl.text = 'CHOICE 3 OF 3';
    env2.setCards([env2.card('Rapid Rounds', ['isWeapon']), env2.card('Sprint Boots', ['isArmor']), env2.card('Extra Spirit', ['isTech'])]);
    env2.fireGlobal('gItemDraftOpen', true);
    const choice3Log = env2.logs.find(l => l.includes('own=['))!;
    expect(choice3Log).toContain('own=[Headhunter]');
    expect(choice3Log).not.toContain('Headshot Booster');

    // Back-to-back rematch without Hideout (ROUND 1 CHOICE 1 again): previous match's Headhunter MUST NOT leak!
    env2.logs.length = 0;
    env2.roundLbl.text = 'ROUND 1';
    env2.countLbl.text = 'CHOICE 1 OF 3';
    env2.setCards([env2.card('Monster Rounds', ['isWeapon']), env2.card('Extra Health', ['isArmor']), env2.card('Extra Spirit', ['isTech'])]);
    env2.fireGlobal('gItemDraftOpen', true);
    const rematchLog = env2.logs.find(l => l.includes('own=['))!;
    expect(rematchLog).toContain('own=[]');
  });

  it.skipIf(!hasVpk)('highlights Tab upgrades when CitadelHudAbilityUpgradePips are siblings of CitadelAbilityIcon (real Deadlock 6891 DOM) and wakes from #AbilitiesContainer StyleClassesChanged', () => {
    const env = makeFakePanorama();
    // Replace #abilities children with Deadlock 6891's sibling layout: 4 CitadelAbilityIcon + 4 sibling CitadelHudAbilityUpgradePips!
    const abHolder = env.abilitiesContainer.FindChildTraverse('abilities')!;
    const siblingIcons = [0, 1, 2, 3].map(() => env.P('CitadelAbilityIcon', '', ['ability_container'], []));
    const siblingPips = [1, 0, 2, 0].map(rank => env.P('CitadelHudAbilityUpgradePips', '', [], [
      env.P('Panel', 'AbilityUpgradePips', [], [
        env.P('Panel', 'AbilityUnlock1', rank >= 1 ? ['hasAbilityUpgrade'] : []),
        env.P('Panel', 'AbilityUnlock2', rank >= 2 ? ['hasAbilityUpgrade'] : []),
        env.P('Panel', 'AbilityUnlock3', rank >= 3 ? ['hasAbilityUpgrade'] : []),
      ]),
      env.P('Panel', 'SbcAbilityMark', [], [env.L('SbcAbilityMarkText', '')]),
    ]));
    abHolder._kids = [...siblingIcons, ...siblingPips];
    for (const k of abHolder._kids) k._parent = abHolder;

    vm.runInContext(extractScript('sbc_core'), env.ctx);
    vm.runInContext(extractScript('sbc_store'), env.ctx);
    vm.runInContext(extractScript('sbc_settings_ui'), env.ctx);
    vm.runInContext(extractScript('sbc_draft'), env.ctx);

    // Wake Tab strictly via #AbilitiesContainer's own StyleClassesChanged (without GlobalClassChanged!)
    env.abilitiesContainer.AddClass('gScoreboardOpen');
    env.firePanelEvent(env.abilitiesContainer, 'StyleClassesChanged');

    const markedIconIdx = siblingIcons.findIndex(ic => ic.BHasClass('SbcUpgradeNext'));
    const markedPipsIdx = siblingPips.findIndex(pp => pp.BHasClass('SbcUpgradeNext'));
    expect(markedIconIdx).toBeGreaterThanOrEqual(0);
    expect(markedPipsIdx).toBe(markedIconIdx);
    expect(siblingPips[markedPipsIdx]!.FindChildTraverse('SbcAbilityMark')!.BHasClass('SbcVisible')).toBe(true);
    expect(siblingPips[markedPipsIdx]!.FindChildTraverse('SbcAbilityMarkText')!.text).toMatch(/^NEXT · \d AP$/);

    // CompLock-safe top-bar draft layout: expands player height & clears 94px portrait + eye icon with marginTop 120px
    env.abilitiesContainer.RemoveClass('gScoreboardOpen');
    env.firePanelEvent(env.abilitiesContainer, 'StyleClassesChanged');
    env.setCards([env.card('Headshot Booster', ['isWeapon']), env.card('Extra Health', ['isArmor']), env.card('Extra Spirit', ['isTech'])]);
    env.fireGlobal('gItemDraftOpen', true);
    expect(env.enemyHaze.style.height).toBe('340px');
    expect(env.enemyHaze.FindChildTraverse('PlayerModsContainer')!.style.marginTop).toBe('120px');
    env.setCards([]);
    env.fireGlobal('gItemDraftOpen', false);
    expect(env.enemyHaze.style.height).toBeNull();
    expect(env.enemyHaze.FindChildTraverse('PlayerModsContainer')!.style.marginTop).toBeNull();
  });

  it.skipIf(!hasVpk)('embeds modVersion in addoninfo.txt & SbcCore, shows backup update banner/badge when newer, validates releaseUrl, and degrades gracefully offline', () => {
    const pkgVersion = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')).version as string;
    const addonInfo = vpkRead(vpkPath, 'addoninfo.txt').toString('utf8');
    expect(addonInfo).toContain(`addonversion "${pkgVersion}"`);
    expect(addonInfo).toMatch(/builtforclient "\d+"/);

    // 1. Newer release available -> Escape badge, draft pill, settings banner + ExternalBrowserGoToURL / CopyStringToClipboard
    const env = makeFakePanorama({
      updateReply: {
        version: '9.9.0',
        clientVersion: '9999',
        releaseUrl: 'https://github.com/rndaom/deadlock-street-brawl-companion/releases/tag/v9.9.0',
        notes: 'Fresh client 9999 stats.',
      },
    });
    vm.runInContext(extractScript('sbc_core'), env.ctx);
    vm.runInContext(extractScript('sbc_store'), env.ctx);
    vm.runInContext(extractScript('sbc_settings_ui'), env.ctx);
    vm.runInContext(extractScript('sbc_draft'), env.ctx);
    expect(vm.runInContext('SbcCore.modVersion', env.ctx)).toBe(pkgVersion);

    const badge = env.subOptions.FindChildTraverse('SbcMenuUpdateBadge')!;
    expect(badge.style.visibility).toBe('visible');
    expect(badge.text).toBe('UPDATE');
    const draftUpdate = env.draftPanel.FindChildTraverse('SbcDraftUpdate')!;
    expect(draftUpdate.BHasClass('SbcEmpty')).toBe(false);
    expect(env.draftPanel.FindChildTraverse('SbcDraftUpdateText')!.text).toBe('UPDATE v9.9.0 · ESC → STREET BRAWL');

    env.fireGlobal('ShowEscapeMenu', true);
    env.subOptions.FindChildTraverse('SbcMenuButton')!._events.onactivate![0]!();
    const settingsPanel = env.escapeMenu.FindChildTraverse('SbcSettingsPanel')!;
    expect(settingsPanel.BHasClass('SbcHasUpdate')).toBe(true);
    expect(settingsPanel.FindChildTraverse('SbcUpdateTitle')!.text).toContain('9.9.0');

    settingsPanel.FindChildTraverse('SbcUpdateOpen')!._events.onactivate![0]!();
    settingsPanel.FindChildTraverse('SbcUpdateCopy')!._events.onactivate![0]!();
    expect(env.dispatchedEvents).toContainEqual({
      event: 'ExternalBrowserGoToURL',
      args: ['https://github.com/rndaom/deadlock-street-brawl-companion/releases/tag/v9.9.0'],
    });
    expect(env.dispatchedEvents).toContainEqual({
      event: 'CopyStringToClipboard',
      args: ['https://github.com/rndaom/deadlock-street-brawl-companion/releases/tag/v9.9.0', ''],
    });

    // 2. Same version -> no badge or banner
    const envSame = makeFakePanorama({ updateReply: { version: pkgVersion, clientVersion: '1' } });
    vm.runInContext(extractScript('sbc_core'), envSame.ctx);
    vm.runInContext(extractScript('sbc_store'), envSame.ctx);
    vm.runInContext(extractScript('sbc_settings_ui'), envSame.ctx);
    vm.runInContext(extractScript('sbc_draft'), envSame.ctx);
    expect(envSame.subOptions.FindChildTraverse('SbcMenuUpdateBadge')!.style.visibility).toBe('collapse');
    expect(envSame.draftPanel.FindChildTraverse('SbcDraftUpdate')!.BHasClass('SbcEmpty')).toBe(true);
    envSame.fireGlobal('ShowEscapeMenu', true);
    envSame.subOptions.FindChildTraverse('SbcMenuButton')!._events.onactivate![0]!();
    expect(envSame.escapeMenu.FindChildTraverse('SbcSettingsPanel')!.BHasClass('SbcHasUpdate')).toBe(false);

    // 3. Untrusted releaseUrl -> sanitized back to GitHub releases/latest
    const envBadUrl = makeFakePanorama({
      updateReply: { version: '9.9.0', clientVersion: '9999', releaseUrl: 'https://evil.example/bad' },
    });
    vm.runInContext(extractScript('sbc_core'), envBadUrl.ctx);
    vm.runInContext(extractScript('sbc_store'), envBadUrl.ctx);
    vm.runInContext(extractScript('sbc_settings_ui'), envBadUrl.ctx);
    vm.runInContext(extractScript('sbc_draft'), envBadUrl.ctx);
    expect(vm.runInContext('SbcStore.updateInfo().releaseUrl', envBadUrl.ctx)).toBe(
      'https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest',
    );

    // 4. Offline / error checkUpdate -> settings still load & save normally
    const envOffline = makeFakePanorama({ updateReply: { error: 'offline' } });
    vm.runInContext(extractScript('sbc_core'), envOffline.ctx);
    vm.runInContext(extractScript('sbc_store'), envOffline.ctx);
    vm.runInContext(extractScript('sbc_settings_ui'), envOffline.ctx);
    vm.runInContext(extractScript('sbc_draft'), envOffline.ctx);
    expect(envOffline.subOptions.FindChildTraverse('SbcMenuUpdateBadge')!.style.visibility).toBe('collapse');
    vm.runInContext('SbcStore.set(null, { uiScale: 110 });', envOffline.ctx);
    expect(vm.runInContext('SbcStore.get().uiScale', envOffline.ctx)).toBe(110);
  });

  it('docs/store.html handles localStorage get/set and checkUpdate fetch cleanly', async () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'docs/store.html'), 'utf8');
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();

    const mem = new Map<string, string>();
    const doc = { title: 'SBC_INIT' };
    const win = {
      location: { hash: '' },
      _listeners: {} as Record<string, (() => void)[]>,
      addEventListener: (ev: string, fn: () => void) => { (win._listeners[ev] ||= []).push(fn); },
    };
    const ctx = vm.createContext({
      document: doc,
      window: win,
      location: win.location,
      localStorage: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => { mem.set(k, String(v)); },
        removeItem: (k: string) => { mem.delete(k); },
      },
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          version: '1.2.3',
          tag: 'v1.2.3',
          clientVersion: '7000',
          releaseUrl: 'https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest',
          notes: 'New patch support',
        }),
      }),
      AbortController,
      setTimeout,
      clearTimeout,
    });
    vm.runInContext(scriptMatch![1]!, ctx);
    expect(doc.title).toBe('SBC_READY');

    const send = (payload: unknown) => {
      win.location.hash = '#' + encodeURIComponent(JSON.stringify(payload));
      (win._listeners.hashchange ?? []).forEach(fn => fn());
    };

    send({ id: 1, op: 'set', key: 'settings', value: '{"uiScale":105}' });
    expect(JSON.parse(doc.title.slice(4))).toEqual({ id: 1, ok: true });

    send({ id: 2, op: 'get', key: 'settings' });
    expect(JSON.parse(doc.title.slice(4))).toEqual({ id: 2, value: '{"uiScale":105}' });

    send({ id: 3, op: 'checkUpdate', key: 'update' });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(JSON.parse(doc.title.slice(4))).toEqual({
      id: 3,
      value: {
        version: '1.2.3',
        tag: 'v1.2.3',
        clientVersion: '7000',
        releaseUrl: 'https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest',
        notes: 'New patch support',
      },
    });
  });
});
