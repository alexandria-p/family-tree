import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Supabase connection. Configured at build time (GitHub Actions variables → deploy.yml):
 *   VITE_SUPABASE_URL              https://<ref>.supabase.co
 *   VITE_SUPABASE_PUBLISHABLE_KEY  sb_publishable_…  (public by design — security comes from login + RLS)
 *   VITE_LOGIN_EMAIL_DOMAIN        optional, see toLoginEmail()
 * When they're not set, the site shows an error: it never falls back to saving in the browser.
 * The one exception is the local demo (`vite --mode demo`, `.env.demo`: VITE_LOCAL_DEMO=1), used only for
 * development and the tutorial screenshots — never for the deployed site (deploy.yml checks).
 */
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const REMEMBER_KEY = 'ft-remember';

/** Development / tutorial screenshots only: no Supabase, the tree is kept in this browser. */
export const LOCAL_DEMO = !(url && key) && import.meta.env.VITE_LOCAL_DEMO === '1';

/**
 * "Remember me": the session is kept in localStorage (survives closing the browser) when ticked,
 * otherwise in sessionStorage (gone when the browser/tab closes).
 */
const rememberStorage = {
  getItem: (k: string) => localStorage.getItem(k) ?? sessionStorage.getItem(k),
  setItem: (k: string, v: string) => {
    const remember = localStorage.getItem(REMEMBER_KEY) !== '0';
    (remember ? localStorage : sessionStorage).setItem(k, v);
    (remember ? sessionStorage : localStorage).removeItem(k);
  },
  removeItem: (k: string) => {
    localStorage.removeItem(k);
    sessionStorage.removeItem(k);
  },
};

/**
 * Passwords and session tokens may only travel encrypted (HTTPS). Plain http is allowed only to this
 * computer (local testing). Sign-in and password changes refuse to send anything otherwise.
 */
const isLocal = (u: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
export function connectionIsEncrypted(): boolean {
  if (!url) return false;
  const api = new URL(url);
  const page = new URL(location.href);
  return (api.protocol === 'https:' || isLocal(api)) && (page.protocol === 'https:' || isLocal(page));
}
export const NOT_ENCRYPTED_MESSAGE =
  "This page isn't using a secure (https) connection, so your password won't be sent. Open the site's https:// address instead.";

export const supabase: SupabaseClient | null =
  url && key
    ? createClient(url, key, {
        auth: { storage: rememberStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      })
    : null;

/**
 * People sign in with a username ("sam.taylor", or just their name "Sam Taylor").
 * Supabase accounts need an email, so a username maps to <username>@<domain>, where the domain defaults to
 * the reserved `.invalid` TLD — those addresses can never receive mail (password resets go through the
 * administrator). Anyone given a real email can type that instead.
 */
export const LOGIN_EMAIL_DOMAIN = (import.meta.env.VITE_LOGIN_EMAIL_DOMAIN as string | undefined) || 'family-tree.invalid';

export function usernameFrom(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, '.')
    .replace(/[^a-z0-9._-]/g, '');
}

export function toLoginEmail(nameOrEmail: string): string {
  const v = nameOrEmail.trim();
  return v.includes('@') ? v.toLowerCase() : `${usernameFrom(v)}@${LOGIN_EMAIL_DOMAIN}`;
}

export const MIN_PASSWORD = 12;
