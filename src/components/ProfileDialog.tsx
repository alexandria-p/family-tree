import { useState } from 'react';
import { LimitedInput } from './Limited';
import { LIMIT } from '../limits';
import { PEER_COLORS, PEER_COLOR_NAMES, initials as deriveInitials, saveMe, type Me } from '../collab';
import { Avatar } from './Presence';
import { supabase } from '../supabase';
import { signOut } from './AuthGate';
import { applyTheme, savePrefs, usePrefs, type Theme } from '../prefs';

/** "Your profile": name, initials and colour shown to collaborators. Saved in this browser. */
export function ProfileDialog({ me, onSave, onClose }: { me: Me | null; onSave: (me: Me) => void; onClose?: () => void }) {
  const [name, setName] = useState(me?.name ?? '');
  const [ini, setIni] = useState(me?.initials ?? '');
  const [color, setColor] = useState(me?.color ?? PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)]);

  const prefs = usePrefs();
  const [docsOpen, setDocsOpen] = useState(prefs.documentsOpen);
  const [cardView, setCardView] = useState(prefs.cardView);
  const [theme, setTheme] = useState(prefs.theme);
  const [cardHistory, setCardHistory] = useState(prefs.cardHistory);
  const [livingFiles, setLivingFiles] = useState(prefs.livingFiles);
  /** Try a theme while choosing (put back on Cancel). */
  const pickTheme = (t: Theme) => {
    setTheme(t);
    applyTheme(t);
  };
  const cancel = () => {
    applyTheme(prefs.theme);
    onClose?.();
  };
  const [error, setError] = useState('');
  const submit = async () => {
    if (!name.trim()) return;
    const next = saveMe({ name, color, initials: ini }, me);
    if (supabase) {
      // Signed in: the profile is stored in Supabase so it follows you to other devices.
      const { data } = await supabase.auth.getUser();
      if (data.user) {
        next.userId = data.user.id;
        const { error } = await supabase
          .from('profiles')
          .upsert({ id: data.user.id, name: next.name, initials: next.initials ?? '', color: next.color });
        if (error) return setError(`Couldn't save your profile: ${error.message}`);
      }
    }
    if (docsOpen !== prefs.documentsOpen || cardView !== prefs.cardView || theme !== prefs.theme || cardHistory !== prefs.cardHistory || livingFiles !== prefs.livingFiles) {
      const err = await savePrefs({ documentsOpen: docsOpen, cardView, theme, cardHistory, livingFiles });
      if (err) return setError(err);
    }
    onSave(next);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => onClose && e.target === e.currentTarget && cancel()}>
      <form
        className="modal narrow"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>{me ? 'Your profile' : 'Welcome! Tell us who you are'}</h2>
        <p className="muted small">
          {me ? '' : 'Looks like this is your first time here. '}Choose your name, initials and colour. Other people working on
          the tree see your cursor, the cards you have open and the fields you're editing in this colour. You can change these
          later by clicking "You" at the top right. {supabase ? 'Saved to your account.' : 'Saved in this browser.'}
        </p>
        <div className="profile-preview">
          <Avatar name={name || '?'} initials={ini} color={color} />
          <span className="peer-cursor-label static" style={{ background: color }}>
            {name || 'Your name'}
          </span>
        </div>
        <div className="field">
          <label>Your name</label>
          <LimitedInput max={LIMIT.profileName} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Alex Smith" />
        </div>
        <div className="field">
          <label>Initials (optional, up to 3 letters)</label>
          <input
            value={ini}
            maxLength={3}
            onChange={(e) => setIni(e.target.value.toUpperCase())}
            placeholder={deriveInitials(name || '?')}
            className="initials-input"
          />
        </div>
        <div className="field">
          <label>Colour{PEER_COLOR_NAMES[color] ? `: ${PEER_COLOR_NAMES[color]}` : ': Custom'}</label>
          <div className="swatches">
            {PEER_COLORS.map((c) => (
              <button
                type="button"
                key={c}
                className={'swatch' + (c === color ? ' on' : '')}
                style={{ background: c }}
                onClick={() => setColor(c)}
                aria-label={PEER_COLOR_NAMES[c]}
                title={PEER_COLOR_NAMES[c]}
              />
            ))}
            <label className="swatch custom" title="Custom colour" style={{ background: PEER_COLORS.includes(color) ? undefined : color }}>
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />+
            </label>
          </div>
        </div>
        {me && (
          <fieldset className="prefs">
            <legend>Preferences</legend>
            <label className="pref-row">
              <span>Colours</span>
              <select value={theme} onChange={(e) => pickTheme(e.target.value as Theme)}>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
                <option value="system">Match my device</option>
              </select>
            </label>
            <label className="pref-row">
              <span>Open cards in</span>
              <select value={cardView} onChange={(e) => setCardView(e.target.value as 'edit' | 'read')}>
                <option value="edit">Edit view</option>
                <option value="read">Read view</option>
              </select>
            </label>
            <label className="pref-row">
              <span>Documents section on a card</span>
              <select value={docsOpen ? 'open' : 'closed'} onChange={(e) => setDocsOpen(e.target.value === 'open')}>
                <option value="open">Open</option>
                <option value="closed">Closed</option>
              </select>
            </label>
            <label className="pref-row">
              <span>Index card history</span>
              <select value={cardHistory ? 'show' : 'hide'} onChange={(e) => setCardHistory(e.target.value === 'show')}>
                <option value="hide">Hidden</option>
                <option value="show">Shown</option>
              </select>
            </label>
            <label className="pref-row">
              <span>Files for living people</span>
              <select value={livingFiles ? 'warn' : 'block'} onChange={(e) => setLivingFiles(e.target.value === 'warn')}>
                <option value="block">Blocked</option>
                <option value="warn">Ask each time</option>
              </select>
            </label>
          </fieldset>
        )}
        {error && <p className="auth-error">{error}</p>}
        <div className="modal-actions">
          {supabase && me && (
            <button type="button" className="link danger" onClick={() => signOut()}>
              Sign out
            </button>
          )}
          <span className="spacer" />
          {onClose && (
            <button type="button" onClick={cancel}>
              Cancel
            </button>
          )}
          <button className="primary" type="submit" disabled={!name.trim()}>
            {me ? 'Save' : 'Start'}
          </button>
        </div>
      </form>
    </div>
  );
}
