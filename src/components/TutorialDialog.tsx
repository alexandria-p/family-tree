import { useEffect, useRef, useState } from 'react';
import { ADVANCED_STEPS, BASIC_STEPS, TUTORIAL_STEPS, markTutorialSeen, type TutorialStep } from '../tutorial';
import { useIsTouch } from '../useMedia';

type Part = 'basic' | 'checkpoint' | 'advanced';

/**
 * Multi-page tutorial shown on top of the app. The basics come first; after them a page asks whether
 * to carry on to the advanced tutorial or stop there. The tabs at the top jump between the two.
 */
export function TutorialDialog({ userId, onClose }: { userId?: string; onClose: () => void }) {
  const [part, setPart] = useState<Part>('basic');
  const [i, setI] = useState(0);
  const isTouch = useIsTouch();
  const touchStart = useRef<number | null>(null);
  const steps = part === 'advanced' ? ADVANCED_STEPS : BASIC_STEPS;
  const step: TutorialStep | undefined = part === 'checkpoint' ? undefined : steps[i];

  const close = () => {
    markTutorialSeen(userId);
    onClose();
  };
  const open = (p: Part, n = 0) => {
    setPart(p);
    setI(n);
  };
  const next = () => {
    if (part === 'checkpoint') open('advanced');
    else if (i < steps.length - 1) setI(i + 1);
    else if (part === 'basic') open('checkpoint');
    else close();
  };
  const back = () => {
    if (part === 'checkpoint') open('basic', BASIC_STEPS.length - 1);
    else if (i > 0) setI(i - 1);
    else if (part === 'advanced') open('checkpoint');
  };
  const atStart = part === 'basic' && i === 0;

  // load every picture up front, so flicking through the pages shows each one at once
  useEffect(() => {
    const dir = `${import.meta.env.BASE_URL}tutorial/${window.matchMedia('(max-width: 640px)').matches ? 'phone/' : ''}`;
    for (const s of TUTORIAL_STEPS) if (s.image) new Image().src = dir + s.image;
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' && part !== 'checkpoint' && !(part === 'advanced' && i === steps.length - 1)) next();
      else if (e.key === 'ArrowLeft' && !atStart) back();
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
          if (Math.abs(dx) > 60 && part !== 'checkpoint') {
            if (dx < 0 && !(part === 'advanced' && i === steps.length - 1)) next();
            else if (dx > 0 && !atStart) back();
          }
          touchStart.current = null;
        }}
      >
        <div className="tutorial-head">
          {step && (
            <span className="muted small">
              {part === 'advanced' ? 'Advanced · ' : ''}
              {i + 1} of {steps.length}
            </span>
          )}
          <span className="spacer" />
          <button className="icon" onClick={close} aria-label="Close tutorial">
            ✕
          </button>
        </div>

        {step ? (
          <>
            {step.image && (
              // keyed by page: a new <img>, never the last page's picture while the next one loads
              <picture className="tutorial-shot" key={step.id}>
                <source media="(max-width: 640px)" srcSet={`${import.meta.env.BASE_URL}tutorial/phone/${step.image}`} />
                <img src={`${import.meta.env.BASE_URL}tutorial/${step.image}`} alt={step.title} />
              </picture>
            )}
            <h2>{step.title}</h2>
            {step.body.map((p) => (
              <p key={p}>{p}</p>
            ))}
            {isTouch && step.touch && (
              <p className="tutorial-touch">
                <span aria-hidden="true">👆📱</span> <strong>Touch controls –</strong> {step.touch}
              </p>
            )}
            {!isTouch && step.desktop && (
              <p className="tutorial-touch">
                <span aria-hidden="true">🖱️</span> <strong>Tip –</strong> {step.desktop}
              </p>
            )}

            <div className="tutorial-dots">
              {steps.map((s, n) => (
                <button key={s.id} className={'dot' + (n === i ? ' on' : '')} onClick={() => setI(n)} aria-label={`Go to page ${n + 1}: ${s.title}`} />
              ))}
            </div>
          </>
        ) : (
          <div className="tutorial-checkpoint">
            <div className="tutorial-checkpoint-icon" aria-hidden="true">
              🎉
            </div>
            <h2>That's the basics</h2>
            <p>
              <strong>View the advanced tutorial?</strong> It covers snapping cards into line, cards from photos, your own sections and fields, section
              templates, chat and comments, the recycle bin, saving and backups, and your profile.
            </p>
            <p className="muted small">You can open the tutorial again at any time with "View tutorial" at the top (the book button on a phone).</p>
          </div>
        )}

        <div className="modal-actions">
          {part === 'checkpoint' ? (
            <>
              <button onClick={back}>← Back</button>
              <span className="spacer" />
              <button onClick={close}>No thanks, finish</button>
              <button className="primary" onClick={next}>
                View advanced tutorial →
              </button>
            </>
          ) : (
            <>
              <button onClick={close} className="link">
                {part === 'advanced' ? 'Exit tutorial' : 'Skip'}
              </button>
              <span className="spacer" />
              {!atStart && <button onClick={back}>← Back</button>}
              <button className="primary" onClick={next}>
                {part === 'advanced' && i === steps.length - 1 ? 'Done' : 'Next →'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
