/**
 * Tutorial wizard content.
 *
 * KEEP THIS CURRENT: whenever a user-facing feature is added or changed, update these
 * steps and regenerate the screenshots with `npm run tutorial:screenshots`
 * (see scripts/tutorial-screenshots.cjs, which captures each `image` below).
 */
export interface TutorialStep {
  id: string;
  title: string;
  body: string[];
  /** File in public/tutorial/ */
  image?: string;
  /** Extra tips shown only on touch screens */
  touch?: string;
  /** Extra tips shown only with a mouse (not on touch screens) */
  desktop?: string;
  /** Shown only if they choose to carry on to the advanced tutorial */
  advanced?: boolean;
}

export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to your family tree',
    image: 'board.jpg',
    body: ['Each person is an index card. Lines show how they\'re related.', 'Drag the background to move around; scroll to zoom.'],
    touch: 'Drag with one finger to move, pinch to zoom.',
  },
  {
    id: 'move',
    title: 'Arrange the tree',
    image: 'move.gif',
    body: ['Drag cards wherever you like; lines follow. Drag a line to tidy it, double-click to reset it.'],
    touch: 'Press and move your finger to drag a card. A quick tap opens it.',
    desktop: 'Hold Shift and drag across the board to select several cards, then drag them together.',
  },
  {
    id: 'connect',
    title: 'Connect people',
    image: 'connect.gif',
    body: [
      'Drag from a dot on one card to another card, then choose how they\'re related. Or open a card and use "+ Add relationship".',
      'Click a line once to edit the relationship; double-click it to put it back where it was.',
    ],
    touch: 'Tap a dot on one card, then a dot on the other.',
  },
  {
    id: 'new-card',
    title: 'Add a card',
    image: 'new-card.jpg',
    body: ['Click "+ New card" and fill in what you know. Everything saves by itself.', 'Made a mistake? Click the Undo arrow, or press Ctrl+Z.'],
  },
  {
    id: 'jobs',
    title: 'Jobs',
    image: 'jobs.jpg',
    body: ['Open "Jobs" on a card and click "+ Add job". Dates, notes and documents are optional.'],
  },
  {
    id: 'attachments',
    title: 'Documents and pictures',
    image: 'attachments.jpg',
    body: [
      'Add photos and files under "Documents". Click one to see it larger, or "Use as profile picture".',
      'Use "+ From another person" to share one document between cards.',
      'For someone still alive (no death date, and "Has died (date unknown)" not ticked), uploading asks you first to keep sensitive documents such as birth certificates and licences off the tree.',
    ],
  },
  {
    id: 'together',
    title: 'Work together',
    image: 'together.jpg',
    body: ['Everyone shares one tree and sees changes as they happen. Who\'s on shows at the top right, with their initials on the card they\'re editing.'],
  },
  {
    id: 'snap',
    advanced: true,
    title: 'Snap into line',
    image: 'snap.gif',
    body: ['Cards you drag line up with their partner or siblings when they come close, and lines to siblings line up with each other. Turn it off or on with the button under + and −.'],
  },
  {
    id: 'photo',
    advanced: true,
    title: 'Card from a photo',
    image: 'photo.jpg',
    body: [
      '"Advanced" → "Card from photo" reads a handwritten card. Check where each row goes, then click "Create card".',
      'Rows like "Wife: …" become connected cards of their own.',
    ],
  },
  {
    id: 'sections',
    advanced: true,
    title: 'Your own sections and fields',
    image: 'sections.jpg',
    body: ['On a card, click "+ Add section", then "+ Add field" for things like "Regiment" or a photo.'],
  },
  {
    id: 'templates',
    advanced: true,
    title: 'Section templates',
    image: 'templates.jpg',
    body: [
      'In a section\'s ⋯ menu, "Save as template" lets you add the same fields to any card.',
      '"Update template" changes it on every card, or only from now on.',
    ],
  },
  {
    id: 'chat',
    advanced: true,
    title: 'Chat and comments',
    image: 'chat.jpg',
    body: [
      'Click "Chat" to talk to the family. Comment on a person from "Comments" at the bottom of their card.',
      'Type @ to mention someone or a card. A red "new" shows what you haven\'t read.',
    ],
  },
  {
    id: 'bin',
    advanced: true,
    title: 'Recycle bin and history',
    image: 'bin.jpg',
    body: ['Anything removed stays in "Advanced" → "Recycle bin" for 30 days: click "Put back".', '"Advanced" → "Board history" shows everyone\'s changes, kept for good; "My recent changes" lets you undo yours. To see each card\'s own history, turn on "Index card history" in your Preferences.'],
  },
  {
    id: 'saving',
    advanced: true,
    title: 'Saving and backups',
    image: 'saving.jpg',
    body: ['Changes save automatically, and the whole tree is backed up every night.', '"Advanced" → "Export" downloads a copy.'],
  },
  {
    id: 'preferences',
    advanced: true,
    title: 'Your profile',
    image: 'preferences.jpg',
    body: ['Click "You" at the top right to change your name, initials and colour, and preferences such as light or dark colours.'],
  },
];

export const BASIC_STEPS = TUTORIAL_STEPS.filter((s) => !s.advanced);
export const ADVANCED_STEPS = TUTORIAL_STEPS.filter((s) => s.advanced);

/**
 * Browser note "seen the tutorial", one per person signed in on this browser: `ft-tutorial-seen:v<N>:<account id>`.
 * To show everyone the tutorial again, bump TUTORIAL_VERSION: older notes are ignored and removed on the next load.
 */
export const TUTORIAL_VERSION = 1;
const PREFIX = 'ft-tutorial-seen';
const CURRENT = `${PREFIX}:v${TUTORIAL_VERSION}`;
const seenKey = (userId?: string) => (userId ? `${CURRENT}:${userId}` : CURRENT);

/** Remove notes from older tutorial versions (incl. the old browser-wide `ft-tutorial-seen`). */
function dropOldNotes() {
  for (const k of Object.keys(localStorage)) {
    if ((k === PREFIX || k.startsWith(PREFIX + ':')) && k !== CURRENT && !k.startsWith(CURRENT + ':')) localStorage.removeItem(k);
  }
}

/** Has this person seen this version of the tutorial in this browser? */
export function tutorialSeen(userId?: string): boolean {
  dropOldNotes();
  return !!localStorage.getItem(seenKey(userId));
}

export function markTutorialSeen(userId?: string) {
  localStorage.setItem(seenKey(userId), '1');
}
