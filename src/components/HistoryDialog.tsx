import type { ChangeLine, UndoEntry } from '../undo';
import { ago, clock } from './RecycleBinDialog';
import { Portal } from './TemplatesDialog';

/**
 * Advanced → History: this person's own recent changes (the undo list), newest at the top. Undone steps are
 * crossed out at the top and can be redone. Clicking a step undoes it and everything after it, or
 * redoes everything up to it.
 */
export function HistoryDialog({
  past,
  future,
  onUndo,
  onRedo,
  onUndoOnly,
  details,
  onClose,
}: {
  past: UndoEntry[];
  future: UndoEntry[];
  onUndo: (steps: number) => void;
  onRedo: (steps: number) => void;
  onUndoOnly: (e: UndoEntry) => void;
  /** Field by field: what the step changed, before → after. */
  details: (e: UndoEntry) => ChangeLine[];
  onClose: () => void;
}) {
  const now = Date.now();
  // future: the last one is the next to redo; shown furthest first so the list reads newest → oldest
  const redoable = future.map((e, i) => ({ e, steps: future.length - i }));
  const done = [...past].reverse().map((e, i) => ({ e, steps: i + 1 }));
  return (
    <Portal>
      <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal history-dialog" role="dialog" aria-labelledby="history-title" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
          <h2 id="history-title">🕘 History</h2>
          <p className="muted small">
            Your own changes from the last hour, most recent at the top, with the time each was made (other people's aren't listed, and the list starts again when the page is
            reloaded). "Undo only this" takes back just that change and keeps everything you did after it; "Undo back to here" takes back that change and everything after it; "Redo" puts undone changes back. Removed things also stay in
            the recycle bin for 30 days.
          </p>
          {!past.length && !future.length ? (
            <p className="muted bin-empty">Nothing yet — your changes will be listed here.</p>
          ) : (
            <>
            <div className="history-order muted small">
              <span>Time</span>
              <span>Most recent at the top ↓ oldest at the bottom</span>
            </div>
            <ol className="history-list">
              {redoable.map(({ e, steps }) => (
                <li key={`f${e.at}${steps}`} className="undone">
                  <time className="history-time" dateTime={new Date(e.at).toISOString()} title={ago(now - e.at)}>
                    {clock(e.at)}
                  </time>
                  <span className="history-what">
                    <s>{e.label ?? 'Change'}</s>
                    <span className="muted small"> · undone</span>
                    <Details lines={details(e)} />
                  </span>
                  <button onClick={() => onRedo(steps)} title={steps === 1 ? 'Redo this' : `Redo this and the ${steps - 1} before it`}>
                    ↷ Redo{steps > 1 ? ` (${steps})` : ''}
                  </button>
                </li>
              ))}
              {done.map(({ e, steps }) => (
                <li key={`p${e.at}${steps}`}>
                  <time className="history-time" dateTime={new Date(e.at).toISOString()} title={ago(now - e.at)}>
                    {clock(e.at)}
                  </time>
                  <span className="history-what">
                    {e.label ?? 'Change'}
                    <Details lines={details(e)} />
                  </span>
                  <span className="history-btns">
                    {steps > 1 && (
                      <button onClick={() => onUndoOnly(e)} title="Undo just this change, and keep everything you did after it">
                        ↶ Undo only this
                      </button>
                    )}
                    <button onClick={() => onUndo(steps)} title={steps === 1 ? 'Undo this' : `Undo this and the ${steps - 1} after it`}>
                      ↶ Undo{steps > 1 ? ` back to here (${steps})` : ''}
                    </button>
                  </span>
                </li>
              ))}
            </ol>
            </>
          )}
          <div className="modal-actions">
            <button onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </Portal>
  );
}

/** "▸ Details": each field the step changed, with its old value crossed out and the new one. Collapsed at first. */
function Details({ lines }: { lines: ChangeLine[] }) {
  if (!lines.length) return null;
  return (
    <details className="history-details">
      <summary>
        Details <span className="muted">({lines.length} change{lines.length === 1 ? '' : 's'})</span>
      </summary>
      <ul>
        {lines.map((l, i) => (
          <li key={i}>
            <span className="hd-where">{l.where}</span>
            <span className="hd-values">
              {l.before ? <del>{l.before}</del> : <span className="muted">(none)</span>}
              <span className="hd-arrow" aria-label="changed to">
                →
              </span>
              {l.after ? <ins>{l.after}</ins> : <span className="muted">(none)</span>}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
