import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** Text of the confirm button (default "Remove"). */
  confirmLabel?: string;
  /** Just tell the person something: one OK button, nothing to cancel. */
  notice?: boolean;
  /** Text of the cancel button (default "Cancel"). */
  cancelLabel?: string;
  /** "warn": a caution, not a removal (the confirm button isn't red). */
  tone?: 'warn';
  /**
   * Run straight from the confirm button's click, before the dialog closes: for something the browser only
   * allows during a click, such as opening the file chooser.
   */
  onConfirm?: () => void;
}

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };
let show: ((p: Pending) => void) | null = null;

/**
 * "Are you sure?" dialog. Resolves true if confirmed. Falls back to the browser's confirm()
 * if no <ConfirmHost /> is mounted.
 */
export function confirmAction(opts: ConfirmOptions): Promise<boolean> {
  if (!show) return Promise.resolve(window.confirm([opts.title, opts.message].filter(Boolean).join('\n\n')));
  return new Promise((resolve) => show!({ ...opts, resolve }));
}

/** A message with a single OK button (e.g. a file that couldn't be uploaded). */
export function tellUser(title: string, message?: string): Promise<void> {
  if (!show) {
    window.alert([title, message].filter(Boolean).join('\n\n'));
    return Promise.resolve();
  }
  return new Promise((resolve) => show!({ title, message, notice: true, resolve: () => resolve() }));
}

/** Mount once (in App). Renders the dialog requested by confirmAction(). */
export function ConfirmHost() {
  const [pending, setPending] = useState<Pending | null>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // the red button only works after a moment (a second tap or click meant for what was there before)
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    show = setPending;
    return () => void (show = null);
  }, []);
  // Focus Cancel, not the red button: someone still typing (e.g. a comment) when this pops up mustn't
  // delete something with their next Enter or Space. A notice just has OK.
  useEffect(() => {
    (cancelRef.current ?? okRef.current)?.focus();
    setArmed(false);
    const t = setTimeout(() => setArmed(true), 500);
    return () => clearTimeout(t);
  }, [pending]);
  if (!pending) return null;
  const done = (ok: boolean) => {
    pending.resolve(ok);
    setPending(null);
  };
  return createPortal(
    <div className="modal-backdrop confirm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && done(false)}>
      <div className={'modal narrow confirm-dialog' + (pending.tone ? ` ${pending.tone}` : '')} role="alertdialog" aria-labelledby="confirm-title" onKeyDown={(e) => e.key === 'Escape' && done(false)}>
        <h2 id="confirm-title">{pending.title}</h2>
        {pending.message && <p className="confirm-message">{pending.message}</p>}
        <div className="modal-actions">
          <span className="spacer" />
          {pending.notice ? (
            <button ref={okRef} className="primary" onClick={() => done(true)}>
              OK
            </button>
          ) : (
            <>
              <button ref={cancelRef} onClick={() => done(false)}>
                {pending.cancelLabel ?? 'Cancel'}
              </button>
              <button
                ref={okRef}
                className={pending.tone ? 'primary' : 'danger-solid'}
                disabled={!armed}
                onClick={() => {
                  pending.onConfirm?.();
                  done(true);
                }}
              >
                {pending.confirmLabel ?? 'Remove'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
