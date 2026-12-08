import { useState } from 'react';
import { useChangeLog } from '../changeLog';
import { Details } from './HistoryDialog';
import { ago, when } from './RecycleBinDialog';

/**
 * Everyone's changes, kept for good, newest first: the whole board's, or one card's (`cardId`). A change that's
 * undone leaves the list.
 */
export function ChangeLogList({ cardId }: { cardId?: string }) {
  const { rows, more, loading, error, loadMore } = useChangeLog(cardId);
  const now = Date.now();
  if (error) return <p className="auth-error">{error}</p>;
  if (loading && !rows.length) return <p className="muted small">Loading…</p>;
  if (!rows.length) return <p className="muted small change-log-empty">No changes yet{cardId ? ' to this card' : ''}.</p>;
  return (
    <>
      <ol className="history-list change-log">
        {rows.map((r) => (
          <li key={r.id}>
            <time className="history-time" dateTime={new Date(r.at).toISOString()} title={when(r.at)}>
              {ago(now - r.at)}
            </time>
            <span className="history-what">
              {r.label}
              {r.authorName && <span className="muted small"> · {r.authorName}</span>}
              <Details lines={r.details} />
            </span>
          </li>
        ))}
      </ol>
      {more && (
        <button className="add change-log-more" onClick={loadMore} disabled={loading}>
          Show older changes
        </button>
      )}
    </>
  );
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
