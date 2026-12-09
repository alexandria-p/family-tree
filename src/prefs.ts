import { useSyncExternalStore } from 'react';
import { supabase } from './supabase';

/**
 * Personal display preferences. Saved to the person's profile (profiles.settings) so they follow them to other
 * devices, with a copy in this browser so the board opens with them straight away.
 */
export interface Prefs {
  /** Open the Documents section when a card is opened (default: yes). */
  documentsOpen: boolean;
  /** How a card opens: ready to edit, or laid out to read (default: edit). */
  cardView: 'edit' | 'read';
  /** Light or dark colours, or whatever the device is set to (default: light). */
  theme: Theme;
  /** Show the History section on index cards (default: no). Board history is always in the Advanced menu. */
  cardHistory: boolean;
  /** Let me add files to living people's cards, after a warning each time (default: no, they're blocked). */
  livingFiles: boolean;
}
export type Theme = 'light' | 'dark' | 'system';

const DEFAULTS: Prefs = { documentsOpen: true, cardView: 'edit', theme: 'light', cardHistory: false, livingFiles: false };
const KEY = 'ft-prefs';

let current: Prefs = read();
const listeners = new Set<() => void>();

function read(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

function set(next: Prefs) {
  current = next;
  localStorage.setItem(KEY, JSON.stringify(next));
  applyTheme();
  listeners.forEach((l) => l());
}

// ---- theme: `data-theme` on <html> switches the colours (styles.css)
const deviceDark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
/** The colours in use now: light or dark ("system" follows the device). */
export function resolvedTheme(theme: Theme = current.theme): 'light' | 'dark' {
  return theme === 'system' ? (deviceDark?.matches ? 'dark' : 'light') : theme;
}
export function applyTheme(theme: Theme = current.theme) {
  document.documentElement.dataset.theme = resolvedTheme(theme);
}
applyTheme();
deviceDark?.addEventListener('change', () => {
  if (current.theme !== 'system') return;
  current = { ...current }; // a new snapshot, so the board redraws in the new colours
  applyTheme();
  listeners.forEach((l) => l());
});

/** After sign-in: take the preferences stored with the profile. */
export function loadPrefs(settings: unknown) {
  if (settings && typeof settings === 'object') set({ ...DEFAULTS, ...(settings as Partial<Prefs>) });
}

/** Change preferences here and in the profile (when signed in). */
export async function savePrefs(patch: Partial<Prefs>): Promise<string | null> {
  const next = { ...current, ...patch };
  set(next);
  if (!supabase) return null;
  const { data } = await supabase.auth.getUser();
  if (!data.user) return null;
  const { error } = await supabase.from('profiles').update({ settings: next }).eq('id', data.user.id);
  return error ? `Couldn't save your preferences: ${error.message}` : null;
}

/** The preferences now (outside React). */
export const getPrefs = (): Prefs => current;

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
