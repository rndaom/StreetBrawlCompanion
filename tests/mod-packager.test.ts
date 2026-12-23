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
      for (const state of packed.abilityTablePacked.split('|').filter(Boolean)) {
        const fields = state.split(':');
        expect(Number(fields.at(-1))).toBe(table.states[fields[0]!]!.peers);
      }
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
      ClearPropertyFromCode(name: string): void;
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
        // The game clears inline styles by CSS name; margin-top and friends share the "margin" slot.
        ClearPropertyFromCode: name => {
          for (const k of Object.keys(p.style)) {
            const css = k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
            if (css === name || (name === 'margin' && css.startsWith('margin-'))) delete p.style[k];
          }
        },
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
                    releaseUrl: ur?.releaseUrl ?? 'https://github.com/rndaom/StreetBrawlCompanion/releases/latest',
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
      P('Image', 'BonusItem1'), P('Image', 'BonusItem2'),
      P('Panel', 'SbcCardNotes', [], [L('SbcMainNote', ''), L('SbcBonusOne', ''), L('SbcBonusTwo', '')]),
      P('Panel', 'SbcCardHalo'), L('ItemName', name), P('Panel', 'SbcBadge', [], [L('SbcBadgeText', 'Best pick'), L('SbcBadgeEdge', '')]),
    ]);
    // Real Deadlock 6891 #hud_signature uses CitadelAbilityIcon wrapping CitadelHudAbilityUpgradePips.
    const sigBtn = (rank: number) => P('CitadelAbilityIcon', '', ['ability_container'], [
      P('CitadelHudAbilityUpgradePips', '', [], [
        P('Panel', 'AbilityUpgradePips', [], [
          P('Panel', 'AbilityUnlock1', rank >= 1 ? ['hasAbilityUpgrade'] : []),
          P('Panel', 'AbilityUnlock2', rank >= 2 ? ['hasAbilityUpgrade'] : []),
          P('Panel', 'AbilityUnlock3', rank >= 3 ? ['hasAbilityUpgrade'] : []),
        ]),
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
        P('Panel', '', ['PlayerInfoContainer'], [
          L('', 'Player', ['PlayerName']),
          P('CitadelTopBarPlayerDetails', 'PlayerStatDetails', [], [br, sr]),
        ]),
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
      P('Panel', 'SbcDetails', ['SbcEmpty']), P('Panel', 'SbcBonusPicker', ['SbcEmpty']),
      P('Panel', 'SbcLeft', [], [
        P('Panel', 'SbcBonusButtons'),
        L('SbcItem', ''), L('SbcAlt', ''), L('SbcImbue', ''), L('SbcReason', ''), P('Panel', 'SbcReasons'),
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

  it.skipIf(!hasVpk)('keeps the last pick in the Match tab, accepts imbue confirmation and clears history on opt-out', () => {
    const env = makeFakePanorama();
    for (const script of ['sbc_core', 'sbc_store', 'sbc_settings_ui', 'sbc_draft']) vm.runInContext(extractScript(script), env.ctx);
    env.fireGlobal('ShowEscapeMenu', true);
    const menu = env.subOptions.FindChildTraverse('SbcMenuButton')!;
    menu._events.onactivate![0]!();
    const tab = env.escapeMenu.FindChildTraverse('SbcTabBtn_match')!;
    tab._events.onactivate![0]!();
    const body = env.escapeMenu.FindChildTraverse('SbcTabBody_match')!;
    const toggle = body.FindChildrenWithClassTraverse('SbcToggle')[0]!;
    expect(toggle.BHasClass('SbcOn')).toBe(false);
    toggle._events.onactivate![0]!();
    const pick = env.card('Mystic Expansion');
    env.setCards([pick, env.card('Extra Spirit'), env.card('Extra Health')]);
    env.fireGlobal('gItemDraftOpen', true);
    pick.AddClass('selected');
    env.fireGlobal('gItemDraftOpen', true);
    env.setCards([]);
    env.fireGlobal('gItemDraftOpen', false);
    tab._events.onactivate![0]!();
    const details = body.FindChildTraverse('SbcMatchDetails')!;
    const titles = () => details.FindChildrenWithClassTraverse('SbcSetRowTitle').map(p => p.text);
    expect(titles()).toContain('Round 2 · Mystic Expansion');
    details.FindChildrenWithClassTraverse('SbcSegBtn')[3]!._events.onactivate![0]!();
    expect(titles()).toContain('Mystic Expansion · Grapple Arm');
    expect(env.hud.GetAttributeString('SbcSettingsSession', '')).not.toContain('Mystic Expansion');
    env.hud.AddClass('GameStatePostGame');
    env.fireGlobal('gItemDraftOpen', false);
    tab._events.onactivate![0]!();
    expect(titles()).toContain('Bebop · Last match');
    expect(titles()).toContain('Round 2 · Mystic Expansion');
    expect(details.FindChildrenWithClassTraverse('SbcSegBtn')).toHaveLength(0);
    toggle._events.onactivate![0]!();
    expect(env.hud.GetAttributeString('SbcMatchReview', '')).toBe('');
    expect(titles()).toEqual(['No draft yet']);
  });

  it.skipIf(!hasVpk)('shows two independent bonuses, keeps their imbue targets and commits the full card', () => {
    const env = makeFakePanorama();
    for (const script of ['sbc_core', 'sbc_store', 'sbc_draft']) vm.runInContext(extractScript(script), env.ctx);
    vm.runInContext('SbcStore.set(null, { debugProbe: true });', env.ctx);
    const card = env.card('Headhunter', ['hasBonus1', 'hasBonus2', 'hover']);
    const hp = card.FindChildTraverse('BonusItem1')!;
    hp.AddClass('isIconEnhanced');
    hp.SetAttributeString('src', 's2r://panorama/images/items/vitality/extra_health_psd.vtex');
    card.FindChildTraverse('BonusItem2')!.SetAttributeString('ability_id', 'upgrade_quick_silver');
    const other = env.card('Frostbite Charm', ['isLegendary', 'isEnhanced']);
    env.setCards([card, other, env.card('Extra Spirit')]);
    env.fireGlobal('gItemDraftOpen', true);
    expect(card.FindChildTraverse('SbcBonusOne')!.text).toContain('Enhanced Extra Health · Bonus Health 210→325');
    expect(card.FindChildTraverse('SbcBonusTwo')!.text).toContain('Quicksilver Reload · Imbue 2 · Sticky Bomb');
    expect(other.FindChildTraverse('SbcMainNote')!.text).toMatch(/Imbue 4 · Hyper Beam/);
    const texts = (p: any): string[] => [p.text, ...p._kids.flatMap(texts)].filter(Boolean);
    const details = () => texts(env.draftPanel.FindChildTraverse('SbcDetails')!).join(' ');
    expect(details()).toMatch(/Bonus items \+\d/);
    expect(details()).toMatch(/Extra Health \+\d\S* Enhanced · Tier 1/);
    card.RemoveClass('hover');
    other.AddClass('hover');
    env.fireGlobal('gItemDraftOpen', true);
    expect(details()).toContain('Enhanced · Legendary · Tier 5');
    expect(details()).toContain('Freeze Duration 1→1.3s');
    card.AddClass('selected');
    env.fireGlobal('gItemDraftOpen', true);
    env.setCards([env.card('Extra Stamina'), env.card('Sprint Boots'), env.card('Extra Spirit')]);
    env.fireGlobal('gItemDraftOpen', true);
    expect(env.logs.filter(l => l.includes('own=[')).at(-1)).toContain('Headhunter, Extra Health, Quicksilver Reload');
    expect(env.draftPanel.FindChildTraverse('SbcImbue')!.text).toContain('Quicksilver Reload · Imbue 2 · Sticky Bomb');
    env.setCards([]);
    env.fireGlobal('gItemDraftOpen', false);
    env.fireGlobal('gScoreboardOpen', false);
    expect(env.abilitiesContainer.FindChildTraverse('SbcApNudgeText')!.text).toContain('Quicksilver Reload · Imbue 2 · Sticky Bomb');
    expect(env.logs.some(l => /failed/i.test(l))).toBe(false);
  });

  it.skipIf(!hasVpk)('only accepts a matching visible tooltip group and clears the read on a reroll', () => {
    const env = makeFakePanorama();
    for (const script of ['sbc_core', 'sbc_store', 'sbc_draft']) vm.runInContext(extractScript(script), env.ctx);
    const card = env.card('Headhunter', ['hasBonus1']);
    const others = [env.card('Extra Health'), env.card('Sprint Boots')];
    env.setCards([card, ...others]);
    const tip = (name: string) => env.P('CitadelTooltipModDetails', '', ['TooltipVisible'], [env.L('ModName', name)]);
    env.tooltipManager._kids.push(tip('Extra Spirit'), tip('Knockdown'));
    const note = card.FindChildTraverse('SbcBonusOne')!;
    env.fireGlobal('gItemDraftOpen', true);
    expect(note.text).toContain('unread');
    env.tooltipManager._kids = [tip('Headhunter'), tip('Extra Spirit')];
    env.fireGlobal('gItemDraftOpen', true);
    expect(note.text).toContain('Extra Spirit');
    env.tooltipManager._kids = [];
    env.fireGlobal('gItemDraftOpen', true);
    expect(note.text).toContain('Extra Spirit');
    env.setCards([card, env.card('Mystic Burst'), others[1]!]);
    env.fireGlobal('gItemDraftOpen', true);
    expect(note.text).toContain('unread');
    env.draftPanel.FindChildTraverse('SbcBonusButtons')!._kids[0]!._events.onactivate![0]!();
    const tile = env.draftPanel.FindChildrenWithClassTraverse('SbcBonusGrid')[0]!._kids[0]!;
    tile._events.onmouseover![0]!();
    const name = env.draftPanel.FindChildTraverse('SbcBonusPicker')!._kids[1]!.text;
    tile._events.onactivate![0]!();
    expect(note.text).toContain(name);
    expect(card.BHasClass('selected')).toBe(false);
    card.RemoveClass('hasBonus1');
    env.fireGlobal('gItemDraftOpen', true);
    expect(note.text).toBe('');
  });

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
    // Everyone's items: inline styles open each player's item row (sbc.css cannot reach the player panels).
    expect(env.bar.BHasClass('SbcDraft')).toBe(true);
    expect(env.draftPanel.BHasClass('SbcTopItems')).toBe(true);
    const hazeNw = env.enemyHaze.FindChildTraverse('PlayerNameNWContainer')!;
    const hazeMods = env.enemyHaze.FindChildTraverse('PlayerModsContainer')!;
    const hazeStats = env.enemyHaze.FindChildTraverse('PlayerStatDetails')!;
    // PlayerInfoContainer supplies the portrait clearance even if Tab opens before cleanup.
    expect(hazeNw.style.opacity).toBe('1');
    expect(hazeNw.style.height).toBe('fit-children');
    expect(hazeStats._parent!.style).toEqual({});
    expect(hazeStats.style).toEqual({});
    expect(hazeNw.FindChildTraverse('PlayerAbilitiesContainer')!.style).toEqual({});
    expect(hazeMods.style).toEqual({ uiScale: '72%' });
    expect(env.enemyHaze.style).toEqual({});
    // Own passive (Restorative Shot) and active (Fleetfoot) items are read; empty/NoAbility slots are skipped.
    // Hidden "?" enemy weapon icon excluded (0W/6S/0V) and negative -15% bullet resist averaged with 33% -> +9% (NOT +24%!)
    const probeLog = env.logs.find(l => l.includes('enemyBar='))!;
    expect(probeLog).toContain('own=[Restorative Shot, Fleetfoot]');
    expect(probeLog).toContain('enemyFeed=[Leech]');
    expect(probeLog).toContain('enemyBar=0W/6S/0V');
    expect(probeLog).toContain('res=9/15');
    // Draft ability chart collapsed by default (since Tab guidance is on!)
    expect(env.draftPanel.FindChildTraverse('SbcRight')!.BHasClass('SbcEmpty')).toBe(true);

    // 3. Close draft: the class comes off, AP reminder shows outside Tab when AP=2
    env.setCards([]);
    env.fireGlobal('gItemDraftOpen', false);
    expect(env.bar.BHasClass('SbcDraft')).toBe(false);
    // Every inline style is handed back to the game's CSS, so Tab shows names and stats again.
    for (const p of [env.enemyHaze, hazeNw, hazeMods, hazeStats]) expect(p.style).toEqual({});
    const nudgeHost = env.abilitiesContainer.FindChildTraverse('SbcApNudgeHost');
    expect(nudgeHost).not.toBeNull();
    expect(nudgeHost!.BHasClass('SbcShow')).toBe(true);
    const nudgeText = nudgeHost!.FindChildTraverse('SbcApNudgeText')!.text;
    expect(nudgeText).toMatch(/^(UPGRADE|SPEND) /);
    // The game's own banner already says "HOLD TAB"; the reminder does not repeat it.
    expect(nudgeText).not.toContain('HOLD TAB');

    // 4. Press Tab (gScoreboardOpen): AP nudge hides, ability column & tier pill highlight, AND hovered tooltip captured from WindowRoot -> #TooltipManager!
    env.modTooltip.visible = true;
    env.fireGlobal('gScoreboardOpen', true);
    expect(nudgeHost!.BHasClass('SbcShow')).toBe(false);
    const highlighted = env.sigButtons.filter(b => b.BHasClass('SbcUpgradeNext'));
    expect(highlighted).toHaveLength(1);
    const ringed = [1, 2, 3].map(t => highlighted[0]!.FindChildTraverse(`AbilityUnlock${t}`)!)
      .filter(p => p.BHasClass('SbcTierNext') || p.BHasClass('SbcTierSave'));
    expect(ringed).toHaveLength(1);

    // 4b. At AP == 0 on Tab, tier pill gets neutral brass (SbcTierNeutral), NEVER emerald SbcTierNext!
    env.apLbl.text = '0';
    env.fireGlobal('gScoreboardOpen', true);
    const nextPill = [1, 2, 3].map(t => highlighted[0]!.FindChildTraverse(`AbilityUnlock${t}`)!).find(p => p.BHasClass('SbcTierNeutral'));
    expect(nextPill).toBeDefined();
    expect(nextPill!.BHasClass('SbcTierNext')).toBe(false);
    env.apLbl.text = '2';

    // 4c. Dead with the camera on a teammate: the HUD shows that teammate's abilities and AP, so the marks and
    //     the reminder stay off until we respawn.
    //     While watching a replay (.replay_playback) or pure spectator mode, Tab marks & AP nudge stay off!
    const [localPlayer, allyPlayer] = env.bar.FindChildTraverse('TeamFriendly')!._kids;
    localPlayer!.AddClass('Dead');
    allyPlayer!.AddClass('SpectatorTarget');
    env.fireGlobal('gScoreboardOpen', true);
    expect(env.sigButtons.some(b => b.BHasClass('SbcUpgradeNext'))).toBe(false);
    expect(nudgeHost!.BHasClass('SbcShow')).toBe(false);
    localPlayer!.RemoveClass('Dead');
    allyPlayer!.RemoveClass('SpectatorTarget');
    env.fireGlobal('gScoreboardOpen', true);
    expect(env.sigButtons.some(b => b.BHasClass('SbcUpgradeNext'))).toBe(true);
    // Dead with the camera still on us: the HUD shows our own hero, so the marks stay.
    localPlayer!.AddClass('Dead');
    localPlayer!.AddClass('SpectatorTarget');
    env.fireGlobal('gScoreboardOpen', true);
    expect(env.sigButtons.some(b => b.BHasClass('SbcUpgradeNext'))).toBe(true);
    localPlayer!.RemoveClass('Dead');
    localPlayer!.RemoveClass('SpectatorTarget');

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

    // Choice 3: the next cards arrive a frame before "CHOICE 3 OF 3" does (seen in game). The clicked Headhunter
    // still counts, and it absorbs Headshot Booster (NOT resurrected!)
    env2.logs.length = 0;
    env2.setCards([env2.card('Rapid Rounds', ['isWeapon']), env2.card('Sprint Boots', ['isArmor']), env2.card('Extra Spirit', ['isTech'])]);
    env2.fireGlobal('gItemDraftOpen', true);
    env2.countLbl.text = 'CHOICE 3 OF 3';
    env2.fireGlobal('gItemDraftOpen', true);
    const choice3Log = env2.logs.filter(l => l.includes('own=[')).pop()!;
    expect(choice3Log).toContain('draft=R1C3');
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

    // Drafts skipped in earlier rounds queue up: "CHOICE 6 OF 8" is this round's first choice, and every pick in the queue still counts.
    env2.logs.length = 0;
    env2.roundLbl.text = 'ROUND 2';
    env2.countLbl.text = 'CHOICE 6 OF 8';
    const q1 = env2.card('Headshot Booster', ['isWeapon']);
    env2.setCards([q1, env2.card('Extra Charge', ['isTech']), env2.card('Healing Rite', ['isArmor'])]);
    env2.fireGlobal('gItemDraftOpen', true);
    expect(env2.logs.find(l => l.includes('own=['))!).toContain('draft=R2C1');
    q1.AddClass('selected');
    env2.fireGlobal('gItemDraftOpen', true);
    env2.logs.length = 0;
    env2.countLbl.text = 'CHOICE 8 OF 8';
    env2.setCards([env2.card('Rapid Rounds', ['isWeapon']), env2.card('Sprint Boots', ['isArmor']), env2.card('Mystic Burst', ['isTech'])]);
    env2.fireGlobal('gItemDraftOpen', true);
    const queueLog = env2.logs.find(l => l.includes('own=['))!;
    expect(queueLog).toContain('draft=R2C3');
    expect(queueLog).toContain('Headshot Booster');
  });

  it.skipIf(!hasVpk)('keeps a bonus item seen once in the HUD after the HUD stops showing it, until an upgrade absorbs it', () => {
    const env = makeFakePanorama();
    const passives = env.abilitiesContainer.FindChildTraverse('hud_passive_items')!;
    passives.RemoveAndDeleteChildren();
    env.abilitiesContainer.FindChildTraverse('ActiveAbilitiesMenu')!.RemoveAndDeleteChildren();
    const showPassive = (name: string | null) => {
      passives.RemoveAndDeleteChildren();
      if (!name) return;
      const slot = env.P('Panel', '', ['ability_container'], [env.L('', name, ['ability_name'])]);
      slot._parent = passives;
      passives._kids.push(slot);
    };
    vm.runInContext(extractScript('sbc_core'), env.ctx);
    vm.runInContext(extractScript('sbc_store'), env.ctx);
    vm.runInContext(extractScript('sbc_settings_ui'), env.ctx);
    vm.runInContext(extractScript('sbc_draft'), env.ctx);
    vm.runInContext('SbcStore.set(null, { debugProbe: true });', env.ctx);
    const ownAt = (count: string) => {
      env.logs.length = 0;
      env.countLbl.text = count;
      env.setCards([env.card('Rapid Rounds', ['isWeapon']), env.card('Sprint Boots', ['isArmor']), env.card('Extra Spirit', ['isTech'])]);
      env.fireGlobal('gItemDraftOpen', true);
      return env.logs.find(l => l.includes('own=['))!;
    };

    env.roundLbl.text = 'ROUND 1';
    showPassive('Headshot Booster');
    expect(ownAt('CHOICE 1 OF 3')).toContain('own=[Headshot Booster]');
    // The next pick takes the HUD slot: the bonus item is still owned.
    showPassive('Extra Charge');
    const later = ownAt('CHOICE 2 OF 3');
    expect(later).toContain('Headshot Booster');
    expect(later).toContain('Extra Charge');
    // Headhunter absorbs Headshot Booster, so it leaves the list.
    showPassive('Headhunter');
    const upgraded = ownAt('CHOICE 3 OF 3');
    expect(upgraded).toContain('Headhunter');
    expect(upgraded).not.toContain('Headshot Booster');
    // Dead, with the camera on a teammate: the HUD shows the teammate's items, which are not ours.
    const [localPlayer, allyPlayer] = env.bar.FindChildTraverse('TeamFriendly')!._kids;
    localPlayer!.AddClass('Dead');
    allyPlayer!.AddClass('SpectatorTarget');
    showPassive('Tankbuster');
    env.roundLbl.text = 'ROUND 2';
    const spectating = ownAt('CHOICE 1 OF 3');
    expect(spectating).toContain('Headhunter');
    expect(spectating).not.toContain('Tankbuster');
    // Respawned, but the item slots still show the teammate for a moment: nothing is taken from them yet.
    localPlayer!.RemoveClass('Dead');
    allyPlayer!.RemoveClass('SpectatorTarget');
    expect(ownAt('CHOICE 2 OF 3')).not.toContain('Tankbuster');
    // Once the HUD has settled on our hero, its items are read again.
    vm.runInContext('(function () { var real = Date.now; Date.now = function () { return real() + 5000; }; })();', env.ctx);
    showPassive('Extra Charge');
    const settled = ownAt('CHOICE 3 OF 3');
    expect(settled).toContain('Extra Charge');
    expect(settled).not.toContain('Tankbuster');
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
    const ringedTiers = [1, 2, 3].filter(t => siblingPips[markedPipsIdx]!.FindChildTraverse(`AbilityUnlock${t}`)!.BHasClass('SbcTierNext'));
    expect(ringedTiers).toHaveLength(1);

    // Reopening the draft after Tab styles the rows again. A player whose item row is not built yet is styled on a
    // later poll, once it exists.
    env.abilitiesContainer.RemoveClass('gScoreboardOpen');
    env.firePanelEvent(env.abilitiesContainer, 'StyleClassesChanged');
    const mods = env.enemyHaze.FindChildTraverse('PlayerModsContainer')!;
    const hazeNw = mods._parent!;
    hazeNw._kids = hazeNw._kids.filter(k => k !== mods);
    env.setCards([env.card('Headshot Booster', ['isWeapon']), env.card('Extra Health', ['isArmor']), env.card('Extra Spirit', ['isTech'])]);
    env.fireGlobal('gItemDraftOpen', true);
    expect(env.bar.BHasClass('SbcDraft')).toBe(true);
    expect(hazeNw.style).toEqual({});
    hazeNw._kids.push(mods);
    env.fireGlobal('gItemDraftOpen', true);
    expect(mods.style.uiScale).toBe('72%');
    env.abilitiesContainer.AddClass('gItemDraftOpen');
    // Holding Tab during the draft hands the rows back to the game's scoreboard, letting go styles them again.
    env.abilitiesContainer.AddClass('gScoreboardOpen');
    env.firePanelEvent(env.abilitiesContainer, 'StyleClassesChanged');
    expect(mods.style).toEqual({});
    env.abilitiesContainer.RemoveClass('gScoreboardOpen');
    env.firePanelEvent(env.abilitiesContainer, 'StyleClassesChanged');
    expect(mods.style.uiScale).toBe('72%');
    // Tab can arrive while the final cards are dismissing, before the game removes them.
    const panels = [env.enemyHaze, hazeNw, ...hazeNw._kids];
    for (const card of env.optBox._kids) card.AddClass('dismiss');
    env.fireGlobal('gScoreboardOpen', true);
    for (const panel of panels) expect(panel.style).toEqual({});
    env.fireGlobal('gScoreboardOpen', false);
    for (const card of env.optBox._kids) card.RemoveClass('dismiss');
    env.fireGlobal('gItemDraftOpen', true);
    expect(mods.style.uiScale).toBe('72%');
    env.fireGlobal('gDetailView', true);
    for (const panel of panels) expect(panel.style).toEqual({});
    env.fireGlobal('gDetailView', false);
    env.abilitiesContainer.RemoveClass('gItemDraftOpen');
    env.fireGlobal('gItemDraftOpen', false);
    env.firePanelEvent(env.optBox, 'PanelLoaded');
    for (const panel of panels) expect(panel.style).toEqual({});
    env.setCards([]);
    env.fireGlobal('gItemDraftOpen', false);
    expect(env.bar.BHasClass('SbcDraft')).toBe(false);
    expect(mods.style).toEqual({});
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
        releaseUrl: 'https://github.com/rndaom/StreetBrawlCompanion/releases/tag/v9.9.0',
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
      args: ['https://github.com/rndaom/StreetBrawlCompanion/releases/tag/v9.9.0'],
    });
    expect(env.dispatchedEvents).toContainEqual({
      event: 'CopyStringToClipboard',
      args: ['https://github.com/rndaom/StreetBrawlCompanion/releases/tag/v9.9.0', ''],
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
      'https://github.com/rndaom/StreetBrawlCompanion/releases/latest',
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

  it.runIf(hasVpk)('adds its panels at the ends of the stock draft layouts', () => {
    type Node = { eType: string; name?: string; child?: { name?: string }; vecChildren?: Node[] };
    const rootIds = (layout: string) => {
      const raw = vpkRead(vpkPath, `panorama/layout/${layout}.vxml_c`);
      const ast = decodeKv3(readResourceBlocks(raw).blocks.find(b => b.type === 'LaCo')!.data) as { m_AST: { m_pRoot: Node } };
      return ast.m_AST.m_pRoot.vecChildren!.find(k => k.eType === 'PANEL')!.vecChildren!.filter(k => k.eType === 'PANEL')
        .map(k => k.vecChildren?.find(a => a.eType === 'PANEL_ATTRIBUTE' && a.name === 'id')?.child?.name ?? '');
    };
    const draft = rootIds('citadel_item_draft_panel');
    expect(draft.at(-1)).toBe('Sbc');
    expect(draft).toContain('DraftPanelContents');
    const option = rootIds('citadel_item_draft_option');
    expect(option[0]).toBe('SbcCardHalo');
    expect(option.slice(-2)).toEqual(['SbcBadge', 'SbcCardNotes']);
    expect(option.length).toBeGreaterThan(3);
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
          releaseUrl: 'https://github.com/rndaom/StreetBrawlCompanion/releases/latest',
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
        releaseUrl: 'https://github.com/rndaom/StreetBrawlCompanion/releases/latest',
        notes: 'New patch support',
      },
    });
  });
});
