import { useSyncExternalStore } from 'react';
import { supabase } from './supabase';
import { TUTORIAL_SEEN_KEY } from './tutorial';

/**
 * Personal display preferences. Saved to the person's profile (profiles.settings) so they follow them to other
 * devices, with a copy in this browser so the board opens with them straight away.
 */
export interface Prefs {
  /** Open the Documents section when a card is opened (default: yes). */
  documentsOpen: boolean;
  /** How a card opens: ready to edit, or laid out to read (default: edit). */
  cardView: 'edit' | 'read';
  /** Has seen (and closed) the tutorial. Kept with the profile, so it shows once per person, not per device. */
  tutorialSeen?: boolean;
}

const DEFAULTS: Prefs = { documentsOpen: true, cardView: 'edit' };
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
  listeners.forEach((l) => l());
}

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

/**
 * Whether to skip the tutorial when the app opens. The profile says (false: show it again, e.g. reset by
 * `seed-users.mjs --show-tutorial`); people who saw it before this was kept with the profile have it noted in the browser.
 */
export function tutorialSeen(): boolean {
  return current.tutorialSeen ?? !!localStorage.getItem(TUTORIAL_SEEN_KEY);
}

/** Closed the tutorial: don't show it again on its own, on any device. */
export function markTutorialSeen() {
  localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
  if (current.tutorialSeen !== true) void savePrefs({ tutorialSeen: true });
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
