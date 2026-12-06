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

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
