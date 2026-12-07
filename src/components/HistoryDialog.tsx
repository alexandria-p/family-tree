import type { UndoEntry } from '../undo';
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
  onClose,
}: {
  past: UndoEntry[];
  future: UndoEntry[];
  onUndo: (steps: number) => void;
  onRedo: (steps: number) => void;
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
            reloaded). Undo back to a change to take it and everything after it back; redo to put them back again. Removed things also stay in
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
                  <span className="history-what">{e.label ?? 'Change'}</span>
                  <button onClick={() => onUndo(steps)} title={steps === 1 ? 'Undo this' : `Undo this and the ${steps - 1} after it`}>
                    ↶ Undo{steps > 1 ? ` back to here (${steps})` : ''}
                  </button>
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
