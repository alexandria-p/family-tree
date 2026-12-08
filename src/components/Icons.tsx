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

/** The tutorial button on phones: an open book with a question mark above it. */
export function TutorialIcon() {
  return (
    <svg className="icon-svg tutorial-icon" {...base} strokeWidth={1.8}>
      {/* question mark, well clear of the book */}
      <path d="M9.9 3.6a2.1 2.1 0 1 1 3.2 1.8c-.7.4-1.1.9-1.1 1.7v.5" />
      <circle cx="12" cy="9.9" r="0.35" fill="currentColor" />
      {/* open book */}
      <path d="M12 19.5c-1.8-1.3-4.6-1.8-8.5-1.5l1-3.8c3.3-.3 5.8.3 7.5 1.6 1.7-1.3 4.2-1.9 7.5-1.6l1 3.8c-3.9-.3-6.7.2-8.5 1.5z" />
      <path d="M12 15.8v3.7" />
      <path d="M2 21h20" />
    </svg>
  );
}

/** The tutorial button on a computer, next to "View tutorial": a plain question mark. */
export function QuestionIcon() {
  return (
    <svg className="icon-svg question-icon" {...base}>
      <path d="M8.5 8.5a3.5 3.5 0 1 1 5.3 3c-1.1.7-1.8 1.4-1.8 2.7v.6" />
      <circle cx="12" cy="19" r="0.5" fill="currentColor" />
    </svg>
  );
}

export function ChatIcon() {
  return (
    <svg className="icon-svg" {...base}>
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z" />
    </svg>
  );
}

/** Two cards sitting on one line: "snap cards into line". */
export function SnapIcon() {
  return (
    <svg className="icon-svg" {...base} style={{ fill: 'none' }}>
      <rect x="2.5" y="8" width="7" height="8" rx="1.5" />
      <rect x="14.5" y="8" width="7" height="8" rx="1.5" />
      <path d="M1 12h1.5M9.5 12h5M21.5 12H23" strokeDasharray="2 1.5" />
    </svg>
  );
}
