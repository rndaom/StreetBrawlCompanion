/**
 * In-game Street Brawl Companion mod settings schema & sanitizer.
 * Pure ES2020 (no ICU / locale APIs) so it runs identically inside Panorama V8 and Node tests.
 */
export interface ModSettings {
  /** Schema version. */
  v: number;
  /** Timestamp (ms) of the last user save, for resolving session vs persisted storage. */
  t: number;
  /** Mark the item to take in a draft. */
  recommendItems: boolean;
  /** Most active items (with a button to press) to recommend owning (0-4; 4 = any). */
  maxActiveItems: number;
  /** Show the short reason under the recommended item. */
  showReason: boolean;
  /** Mark the re-roll button when re-rolling beats all three cards. */
  showReroll: boolean;
  /** Show everyone's items under top-bar portraits while a draft is open. */
  showTeamItems: boolean;
  /** Mark the next ability upgrade when it can be bought and while Tab is held. */
  recommendUpgrades: boolean;
  /** Mark the ability to put a newly drafted imbue item on. */
  recommendImbues: boolean;
  animations: boolean;
  /** UI scale percentage for the mod's marks (85-120, step 5). */
  uiScale: number;
}

export const DEFAULT_MOD_SETTINGS: ModSettings = {
  v: 2,
  t: 0,
  recommendItems: true,
  maxActiveItems: 4,
  showReason: true,
  showReroll: true,
  showTeamItems: false,
  recommendUpgrades: true,
  recommendImbues: true,
  animations: true,
  uiScale: 100,
};

const SWITCHES = ['recommendItems', 'showReason', 'showReroll', 'showTeamItems', 'recommendUpgrades', 'recommendImbues', 'animations'] as const;

/** Carry the choices of a version 1 save over; its team items default was on, so that one starts from the new default. */
function fromVersion1(old: Record<string, unknown>): Record<string, unknown> {
  const off = old.enabled === false;
  return {
    t: old.t, maxActiveItems: old.maxActiveItems, showReroll: old.showReroll, uiScale: old.uiScale,
    recommendItems: !off,
    showReason: old.reasonDetail !== 'pick',
    recommendUpgrades: !off && !(old.tabAbilityGuide === false && old.apReminder === false),
    recommendImbues: !off,
    animations: old.animations !== 'off' && old.animations !== 'reduced',
  };
}

/** Leniently normalize a saved or partial settings object without throwing. */
export function normalizeModSettings(raw: unknown): ModSettings {
  const out: ModSettings = { ...DEFAULT_MOD_SETTINGS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const saved = raw as Record<string, unknown>;
  const input = saved.v === 1 ? fromVersion1(saved) : saved;
  if (typeof input.t === 'number' && Number.isFinite(input.t) && input.t >= 0) out.t = Math.floor(input.t);
  for (const key of SWITCHES) {
    if (typeof input[key] === 'boolean') out[key] = input[key];
  }
  if (typeof input.maxActiveItems === 'number' && Number.isInteger(input.maxActiveItems) && input.maxActiveItems >= 0 && input.maxActiveItems <= 4) {
    out.maxActiveItems = input.maxActiveItems;
  }
  if (typeof input.uiScale === 'number' && Number.isFinite(input.uiScale)) {
    const snapped = Math.round(input.uiScale / 5) * 5;
    out.uiScale = Math.max(85, Math.min(120, snapped));
  }
  return out;
}
