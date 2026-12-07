import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { LimitedInput } from './Limited';
import { LIMIT } from '../limits';
import { loadPrefs } from '../prefs';
import type { Session } from '@supabase/supabase-js';
import { PEER_COLORS, type Me } from '../collab';
import { uid } from '../model';
import { connectionIsEncrypted, LOCAL_DEMO, MIN_PASSWORD, NOT_ENCRYPTED_MESSAGE, REMEMBER_KEY, supabase, toLoginEmail } from '../supabase';

/**
 * Wraps the app: sign-in screen → (first sign-in) choose your own password → load your profile → app.
 * Without Supabase configured it shows an error (never a browser-only version), except in the local demo.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const preview = LOCAL_DEMO && location.hash === '#preview-login'; // tutorial screenshot of the sign-in screen
  const [session, setSession] = useState<Session | null | undefined>(supabase ? undefined : null);
  const [ready, setReady] = useState(!supabase);
  const [tempPassword, setTempPassword] = useState('');

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  // Signed in: load the profile (name, initials, colour) and use it as this tab's identity.
  useEffect(() => {
    if (!supabase || !session || session.user.user_metadata?.must_change_password) return;
    let alive = true;
    setReady(false);
    (async () => {
      const u = session.user;
      const { data } = await supabase.from('profiles').select('name, initials, color, settings').eq('id', u.id).maybeSingle();
      if (!alive) return;
      loadPrefs(data?.settings);
      const name = data?.name || (u.user_metadata?.name as string) || '';
      const me: Me = {
        id: uid(), // per tab, so two tabs of the same person show as two cursors
        userId: u.id,
        name,
        color: data?.color || PEER_COLORS[0],
        initials: data?.initials || undefined,
      };
      if (name) sessionStorage.setItem('ft-me', JSON.stringify(me));
      else sessionStorage.removeItem('ft-me'); // no profile yet → the app's welcome step asks
      localStorage.removeItem('ft-me');
      setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, [session]);

  if (preview) return <LoginScreen onSignedIn={() => {}} demo />;
  if (LOCAL_DEMO) return <>{children}</>;
  if (!supabase)
    return (
      <ErrorScreen title="The family tree can't be reached">
        This copy of the site isn't connected to the family tree's database. Contact your system administrator.
      </ErrorScreen>
    );
  if (session === undefined) return <div className="loading">Loading…</div>;
  if (!session) return <LoginScreen onSignedIn={setTempPassword} />;
  if (session.user.user_metadata?.must_change_password) return <ChangePasswordScreen previous={tempPassword} />;
  if (!ready) return <div className="loading">Loading…</div>;
  return <>{children}</>;
}

/** A full-page message in the sign-in card style (used when the shared tree can't be loaded). */
export function ErrorScreen({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="auth-screen">
      <div className="auth-card" role="alert">
        <div className="auth-brand">🌳 Family Tree</div>
        <h1>{title}</h1>
        <p>{children}</p>
        {actions && <div className="gate-actions">{actions}</div>}
      </div>
    </div>
  );
}

export async function signOut() {
  sessionStorage.removeItem('ft-me');
  await supabase?.auth.signOut();
}

function LoginScreen({ onSignedIn, demo }: { onSignedIn: (password: string) => void; demo?: boolean }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(localStorage.getItem(REMEMBER_KEY) !== '0');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!supabase || busy || demo) return;
    setError('');
    if (!connectionIsEncrypted()) return setError(NOT_ENCRYPTED_MESSAGE);
    setBusy(true);
    localStorage.setItem(REMEMBER_KEY, remember ? '1' : '0'); // read by the session storage in src/supabase.ts
    const { error } = await supabase.auth.signInWithPassword({ email: toLoginEmail(name), password });
    setBusy(false);
    if (error) {
      setError(
        error.status === 429
          ? 'Too many attempts. Please wait a few minutes and try again.'
          : /invalid/i.test(error.message)
            ? "That name or password isn't right."
            : `Couldn't sign in: ${error.message}`,
      );
      return;
    }
    onSignedIn(password);
  };

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-brand">🌳 Family Tree</div>
        <h1>Sign in</h1>
        <div className="field">
          <label htmlFor="login-name">Name or username</label>
          <input
            id="login-name"
            maxLength={LIMIT.email}
            autoComplete="username"
            autoCapitalize="none"
            autoFocus
            required
            placeholder="e.g. Sam Taylor"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="login-password">Password</label>
          <input
            id="login-password"
            maxLength={LIMIT.password}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Remember me on this device
        </label>
        <p className="muted small auth-hint">Untick on a shared or public computer.</p>
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <button className="primary auth-submit" type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <button type="button" className="link auth-forgot" onClick={() => setForgot((f) => !f)} aria-expanded={forgot}>
          Forgot password?
        </button>
        {forgot && (
          <p className="auth-forgot-msg" role="status">
            Contact your system administrator to reset your password.
          </p>
        )}
      </form>
    </div>
  );
}

function ChangePasswordScreen({ previous }: { previous: string }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!supabase || busy) return;
    if (pw.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters.`);
    if (pw !== pw2) return setError("The two passwords don't match.");
    if (previous && pw === previous) return setError('Choose a new password, not the one you were given.');
    if (!connectionIsEncrypted()) return setError(NOT_ENCRYPTED_MESSAGE);
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw, data: { must_change_password: false } });
    setBusy(false);
    if (error) setError(/same|different/i.test(error.message) ? 'Choose a new password, not the one you were given.' : error.message);
    // on success the session updates (must_change_password: false) and AuthGate moves on
  };

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-brand">🌳 Family Tree</div>
        <h1>Choose your own password</h1>
        <p className="muted">
          You signed in with a temporary password. Pick a new one that only you know — at least {MIN_PASSWORD} characters. A
          short sentence works well, e.g. "grandma's garden had 3 apple trees".
        </p>
        <div className="field">
          <label htmlFor="new-pw">New password</label>
          <LimitedInput max={LIMIT.password} id="new-pw" type="password" autoComplete="new-password" autoFocus required value={pw} onChange={(e) => setPw(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="new-pw2">Type it again</label>
          <input id="new-pw2" maxLength={LIMIT.password} type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} />
        </div>
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <button className="primary auth-submit" type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save password and continue'}
        </button>
        <button type="button" className="link auth-forgot" onClick={signOut}>
          Sign out
        </button>
      </form>
    </div>
  );
}
