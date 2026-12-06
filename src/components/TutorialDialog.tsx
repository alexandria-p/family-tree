import { useEffect, useRef, useState } from 'react';
import { TUTORIAL_SEEN_KEY, TUTORIAL_STEPS } from '../tutorial';
import { useIsTouch } from '../useMedia';

/** Multi-page tutorial shown on top of the app. */
export function TutorialDialog({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const isTouch = useIsTouch();
  const step = TUTORIAL_STEPS[i];
  const last = i === TUTORIAL_STEPS.length - 1;
  const touchStart = useRef<number | null>(null);

  const close = () => {
    localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
    onClose();
  };
  const go = (n: number) => setI(Math.max(0, Math.min(TUTORIAL_STEPS.length - 1, n)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
      else if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="modal tutorial"
        role="dialog"
        aria-label="Tutorial"
        onTouchStart={(e) => (touchStart.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (touchStart.current == null) return;
          const dx = e.changedTouches[0].clientX - touchStart.current;
          if (Math.abs(dx) > 60) go(i + (dx < 0 ? 1 : -1)); // swipe between pages
          touchStart.current = null;
        }}
      >
        <div className="tutorial-head">
          <span className="muted small">
            Tutorial · {i + 1} of {TUTORIAL_STEPS.length}
          </span>
          <button className="icon" onClick={close} aria-label="Close tutorial">
            ✕
          </button>
        </div>
        {step.image && (
          <div className="tutorial-shot">
            <img src={`${import.meta.env.BASE_URL}tutorial/${step.image}`} alt={step.title} />
          </div>
        )}
        <h2>{step.title}</h2>
        {step.body.map((p) => (
          <p key={p}>{p}</p>
        ))}
        {isTouch && step.touch && <p className="tutorial-touch">👆 {step.touch}</p>}

        <div className="tutorial-dots">
          {TUTORIAL_STEPS.map((s, n) => (
            <button
              key={s.id}
              className={'dot' + (n === i ? ' on' : '')}
              onClick={() => go(n)}
              aria-label={`Go to page ${n + 1}: ${s.title}`}
            />
          ))}
        </div>
        <div className="modal-actions">
          <button onClick={close} className="link">
            Skip
          </button>
          <span className="spacer" />
          {i > 0 && <button onClick={() => go(i - 1)}>← Back</button>}
          <button className="primary" onClick={() => (last ? close() : go(i + 1))}>
            {last ? 'Done' : 'Next →'}
          </button>
        </div>
      </div>
    </div>
  );
}
