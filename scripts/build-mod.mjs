#!/usr/bin/env node
/**
 * Builds and optionally installs the Street Brawl Companion in-game Panorama mod.
 * Pure Node.js (zero Python dependency):
 *   1. Bundles src/mod/core.ts -> mod/dist/sbc_core.js (with trimmed client data for fast HUD startup).
 *   2. Reads stock Deadlock layouts from the local game's pak01_dir.vpk (no Valve files are stored in this repo).
 *   3. Patches only unconflicted layouts (verified against CompLock HUD++ and other installed addons).
 *   4. Compiles standalone custom layouts (sbc_settings, sbc_ap_nudge), stylesheets, and scripts into
 *      mod/dist/street_brawl_companion_dir.vpk.
 *
 * Usage:
 *   node scripts/build-mod.mjs [--install] [--game <Deadlock folder>] [--skeleton <out.json>]
 */
import { build } from 'esbuild';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  buildLayoutResource,
  buildResource,
  buildScriptResource,
  buildStyleResource,
  decodeKv3,
  encodeKv3,
  readResourceBlocks,
} from './lib/kv3.mjs';
import { readVpkFile, readVpkIndex, vpkWrite } from './lib/vpk.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOD_DIR = path.join(ROOT, 'mod');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const MOD_VERSION = String(PKG.version || '0.9.0');
const REPO_URL = 'https://github.com/rndaom/StreetBrawlCompanion';
const VPK_ASSET_NAME = 'street_brawl_companion_dir.vpk';
const MARK = Buffer.from('street-brawl-companion-mod');
const LEGACY_MARK = Buffer.from('street-brawl-companion-poc');

const LAYOUTS = {
  draft: 'panorama/layout/citadel_item_draft_panel.vxml_c',
  option: 'panorama/layout/citadel_item_draft_option.vxml_c',
  abilityBtn: 'panorama/layout/citadel_hud_ability_button.vxml_c',
  abilityPips: 'panorama/layout/citadel_hud_ability_upgrade_pips.vxml_c',
  abilityIcon: 'panorama/layout/hud_ability_icon.vxml_c',
};

const SCRIPTS = [
  ['sbc_core', 'dist/sbc_core.js'],
  ['sbc_store', 'src/sbc_store.js'],
  ['sbc_settings_ui', 'src/sbc_settings_ui.js'],
  ['sbc_draft', 'src/sbc_draft.js'],
];

const STYLES = [
  ['sbc', 'src/sbc.css'],
  ['sbc_abilities', 'src/sbc_abilities.css'],
  ['sbc_settings', 'src/sbc_settings.css'],
];

const GAME_GUESSES = [
  '/mnt/fast/SteamLibrary/steamapps/common/Deadlock',
  path.join(os.homedir(), '.local/share/Steam/steamapps/common/Deadlock'),
  path.join(os.homedir(), '.steam/steam/steamapps/common/Deadlock'),
  'C:/Program Files (x86)/Steam/steamapps/common/Deadlock',
];

// ---- AST helpers for Panorama layout trees --------------------------------------------------------------
const attrNode = (k, v) => ({
  eType: 'PANEL_ATTRIBUTE',
  name: k,
  child: { eType: 'PANEL_ATTRIBUTE_VALUE', name: String(v) },
});

export function P(kind, id = null, cls = null, kids = [], attrs = {}) {
  const given = {
    ...(id ? { id } : {}),
    ...(cls ? { class: cls } : {}),
    hittest: 'false',
    ...attrs,
  };
  return {
    eType: 'PANEL',
    name: kind,
    vecChildren: [...Object.entries(given).map(([k, v]) => attrNode(k, v)), ...kids],
  };
}

export function L(id = null, cls = null, text = null, attrs = {}) {
  return P('Label', id, cls, [], { ...(text !== null ? { text } : {}), ...attrs });
}

const includeRef = compiledPath => ({
  eType: 'INCLUDE',
  child: { eType: 'REFERENCE_COMPILED', name: compiledPath },
});

export function draftPanels() {
  const title = text => L(null, 'SbcTitle', text);
  return [
    P('Panel', 'Sbc', null, [
      P('Panel', 'SbcLeft', null, [
        L('SbcItem'), L('SbcAlt'), L('SbcImbue', 'SbcEmpty'), L('SbcReason'), P('Panel', 'SbcReasons'),
        P('Panel', 'SbcBonusButtons'),
        P('Panel', 'SbcDraftUpdate', 'SbcEmpty', [
          P('Panel', 'SbcDraftUpdateDot'),
          L('SbcDraftUpdateText', null, ''),
        ]),
      ]),
      P('Panel', 'SbcReroll', null, [L('SbcRerollText', null, 'Recommended')]),
      P('Panel', 'SbcDetails', 'SbcEmpty'),
      P('Panel', 'SbcBonusPicker', 'SbcEmpty'),
      P('Panel', 'SbcRight', null, [
        title('Ability order'), P('Panel', 'SbcAbilities'), L('SbcAbilityNext'), L('SbcAbilityNote', 'SbcNote'),
      ]),
    ], { hittestchildren: 'true' }),
  ];
}

export function optionFirstPanels() {
  return [P('Panel', 'SbcCardHalo')];
}

export function optionLastPanels() {
  return [
    P('Panel', 'SbcBadge', null, [L('SbcBadgeText', null, 'Best pick'), L('SbcBadgeEdge')]),
    P('Panel', 'SbcCardNotes', 'SbcEmpty', [L('SbcMainNote'), L('SbcBonusOne'), L('SbcBonusTwo')]),
  ];
}

export function settingsLayoutAst() {
  // Note: Panorama's BLoadLayout keeps the target panel's own id (#SbcSettingsHost) and loads the XML root
  // panel's children into it. Wrapping #SbcBackdrop + #SbcSettingsPanel inside an outer root Panel ensures
  // #SbcSettingsPanel keeps its exact id and layout rules when loaded dynamically.
  return {
    eType: 'ROOT',
    vecChildren: [
      {
        eType: 'STYLES',
        vecChildren: [
          includeRef('panorama/styles/citadel_base_styles.vcss'),
          includeRef('panorama/styles/sbc_settings.vcss'),
        ],
      },
      P('Panel', null, 'SbcOverlayRoot', [
        P('Panel', 'SbcBackdrop', null, [], { hittest: 'true' }),
        P('Panel', 'SbcSettingsPanel', null, [
          P('Panel', 'SbcSettingsInner', null, [
            P('Panel', 'SbcSettingsHead', null, [
              P('Panel', 'SbcSettingsTitleRow', null, [
                P('Panel', 'SbcSettingsTitles', null, [
                  L('SbcSettingsTitle', null, 'STREET BRAWL'),
                ]),
                P('Button', 'SbcSettingsClose', null, [], { hittest: 'true' }),
              ], { hittest: 'true' }),
            ], { hittest: 'true' }),
            P('Panel', 'SbcUpdateBanner', null, [
              P('Panel', 'SbcUpdateHead', null, [
                P('Panel', 'SbcUpdateGem'),
                L('SbcUpdateTitle', null, 'Update available'),
              ]),
              L('SbcUpdateDesc', null, "Auto-updater didn't apply this update yet."),
              P('Panel', 'SbcUpdateActions', null, [
                P('Button', 'SbcUpdateOpen', null, [L('SbcUpdateOpenLabel', null, 'Open GitHub')], { hittest: 'true' }),
                P('Button', 'SbcUpdateCopy', null, [L('SbcUpdateCopyLabel', null, 'Copy link')], { hittest: 'true' }),
              ], { hittest: 'true' }),
            ], { hittest: 'true' }),
            P('Panel', 'SbcSettingsTabs', null, [], { hittest: 'true' }),
            P('Panel', 'SbcSettingsBodies', null, [], { hittest: 'true' }),
            P('Panel', 'SbcSettingsFoot', null, [
              P('Panel', 'SbcSettingsStatusGem'),
              L('SbcSettingsStatus', null, 'Ready'),
              L('SbcSettingsVersion', null, ''),
              P('Button', 'SbcSettingsReset', null, [L('SbcSettingsResetLabel', null, 'Reset defaults')], { hittest: 'true' }),
            ], { hittest: 'true' }),
          ], { hittest: 'true' }),
          P('Panel', null, 'SbcCorner SbcCornerTL'),
          P('Panel', null, 'SbcCorner SbcCornerTR'),
          P('Panel', null, 'SbcCorner SbcCornerBL'),
          P('Panel', null, 'SbcCorner SbcCornerBR'),
        ], { hittest: 'true' }),
      ], { hittest: 'false' }),
    ],
  };
}

export function apNudgeLayoutAst() {
  return {
    eType: 'ROOT',
    vecChildren: [
      {
        eType: 'STYLES',
        vecChildren: [
          includeRef('panorama/styles/citadel_base_styles.vcss'),
          includeRef('panorama/styles/sbc_abilities.vcss'),
        ],
      },
      P('Panel', null, 'SbcApRoot', [
        P('Panel', 'SbcApNudge', null, [P('Panel', 'SbcApNudgeGem'), L('SbcApNudgeText', null, '')], { hittestchildren: 'false' }),
      ], { hittest: 'false', hittestchildren: 'false' }),
    ],
  };
}

/** Patch a stock Source 2 .vxml_c buffer with extra panels, stylesheets, and script includes. */
export function patchLayout(stockBuf, panelName, { last = [], first = [], styles = [], scripts = [] }) {
  const { blocks } = readResourceBlocks(stockBuf);
  const kinds = blocks.map(b => b.type);
  const blockMap = new Map(blocks.map(b => [b.type, b.data]));
  if (!blockMap.has('LaCo') || !blockMap.has('DATA')) {
    throw new Error(`Unexpected layout blocks [${kinds.join(', ')}] for ${panelName}`);
  }
  const tree = decodeKv3(blockMap.get('LaCo'));
  const root = tree.m_AST.m_pRoot;
  if (root.eType !== 'ROOT') throw new Error(`Expected ROOT AST node in ${panelName}`);
  const kids = root.vecChildren;
  const panels = kids.filter(k => k.eType === 'PANEL');
  if (panels.length !== 1 || panels[0].name !== panelName) {
    throw new Error(`Expected single top panel ${panelName}, found ${panels.map(p => p.name).join(', ')}`);
  }
  const inner = panels[0].vecChildren;
  if (!Array.isArray(inner)) throw new Error(`${panelName} has no vecChildren`);
  let attrEnd = 0;
  while (attrEnd < inner.length && inner[attrEnd].eType === 'PANEL_ATTRIBUTE') attrEnd++;
  if (first.length) inner.splice(attrEnd, 0, ...first);
  if (last.length) inner.push(...last);

  const styleNodes = kids.filter(k => k.eType === 'STYLES');
  if (styleNodes.length !== 1) throw new Error(`${panelName} has unexpected STYLES count (${styleNodes.length})`);
  if (!Array.isArray(styleNodes[0].vecChildren)) {
    styleNodes[0].vecChildren = styleNodes[0].child ? [styleNodes[0].child] : [];
    delete styleNodes[0].child;
  }
  for (const s of styles) styleNodes[0].vecChildren.push(includeRef(`panorama/styles/${s}.vcss`));

  if (scripts.length) {
    const existingScripts = kids.find(k => k.eType === 'SCRIPTS');
    const includes = scripts.map(s => includeRef(`panorama/scripts/${s}.vjs`));
    if (existingScripts) {
      if (!Array.isArray(existingScripts.vecChildren)) {
        existingScripts.vecChildren = existingScripts.child ? [existingScripts.child] : [];
        delete existingScripts.child;
      }
      existingScripts.vecChildren.push(...includes);
    } else {
      kids.splice(kids.indexOf(styleNodes[0]) + 1, 0, { eType: 'SCRIPTS', vecChildren: includes });
    }
  }

  const laco = encodeKv3(tree);
  // Verify exact structural round-trip before writing.
  decodeKv3(laco);
  const oldData = blockMap.get('DATA');
  const newData = Buffer.from(oldData);
  newData.writeUInt32LE(zlib.crc32(laco) >>> 0, 0);
  blockMap.set('DATA', newData);
  blockMap.set('LaCo', laco);
  return buildResource(3, kinds.map(k => [k, blockMap.get(k)]));
}

// ---- esbuild data-trimming plugin for minimal HUD footprint ---------------------------------------------
const IMBUE_PROP_RE = /^(AbilityCooldown|AbilityCooldownBetweenCharge|AbilityCharges|AbilityCastRange|Radius)$|Duration$|Damage$|DPS|DamagePer|ProcDamageBase/;
const IMBUE_SCALES = new Set(['ETechPower', 'ETechDuration', 'ETechRange', 'ETechRadius']);

/** Exact pre-aggregation of 100% of a hero's abilityOrders into <=255 rank states + 12 usual positions. */
export function packAbilityTable(rows) {
  const PRIOR = 500, MIN_SHARE = 0.1, TIE_MARGIN = 0.01, MIN_STEP = 30, MIN_TOTAL = 30;
  const buckets = new Map();
  const pos = new Array(12).fill(0);
  const wt = new Array(12).fill(0);
  for (const row of rows) {
    const order = row.order;
    const seen = [0, 0, 0, 0];
    for (let i = 0; i < order.length; i++) {
      const slot = order.charCodeAt(i) - 48;
      if (slot < 0 || slot > 3) break;
      const stateKey = `${seen[0]}${seen[1]}${seen[2]}${seen[3]}`;
      let map = buckets.get(stateKey);
      if (!map) { map = new Map(); buckets.set(stateKey, map); }
      const entry = map.get(slot);
      if (entry) { entry.wins += row.wins; entry.matches += row.matches; }
      else map.set(slot, { wins: row.wins, matches: row.matches });
      seen[slot]++;
      if (seen[slot] <= 3) {
        const idx = slot * 3 + (seen[slot] - 1);
        pos[idx] += i * row.matches;
        wt[idx] += row.matches;
      }
    }
  }
  const packed = [];
  for (const [stateKey, map] of buckets) {
    const ranks = [stateKey.charCodeAt(0) - 48, stateKey.charCodeAt(1) - 48, stateKey.charCodeAt(2) - 48, stateKey.charCodeAt(3) - 48];
    const vals = [...map.values()];
    const total = vals.reduce((s, x) => s + x.matches, 0);
    if (total < MIN_TOTAL) continue;
    const base = vals.reduce((s, x) => s + x.wins, 0) / total;
    const candidates = [...map.entries()]
      .filter(([slot, step]) => ranks[slot] < 3 && step.matches / total >= MIN_SHARE)
      .map(([slot, step]) => ({ slot, step, smoothed: (step.wins + PRIOR * base) / (step.matches + PRIOR) }));
    if (!candidates.length) continue;
    const popular = [...candidates].sort((a, b) => b.step.matches - a.step.matches || a.slot - b.slot)[0];
    const best = candidates.filter(c => c.step.matches >= MIN_STEP).sort((a, b) => b.smoothed - a.smoothed || a.slot - b.slot)[0];
    const chosen = best && best.smoothed - popular.smoothed >= TIE_MARGIN ? best : popular;
    const peers = candidates.reduce((mask, c) => c.step.matches >= MIN_STEP && c.smoothed >= chosen.smoothed - TIE_MARGIN
      ? mask | (1 << c.slot) : mask, 0);
    if (chosen === popular) packed.push(`${stateKey}:${chosen.slot}:${chosen.step.wins}:${chosen.step.matches}:${peers}`);
    else packed.push(`${stateKey}:${chosen.slot}:${chosen.step.wins}:${chosen.step.matches}:${popular.slot}:${popular.step.wins}:${popular.step.matches}:${peers}`);
  }
  const usualPos = pos.map((sum, idx) => wt[idx] > 0 ? Math.round((sum / wt[idx]) * 1000) / 1000 : 99);
  return { abilityTablePacked: packed.join('|'), usualPos };
}

export const trimDataPlugin = {
  name: 'trim-data',
  setup(api) {
    api.onLoad({ filter: /data[\\/]street-brawl-data\.json$/ }, args => {
      const data = JSON.parse(fs.readFileSync(args.path, 'utf8'));
      for (const hero of Object.values(data.heroes)) {
        // Pre-aggregate 100% of abilityOrders into <=255 state entries (~95 KB total vs >2 MB raw rows!).
        const table = packAbilityTable(hero.abilityOrders ?? []);
        hero.abilityTablePacked = table.abilityTablePacked;
        hero.usualPos = table.usualPos;
        hero.abilityOrders = [];
        // Drop fields never read by src/mod/core.ts (~116 KB saved for matchups alone).
        // Counter scoring reads only the smoothed delta and sample size.
        for (const stat of Object.values(hero.versusItemStats ?? {})) delete stat.winRate;
        delete hero.matchups;
        delete hero.winRate;
        delete hero.matches;
        delete hero.type;
        delete hero.gun;
      }
      return { contents: JSON.stringify(data), loader: 'json' };
    });
    api.onLoad({ filter: /data[\\/]broker-items\.json$/ }, args => {
      const { items, results } = JSON.parse(fs.readFileSync(args.path, 'utf8'));
      // Results as [winRate, matches, delta] in item order, as src/mod/broker.ts reads them (~185 KB to ~54 KB).
      const pack = own => items.map(({ id }) => own[id] ? [own[id].winRate, own[id].matches, own[id].delta] : 0);
      return { contents: JSON.stringify({
        items: items.map(({ tags, onePerTeam, ...item }) => item),
        results: results && { heroPriorMatches: results.heroPriorMatches, all: pack(results.all),
          heroes: Object.fromEntries(Object.entries(results.heroes).map(([hero, own]) => [hero, pack(own)])) },
      }), loader: 'json' };
    });
    api.onLoad({ filter: /data[\\/]context-catalog\.json$/ }, args => {
      const data = JSON.parse(fs.readFileSync(args.path, 'utf8'));
      // Mod uses APP_CATALOG.heroes; stripping context-catalog.heroes saves ~171 KB.
      data.heroes = [];
      data.items = data.items.map(({ id, tier, componentIds, baseStats, enhancedStats, tooltipSections }) => ({
        id, tier, componentIds, baseStats, enhancedStats, tooltipSections: tooltipSections.slice(0, 1),
      }));
      data.abilities = data.abilities.map(({ id, heroId, slot, name, abilityType, imageUrl, properties, upgrades }) => ({
        id, heroId, slot, name, abilityType, imageUrl,
        upgrades: upgrades.map(({ tier, properties }) => ({ tier,
          properties: properties.map(({ name, numericBonus }) => ({ name, numericBonus })),
        })),
        properties: (properties ?? [])
          .filter(p => IMBUE_PROP_RE.test(p.name) || IMBUE_SCALES.has(p.scale?.specific_stat_scale_type))
          .map(({ name: pName, numericValue, scale }) => ({
            name: pName, numericValue,
            scale: IMBUE_SCALES.has(scale?.specific_stat_scale_type) ? { specific_stat_scale_type: scale.specific_stat_scale_type } : null,
          })),
      }));
      delete data.researchEvidence;
      delete data.limitations;
      delete data.sources;
      delete data.hudGlyphs;
      return { contents: JSON.stringify(data), loader: 'json' };
    });
  },
};

function findGame(explicitArg) {
  for (const candidate of explicitArg ? [explicitArg] : GAME_GUESSES) {
    const resolved = candidate.startsWith('~') ? path.join(os.homedir(), candidate.slice(1)) : candidate;
    if (fs.existsSync(path.join(resolved, 'game', 'citadel', 'pak01_dir.vpk'))) return resolved;
  }
  throw new Error('Deadlock installation not found. Pass --game <Deadlock folder>.');
}

function skeletonOf(node) {
  const attrs = {};
  const kids = [];
  for (const ch of node.vecChildren ?? []) {
    if (ch.eType === 'PANEL_ATTRIBUTE') attrs[ch.name] = ch.child?.name ?? '';
    else if (ch.eType === 'PANEL') kids.push(skeletonOf(ch));
  }
  return {
    type: node.name,
    id: attrs.id ?? '',
    cls: (attrs.class ?? '').split(/\s+/).filter(Boolean),
    text: attrs.text ?? '',
    kids,
  };
}

function checkAddonCollisions(addonsDir, targetPakName, ourFilePaths) {
  const targetMatch = /^pak(\d+)_dir\.vpk$/i.exec(targetPakName);
  const targetNum = targetMatch ? Number(targetMatch[1]) : 99;
  const collisions = [];
  if (!fs.existsSync(addonsDir)) return collisions;
  const wantLower = ourFilePaths.map(p => [p, p.toLowerCase()]);
  for (const entry of fs.readdirSync(addonsDir).sort()) {
    const m = /^pak(\d+)_dir\.vpk$/i.exec(entry);
    if (!m || entry.toLowerCase() === targetPakName.toLowerCase()) continue;
    const otherNum = Number(m[1]);
    try {
      const idx = readVpkIndex(path.join(addonsDir, entry));
      const otherLower = new Set([...idx.entries.keys()].map(k => k.toLowerCase()));
      for (const [filePath, low] of wantLower) {
        if (otherLower.has(low)) {
          collisions.push(otherNum < targetNum ? `${entry} shadows ${filePath}` : `${targetPakName} would shadow ${entry} (${filePath})`);
        }
      }
    } catch { /* ignore unreadable foreign pak */ }
  }
  return collisions;
}

export async function buildMod(options = {}) {
  const distDir = path.join(MOD_DIR, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  const coreOut = path.join(distDir, 'sbc_core.js');
  await build({
    entryPoints: [path.join(ROOT, 'src/mod/core.ts')],
    outfile: coreOut,
    bundle: true,
    minify: true,
    format: 'iife',
    globalName: 'SbcCore',
    platform: 'neutral',
    target: 'es2020',
    mainFields: ['module', 'main'],
    define: { __SBC_MOD_VERSION__: JSON.stringify(MOD_VERSION) },
    plugins: [trimDataPlugin],
  });
  const coreKb = Math.round(fs.statSync(coreOut).size / 1024);
  console.log(`Bundled ${path.relative(ROOT, coreOut)} (${coreKb} KB).`);

  if (options.skeletonOnly) {
    fs.writeFileSync(options.skeletonOnly, JSON.stringify({ draft: draftPanels().map(skeletonOf) }));
    return { coreOut, coreKb };
  }

  const gameDir = findGame(options.game);
  const citadel = path.join(gameDir, 'game', 'citadel');
  const steamInf = fs.readFileSync(path.join(citadel, 'steam.inf'), 'utf8');
  const version = /ClientVersion=(\d+)/.exec(steamInf)?.[1] ?? 'unknown';
  const stockIndex = readVpkIndex(path.join(citadel, 'pak01_dir.vpk'));
  const readStock = filePath => readVpkFile(stockIndex, filePath);

  const files = {
    [LAYOUTS.draft]: patchLayout(readStock(LAYOUTS.draft), 'CitadelItemDraftPanel', {
      last: draftPanels(),
      styles: ['sbc'],
      scripts: SCRIPTS.map(([name]) => name),
    }),
    [LAYOUTS.option]: patchLayout(readStock(LAYOUTS.option), 'CitadelItemDraftOption', {
      first: optionFirstPanels(),
      last: optionLastPanels(),
      styles: ['sbc'],
    }),
    [LAYOUTS.abilityBtn]: patchLayout(readStock(LAYOUTS.abilityBtn), 'CitadelHudAbilityButton', {
      styles: ['sbc_abilities'],
    }),
    [LAYOUTS.abilityPips]: patchLayout(readStock(LAYOUTS.abilityPips), 'CitadelHudAbilityUpgradePips', {
      styles: ['sbc_abilities'],
    }),
    [LAYOUTS.abilityIcon]: patchLayout(readStock(LAYOUTS.abilityIcon), 'CitadelAbilityIcon', {
      styles: ['sbc_abilities'],
    }),
    'panorama/layout/sbc_settings.vxml_c': buildLayoutResource('sbc_settings', settingsLayoutAst()),
    'panorama/layout/sbc_ap_nudge.vxml_c': buildLayoutResource('sbc_ap_nudge', apNudgeLayoutAst()),
  };

  for (const [name, relPath] of STYLES) {
    files[`panorama/styles/${name}.vcss_c`] = buildStyleResource(name, fs.readFileSync(path.join(MOD_DIR, relPath)));
  }
  for (const [name, relPath] of SCRIPTS) {
    files[`panorama/scripts/${name}.vjs_c`] = buildScriptResource(name, fs.readFileSync(path.join(MOD_DIR, relPath)));
  }
  files['addoninfo.txt'] = Buffer.from(
    `"AddonInfo"\n{\n    addontitle "Street Brawl Companion"\n    addonversion "${MOD_VERSION}"\n    addonnote "${MARK.toString('utf8')}"\n    builtforclient "${version}"\n}\n`,
    'utf8',
  );

  const pack = vpkWrite(files);
  const vpkOut = path.join(distDir, VPK_ASSET_NAME);
  fs.writeFileSync(vpkOut, pack);
  console.log(`Packed ${path.relative(ROOT, vpkOut)} (${Math.round(pack.length / 1024)} KB, ${Object.keys(files).length} files) for client ${version}.`);

  if (options.writeManifest) {
    const manifestPath = writeVersionManifest(vpkOut, version, options.notes);
    console.log(`Wrote ${path.relative(ROOT, manifestPath)} (v${MOD_VERSION}, client ${version}).`);
  }

  let installedPath = null;
  if (options.install) {
    const addons = path.join(citadel, 'addons');
    fs.mkdirSync(addons, { recursive: true });
    let mine = null;
    let free = null;
    for (let n = 1; n < 100; n++) {
      const p = path.join(addons, `pak${String(n).padStart(2, '0')}_dir.vpk`);
      if (!fs.existsSync(p)) {
        if (!free) free = p;
      } else {
        const sz = fs.statSync(p).size;
        if (sz < (16 << 20)) {
          const raw = fs.readFileSync(p);
          if (raw.includes(MARK) || raw.includes(LEGACY_MARK)) { mine = p; break; }
        }
      }
    }
    const dst = mine ?? free;
    if (!dst) throw new Error('No free pakNN_dir.vpk slot available in addons/');

    // Verify zero layout/asset collisions against higher-priority (lower-numbered) addons like CompLock HUD++.
    const ourAssets = Object.keys(files).filter(f => f !== 'addoninfo.txt');
    const collisions = checkAddonCollisions(addons, path.basename(dst), ourAssets);
    if (collisions.length) {
      throw new Error(`Addon conflict detected:\n  - ${collisions.join('\n  - ')}`);
    }

    const tmp = `${dst}.new`;
    fs.writeFileSync(tmp, pack);
    fs.renameSync(tmp, dst);
    installedPath = dst;
    console.log(`Installed ${dst} (0 collisions with existing addons).`);

    const gameinfo = fs.readFileSync(path.join(citadel, 'gameinfo.gi'), 'utf8');
    if (!/^\s*Game\s+citadel\/addons\s*$/m.test(gameinfo)) {
      console.warn('WARNING: gameinfo.gi has no "Game citadel/addons" search path; Deadlock will not load addons.');
    }
  }

  return { coreOut, coreKb, vpkOut, vpkBytes: pack.length, fileCount: Object.keys(files).length, version, modVersion: MOD_VERSION, installedPath };
}

export function writeVersionManifest(vpkPath, clientVersion, notes) {
  const manifestPath = path.join(ROOT, 'docs', 'version.json');
  const vpkBytes = fs.readFileSync(vpkPath);
  const sha256 = crypto.createHash('sha256').update(vpkBytes).digest('hex');
  let resolvedNotes = typeof notes === 'string' && notes.trim() ? notes.trim() : '';
  if (!resolvedNotes && fs.existsSync(manifestPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (String(prev.version) === MOD_VERSION && String(prev.clientVersion) === String(clientVersion) && typeof prev.notes === 'string' && prev.notes.trim()) {
        resolvedNotes = prev.notes.trim();
      }
    } catch { /* ignore invalid existing manifest */ }
  }
  if (!resolvedNotes) {
    resolvedNotes = `In-game Street Brawl mod for Deadlock client ${clientVersion}.`;
  }
  const tag = `v${MOD_VERSION}`;
  const manifest = {
    version: MOD_VERSION,
    tag,
    clientVersion: String(clientVersion),
    releaseUrl: `${REPO_URL}/releases/latest`,
    assetName: VPK_ASSET_NAME,
    downloadUrl: `${REPO_URL}/releases/download/${tag}/${VPK_ASSET_NAME}`,
    sha256,
    notes: resolvedNotes,
  };
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifestPath;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const gameIdx = args.indexOf('--game');
  const skelIdx = args.indexOf('--skeleton');
  const notesIdx = args.indexOf('--notes');
  buildMod({
    install: args.includes('--install'),
    writeManifest: args.includes('--write-manifest'),
    notes: notesIdx >= 0 ? args[notesIdx + 1] : null,
    game: gameIdx >= 0 ? args[gameIdx + 1] : null,
    skeletonOnly: skelIdx >= 0 ? args[skelIdx + 1] : null,
  }).catch(err => {
    console.error(`Mod build failed: ${err.message}`);
    process.exit(1);
  });
}
