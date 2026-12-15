import type { ConflictPolicy } from '../types';

/** Transfer preferences kept in this browser only; the server has no per-user equivalent. */
export interface Prefs {
  conflictPolicy?: ConflictPolicy;
  /** 0 means never; unset means DEFAULT_LINK_HOURS. */
  linkExpiryHours?: number;
}

export const DEFAULT_LINK_HOURS = 7 * 24;

const KEY = 'hermes.prefs';

export function loadPrefs(): Prefs {
  try {
    return JSON.parse(window.localStorage.getItem(KEY) || '{}') || {};
  } catch {
    return {};
  }
}

export function savePrefs(prefs: Prefs) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be unavailable (private mode); preferences then last for the visit only.
  }
}
