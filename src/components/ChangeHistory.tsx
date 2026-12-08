import { useState } from 'react';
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
  // one heading per day: Today, Yesterday, then the date
  const days: { day: string; rows: typeof rows }[] = [];
  for (const r of rows) {
    const day = dayLabel(r.at, now);
    if (days[days.length - 1]?.day !== day) days.push({ day, rows: [] });
    days[days.length - 1].rows.push(r);
  }
  return (
    <div className="change-log">
      {days.map((d) => (
        <section key={d.day} className="change-day">
          <h4 className="change-day-head">{d.day}</h4>
          <ol className="change-list">
            {d.rows.map((r) => {
              const u = (r.authorId && users[r.authorId]) || { name: r.authorName || 'Someone', color: '#868e96' };
              const recent = now - r.at < 6 * 3600 * 1000;
              return (
                <li key={r.id} className="change-row">
                  <Avatar name={u.name} color={u.color} initials={u.initials} small title={u.name} />
                  <div className="change-body">
                    <div className="change-top">
                      <span className="change-label">{r.label}</span>
                      <time className="change-time" dateTime={new Date(r.at).toISOString()} title={`${u.name} · ${when(r.at)}`}>
                        {recent ? ago(now - r.at) : clock(r.at)}
                      </time>
                    </div>
                    <Details lines={r.details} />
                  </div>
                </li>
              );
            })}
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

/** A card's "History" section: loaded only once it's opened. */
export function CardHistory({ personId }: { personId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="section card-history" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>History</summary>
      {open && <ChangeLogList cardId={personId} />}
    </details>
  );
}
