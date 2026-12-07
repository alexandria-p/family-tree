/**
 * Small drawn icons, used where a text symbol (↶ ↷ 👁) would be swapped for a colour emoji by
 * some browsers (Safari in particular) and look out of place. They take the text colour.
 */
const base = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export function EyeIcon() {
  return (
    <svg className="icon-svg" {...base}>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function UndoIcon() {
  return (
    <svg className="icon-svg" {...base}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}

export function RedoIcon() {
  return (
    <svg className="icon-svg" {...base}>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
    </svg>
  );
}

export function GearIcon() {
  return (
    <svg className="icon-svg" {...base}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </svg>
  );
}

/** The tutorial button: an open book with a question mark above it. */
export function TutorialIcon() {
  return (
    <svg className="icon-svg tutorial-icon" {...base}>
      {/* question mark */}
      <path d="M8.8 5.2a3.2 3.2 0 1 1 4.8 2.8c-1 .6-1.6 1.2-1.6 2.3v.6" />
      <circle cx="12" cy="13.5" r="0.4" fill="currentColor" />
      {/* open book */}
      <path d="M12 17.2c-2.1-1.2-5-1.6-8.6-1.2l-1 4.4c3.8-.4 7.2.1 9.6 1.4 2.4-1.3 5.8-1.8 9.6-1.4l-1-4.4c-3.6-.4-6.5 0-8.6 1.2z" />
      <path d="M12 17.2v4.6" />
    </svg>
  );
}
