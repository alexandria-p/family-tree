import { useEffect, useRef, type ReactNode } from 'react';
import type { ChangeLine } from '../undo';
import { useChangeLog } from '../changeLog';
import { useChat } from '../chat';
import { Avatar } from './Presence';
import { Details } from './HistoryDialog';
import { ago, when } from './RecycleBinDialog';

/**
 * Everyone's changes, kept for good, newest first: the whole board's, or one card's (`cardId`). A change that's
 * undone leaves the list.
 */
export function ChangeLogList({ cardId }: { cardId?: string }) {
  const { rows, more, loading, error, loadMore } = useChangeLog(cardId);
  const { users } = useChat();
  const now = Date.now();
  if (error) return <p className="auth-error">{error}</p>;
  if (loading && !rows.length) return <p className="muted small">Loading…</p>;
  if (!rows.length) return <p className="muted small change-log-empty">No changes yet{cardId ? ' to this card' : ''}.</p>;
  return (
    <div className="change-log">
      {byDay(rows, now).map((d) => (
        <section key={d.day} className="change-day">
          <h4 className="change-day-head">{d.day}</h4>
          <ol className="change-list">
            {d.rows.map((r) => (
              <ChangeRow
                key={r.id}
                who={(r.authorId && users[r.authorId]) || { name: r.authorName || 'Someone', color: '#868e96' }}
                label={r.label}
                at={r.at}
                now={now}
                details={r.details}
              />
            ))}
          </ol>
        </section>
      ))}
      {more && (
        <button className="add change-log-more" onClick={loadMore} disabled={loading}>
          Show older changes
        </button>
      )}
    </div>
  );
}

/** Rows grouped under Today, Yesterday, then the date (rows already newest first). */
export function byDay<T extends { at: number }>(rows: T[], now: number): { day: string; rows: T[] }[] {
  const days: { day: string; rows: T[] }[] = [];
  for (const r of rows) {
    const day = dayLabel(r.at, now);
    if (days[days.length - 1]?.day !== day) days.push({ day, rows: [] });
    days[days.length - 1].rows.push(r);
  }
  return days;
}

/**
 * One change: the colour circle and initials of who made it (hover for their name), what happened, when, and
 * "Details". `actions` (undo / redo links) come first on the line below, then Details, so opening Details never moves them.
 */
export function ChangeRow({
  who,
  label,
  at,
  now,
  details,
  undone,
  actions,
}: {
  who: { name: string; color: string; initials?: string };
  label: string;
  at: number;
  now: number;
  details: ChangeLine[];
  undone?: boolean;
  actions?: ReactNode;
}) {
  const recent = now - at < 6 * 3600 * 1000;
  return (
    <li className={'change-row' + (undone ? ' undone' : '')}>
      <Avatar name={who.name} color={who.color} initials={who.initials} small title={who.name} />
      <div className="change-body">
        <div className="change-top">
          <span className="change-label">
            {undone ? <s>{label}</s> : label}
          </span>
          <time className="change-time" dateTime={new Date(at).toISOString()} title={`${who.name} · ${when(at)}`}>
            {recent ? ago(now - at) : clock(at)}
          </time>
        </div>
        {(details.length > 0 || actions) && (
          <div className="change-foot">
            {actions && <span className="change-actions">{actions}</span>}
            <Details lines={details} />
          </div>
        )}
      </div>
    </li>
  );
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function dayLabel(ms: number, now: number): string {
  const d = new Date(ms);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(new Date(now)) - start(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
}

/**
 * A card's history: slides in over the card panel from the right (the card slides a little left behind it).
 * "← Back" slides it away again; closing the card (or clicking the map) closes both.
 */
export function CardHistoryPage({ personId, name, closing, onBack }: { personId: string; name: string; closing: boolean; onBack: () => void }) {
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus({ preventScroll: true }), []);
  return (
    <section
      className={'panel-history' + (closing ? ' closing' : '')}
      aria-label={`History of ${name}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onBack();
        }
      }}
    >
      <header className="panel-history-head">
        <button ref={back} className="panel-history-back" onClick={onBack}>
          ← Back to card
        </button>
        <h2>
          <span className="muted">History of</span> {name}
        </h2>
      </header>
      <div className="panel-history-scroll">
        <ChangeLogList cardId={personId} />
      </div>
    </section>
  );
}
