import { RedoIcon, UndoIcon } from './Icons';
import type { ChangeLine, UndoEntry } from '../undo';
import { Portal } from './TemplatesDialog';
import { ChangeLogList, ChangeRow, byDay } from './ChangeHistory';
import { useChat } from '../chat';

/**
 * Advanced → History: this person's own recent changes (the undo list), newest at the top. Undone steps are
 * crossed out at the top and can be redone. Clicking a step undoes it and everything after it, or
 * redoes everything up to it.
 */
export function HistoryDialog({
  view,
  past,
  future,
  onUndo,
  onRedo,
  onUndoOnly,
  details,
  onClose,
}: {
  /** "board": everyone's changes, kept for good. "mine": my recent changes, to undo or redo. */
  view: 'board' | 'mine';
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
  const { users, myId } = useChat();
  const who = users[myId] ?? { name: 'You', color: '#868e96' };
  // future: the last one is the next to redo; shown furthest first so the list reads newest → oldest
  const redoable = future.map((e, i) => ({ e, steps: future.length - i }));
  const done = [...past].reverse().map((e, i) => ({ e, steps: i + 1 }));
  return (
    <Portal>
      <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal history-dialog" role="dialog" aria-labelledby="history-title" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
          <h2 id="history-title">{view === 'board' ? '📜 Board history' : '🕘 My recent changes'}</h2>
          {view === 'board' ? (
            <>
              <p className="muted small">
                Every change to the tree by anyone, kept for good, most recent at the top: cards added, moved, filled in or removed, connections and lines. Undone changes leave
                the list. To see a card's own history on the card, turn on "Index card history" in your profile's Preferences. To undo your own recent changes, use "Advanced" → "My recent changes".
              </p>
              <ChangeLogList />
            </>
          ) : (
          <>
          <p className="muted small">
            Your own changes from the last hour, most recent at the top, with the time each was made. Undo or redo them here.
          </p>
          {!past.length && !future.length ? (
            <p className="muted bin-empty">Nothing yet — your changes will be listed here.</p>
          ) : (
            <div className="change-log">
              {redoable.length > 0 && (
                <section className="change-day">
                  <h4 className="change-day-head">Undone · redo to bring back</h4>
                  <ol className="change-list">
                    {redoable.map(({ e, steps }) => (
                      <ChangeRow
                        key={`f${e.at}${steps}`}
                        who={who}
                        label={e.label ?? 'Change'}
                        at={e.at}
                        now={now}
                        details={details(e)}
                        undone
                        actions={
                          <button onClick={() => onRedo(steps)} title={steps === 1 ? 'Redo this' : `Redo this and the ${steps - 1} before it`}>
                            <RedoIcon /> Redo{steps > 1 ? ` (${steps})` : ''}
                          </button>
                        }
                      />
                    ))}
                  </ol>
                </section>
              )}
              {byDay(done.map((d) => ({ ...d, at: d.e.at })), now).map((d) => (
                <section key={d.day} className="change-day">
                  <h4 className="change-day-head">{d.day}</h4>
                  <ol className="change-list">
                    {d.rows.map(({ e, steps }) => (
                      <ChangeRow
                        key={`p${e.at}${steps}`}
                        who={who}
                        label={e.label ?? 'Change'}
                        at={e.at}
                        now={now}
                        details={details(e)}
                        actions={
                          <>
                            {steps > 1 && (
                              <button onClick={() => onUndoOnly(e)} title="Undo just this change, and keep everything you did after it">
                                <UndoIcon /> Undo only this
                              </button>
                            )}
                            <button onClick={() => onUndo(steps)} title={steps === 1 ? 'Undo this' : `Undo this and the ${steps - 1} after it`}>
                              <UndoIcon /> {steps > 1 ? `Undo back to here (${steps})` : 'Undo'}
                            </button>
                          </>
                        }
                      />
                    ))}
                  </ol>
                </section>
              ))}
            </div>
          )}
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
export function Details({ lines }: { lines: ChangeLine[] }) {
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
