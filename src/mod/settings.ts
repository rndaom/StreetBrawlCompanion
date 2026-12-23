/**
 * In-game Street Brawl Companion mod settings schema & sanitizer.
 * Pure ES2020 (no ICU / locale APIs) so it runs identically inside Panorama V8 and Node tests.
 */
export type ReasonDetail = 'full' | 'compact' | 'pick';
export type AnimationMode = 'full' | 'reduced' | 'off';

export interface ModSettings {
  /** Schema version. */
  v: number;
  /** Timestamp (ms) of the last user save, for resolving session vs persisted storage. */
  t: number;
  /** Master enable toggle for all mod overlays & guides. */
  enabled: boolean;
  /** Maximum active items (with a button to press) the advisor recommends owning (0-4; 4 = no limit). */
  maxActiveItems: number;
  /** Show the re-roll headline and button callout when re-rolling beats all three cards. */
  showReroll: boolean;
  /** How much explanation to show in the left column during a draft. */
  reasonDetail: ReasonDetail;
  /** Show everyone's items under top-bar portraits while a draft is open. */
  showTeamItems: boolean;
  /** Keep this match’s draft history in the HUD until the next match. */
  matchReview: boolean;
  /** Highlight the next ability and tier pill on the Tab ability upgrade bar. */
  tabAbilityGuide: boolean;
  /** Show a subtle reminder above the AP counter when you have enough AP to upgrade. */
  apReminder: boolean;
  /** Also show the full 4x3 ability upgrade order chart on the right side of the draft screen. */
  draftAbilityChart: boolean;
  /** Dim non-recommended cards so the best pick stands out immediately. */
  dimOtherCards: boolean;
  /** Animation level for entrances, badge stamps, and pulses. */
  animations: AnimationMode;
  /** UI scale percentage for mod panels (85-120, step 5). */
  uiScale: number;
  /** Log item-source diagnostics to the console ([SBC]) for troubleshooting. */
  debugProbe: boolean;
}

export const DEFAULT_MOD_SETTINGS: ModSettings = {
  v: 1,
  t: 0,
  enabled: true,
  maxActiveItems: 4,
  showReroll: true,
  reasonDetail: 'full',
  showTeamItems: true,
  matchReview: false,
  tabAbilityGuide: true,
  apReminder: true,
  draftAbilityChart: false,
  dimOtherCards: true,
  animations: 'full',
  uiScale: 100,
  debugProbe: false,
};

const REASON_DETAILS: readonly ReasonDetail[] = ['full', 'compact', 'pick'];
const ANIMATION_MODES: readonly AnimationMode[] = ['full', 'reduced', 'off'];

/** Leniently normalize a saved or partial settings object without throwing. */
export function normalizeModSettings(raw: unknown): ModSettings {
  const out: ModSettings = { ...DEFAULT_MOD_SETTINGS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const input = raw as Record<string, unknown>;
  if (typeof input.t === 'number' && Number.isFinite(input.t) && input.t >= 0) out.t = Math.floor(input.t);
  for (const key of ['enabled', 'showReroll', 'showTeamItems', 'matchReview', 'tabAbilityGuide', 'apReminder', 'draftAbilityChart', 'dimOtherCards', 'debugProbe'] as const) {
    if (typeof input[key] === 'boolean') out[key] = input[key];
  }
  if (typeof input.maxActiveItems === 'number' && Number.isInteger(input.maxActiveItems) && input.maxActiveItems >= 0 && input.maxActiveItems <= 4) {
    out.maxActiveItems = input.maxActiveItems;
  }
  if (typeof input.reasonDetail === 'string' && (REASON_DETAILS as readonly string[]).indexOf(input.reasonDetail) >= 0) {
    out.reasonDetail = input.reasonDetail as ReasonDetail;
  }
  if (typeof input.animations === 'string' && (ANIMATION_MODES as readonly string[]).indexOf(input.animations) >= 0) {
    out.animations = input.animations as AnimationMode;
  }
  if (typeof input.uiScale === 'number' && Number.isFinite(input.uiScale)) {
    const snapped = Math.round(input.uiScale / 5) * 5;
    out.uiScale = Math.max(85, Math.min(120, snapped));
  }
  return out;
}
