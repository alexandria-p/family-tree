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
  /** Shown only if they choose to carry on to the advanced tutorial */
  advanced?: boolean;
}

export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to your family tree',
    image: 'board.jpg',
    body: [
      'Each person is an index card on an endless board. Lines show how people are related.',
      'Drag the background to move around. Scroll or pinch to zoom. The buttons at the bottom left zoom in, zoom out and fit the whole tree on screen.',
    ],
    touch: 'Drag with one finger to move around, and pinch to zoom.',
  },
  {
    id: 'new-card',
    title: 'Add a new index card',
    image: 'new-card.jpg',
    body: [
      'Click "+ New card" in the toolbar. A blank card appears in the middle of the screen and opens so you can fill it in.',
      'Every field is optional except gender (choose "Unknown" if you\'re not sure). Changes save automatically.',
      'To open a card later, click it. Close it with ✕, or just click anywhere on the board.',
      'Made a mistake? Click the Undo arrow in the toolbar, or press Ctrl+Z (⌘Z on a Mac), to undo your last change: an edit, a move, a new or removed card, line or document. The Redo arrow or Ctrl+Shift+Z redoes it. Undo only ever undoes your own changes, from the last hour; if someone else has changed the same card since, it says so and leaves their change alone. While typing in a box, Ctrl+Z undoes the typing in that box.',
    ],
    touch: 'On a phone the toolbar shows just the icons: tap "+" to add a card.',
  },
  {
    id: 'connect',
    title: 'Connect people',
    image: 'connect.jpg',
    body: [
      'Hover over a card to see its dots, then drag from a dot to another card. Choose the relationship: parent, married, unmarried couple, or partner.',
      'Or open a card, go to "Immediate family" and click "+ Add relationship".',
      'For marriages you can add the marriage date and how it ended (divorced, separated, widowed) with a date. Click a line to edit it.',
    ],
    touch: 'Tap a card, go back to the tree, then tap one of its dots followed by a dot on the other card.',
  },
  {
    id: 'move',
    title: 'Arrange cards and lines',
    image: 'move.jpg',
    body: [
      'Drag cards wherever you like. Their positions are saved, and the lines follow them.',
      'To tidy a line, drag a horizontal part of it up or down, or a vertical part left or right. Double-click a part of a line to reset it.',
    ],
    touch: 'A quick tap opens a card. Press and move your finger to drag it.',
  },
  {
    id: 'sections',
    title: 'Add your own sections and fields',
    image: 'sections.jpg',
    body: [
      'Near the bottom of an open card, click "+ Add section". Choose "Blank section" or one of the board\'s templates (the advanced tutorial explains templates). Pick a title already used on the board, or type a new one. A new section is only kept once it has a title or a field. To remove a section, click ⋯ at its top right.',
      'Click "+ Add field" in a section to add a field: give it a label (for example "Regiment") and choose a type: short text, paragraph, date, photo, or attachment (a file).',
      'For photo and attachment fields, choose a photo or document already on the card, or upload a new one. Click "✎ Edit" next to a field to rename it, change its type, move it up or down, or remove it. Nothing changes until you click Done; Cancel puts it back as it was. Changing the type keeps what\'s entered where it can (text with a date in it becomes a date); if something would be removed, it tells you and asks first. Finish (Done or Cancel) before closing the card.',
    ],
  },
  {
    id: 'preferences',
    title: 'Your profile and preferences',
    image: 'preferences.jpg',
    body: [
      'Click "You" at the top right to open your profile.',
      'Change the name others see, set your own initials (up to 3 letters), and pick a colour or a custom one with "+". Click Save.',
      'Under Preferences, choose whether the Documents section is open when you open a card (it is, to begin with), and whether cards open in Edit view (the default) or Read view.',
      'Your preferences are saved to your account (so they follow you to other devices) and shown to everyone straight away.',
    ],
  },
  {
    id: 'details',
    title: 'Fill in someone\'s details',
    image: 'details.jpg',
    body: [
      'Click a card to open it. Edit first, middle and last names, maiden name, the name they were known as (a nickname, shown in quotes on the card), gender, and birth and death dates.',
      'Dates can be partial (just a year, or a month and year). Tick "est." if a date is estimated: it shows as "c. 1890".',
      'Use the "Edit / Read" tabs just below the card\'s name and picture to change how the card looks. Read shows everything filled in as plain text, with nothing to type into by mistake; click a relative\'s name to open their card, or a picture to see it larger. Cards you open next keep the view you chose.',
      'Close the card with ✕, or just click anywhere on the board. Removing anything (a field, a section, a document or a person) always asks "Are you sure?" first.',
    ],
    touch: 'On a tablet or phone, tapping a card opens it as a full page. Tap "← Back to tree" when you\'re done.',
  },
  {
    id: 'photo',
    advanced: true,
    title: 'Create a card from a photo',
    image: 'photo.jpg',
    body: [
      'Click "Advanced" at the top, then "📷 Card from photo", and choose a picture of a handwritten card or a record. The text is read on your device, and the photo is not saved. A handwriting reader reads each row; the first time, it downloads (about 90 MB), so use Wi-Fi if you can.',
      'Write your card one of two ways: (A) with labels such as "Born: 12 March 1891", which are matched automatically, or (B) one item per row. Any other label, such as "Place of birth:", becomes a section. "Print blank cards" gives you a template.',
      'Next, check where each row goes. Rows are outlined on the photo in the colour of their field. Tap a row, or use its dropdown, to move it to another field, a section, or "Don\'t use". Rows that start with a relationship word ("Wife:", "Son -", "Daughter of…") are matched to that relative automatically, even if a letter was misread. You can also choose a relative, such as "Wife" or "Son", from the dropdown: that row becomes a person of their own, with their own card connected to this one. Fix any misread text there too. If a row also shows "Other reading", that\'s how the second reader saw it: click "Use this instead" if it\'s closer.',
      'Rows like "Wife: Edith Whitmore (née Hale)", "Father: …" or "Children: Tom and Ann" become cards of their own, connected to this person, with their gender worked out from the word used. If someone with that name is already on the board, it connects to that card instead. You can change this, or keep them as a note, when you check the details.',
      'Finally, check the details and click "Create card". The photo itself is kept on the new card, under Documents, as "Original index card (photo)".',
    ],
  },
  {
    id: 'family',
    advanced: true,
    title: 'See someone\'s immediate family',
    image: 'family.jpg',
    body: [
      'Open a card to see "Immediate family": parents, partners, siblings and half-siblings, children, grandparents, aunts and uncles, nieces and nephews. These are worked out automatically from the connections.',
      'Click a name to jump to that person.',
      'Parents, partners and children are direct connections: click ✎ next to one to change it (e.g. add a marriage date), or ✕ to remove the connection. You\'re asked "Are you sure?" first, and both cards stay on the board. Siblings, grandparents and the rest change when you change those connections.',
    ],
  },
  {
    id: 'jobs',
    advanced: true,
    title: 'Add jobs',
    image: 'jobs.jpg',
    body: [
      'Open a card, expand "Jobs" and click "+ Add job". Start and end dates are optional and can be estimated.',
      'Job titles already used on the board (such as Seamstress or Coal miner) appear in a list to keep things consistent. If it isn\'t there, just type a new one.',
      '"+ Add notes" gives a job a box for anything else worth keeping, such as where they worked. "+ Add document" attaches a photo or file to the job (a payslip, a staff photo): upload one, or choose one already on the card or on someone else\'s. Files added here also appear under Documents.',
    ],
  },
  {
    id: 'templates',
    advanced: true,
    title: 'Section templates',
    image: 'templates.jpg',
    body: [
      'Click ⋯ at the top right of a section, then "Save as template", to save its title and fields (not what\'s typed in them) as a template. Next time you click "+ Add section" on any card, choose the template to get the same fields. Sections from a template show a 📋 template tag.',
      'Changing a section afterwards doesn\'t change its template. To change the template too, choose ⋯ then "Update template". You\'ll see what changes, then choose: update every card that uses it, or only sections added from now on.',
      'When every card is updated, renamed titles and labels are renamed everywhere and new fields are added. A removed field is only removed where it\'s empty; cards that have something filled in keep it.',
      'To edit, create or delete templates, click "Advanced" at the top, then "Templates & backups". A full backup is saved automatically before every template update. Restore one from the Backups tab there.',
    ],
  },
  {
    id: 'attachments',
    advanced: true,
    title: 'Documents and profile pictures',
    image: 'attachments.jpg',
    body: [
      '"Documents" is always the last section on a card. It gathers every photo and file on the card, including ones added through a section\'s fields, and lists every place each one is used (one file can be used in several sections): click a place to jump to it. Use the All / Images / Files buttons to show just photos or just other files.',
      'Upload photos, certificates, newspaper clippings, PDFs or Word documents straight into it too (up to 50 MB each). Photos are kept at full size; a smaller copy is shown on the card so the board stays quick, and Preview and Download give you the full-size original. An attachment field in a section can hold a photo or a file: pick one already on the card or upload a new one. Give each one a name, an optional date (can be estimated) and an optional description. To list it under this card\'s own sections, click "+ Section" and pick one, or "New section…" to add a section to the card. A document can be in several sections, and ✕ on a section takes it out again. Then click Done. Cards with documents show a 📎. Don\'t have a copy yet? Click "Record without file" to note it: it shows an orange ! until you click "📎 Add file" on it and upload the scan or photo.',
      'Click a picture (or "Preview") to see the file larger, without leaving the card: photos, PDFs, text, audio and video show there, and anything else can be downloaded.',
      'To change a document\'s name, date, sections, description or icon (shown when there\'s no picture, e.g. 📜 for a certificate), click "✎ Edit". To swap the file for a better scan, click "⇄ Replace file…" there: the name, date, sections and description stay, and every card using it gets the new file. Nothing is saved until you click Done; Cancel undoes your changes. If you try to close the card before finishing, it scrolls to the document and outlines it in red.',
      'A document can be shared between cards, e.g. a marriage certificate kept on the husband\'s card and used on the wife\'s. On the wife\'s card, click "+ From another person" in Documents, or choose "Document from another person…" in an attachment or photo field, then pick the person and the document. It isn\'t uploaded again: it shows "🔗 From …" on her card and "🔗 Also on …" on his, and a change to its name, date, description or file shows on both. Removing it from her card leaves his untouched.',
      'Click "Use as profile picture" on an image, or click the round photo at the top to upload a new one.',
    ],
  },
  {
    id: 'together',
    advanced: true,
    title: 'Work together',
    image: 'together.jpg',
    body: [
      'Everyone in the family shares one tree. Whoever is working on it right now appears at the top right. You\'ll see their cursor as they move around the board. When they open a card, their cursor is replaced by a coloured outline with their initials on that card, and the field they\'re typing in is highlighted.',
      'Changes appear for everyone as they\'re made. If your internet connection drops, the screen is paused behind a "Waiting to reconnect…" notice until you\'re back online, so no change gets lost. Keep the page open; anything you\'d already changed is saved once you reconnect.',
      'Two people can work on the same card at once. If you\'re in different boxes, both changes are kept. If you both type in the same box at the same moment, the last one saved wins, so the highlighted field shows you when someone else is already in there.',
    ],
  },
  {
    id: 'chat',
    advanced: true,
    title: 'Chat and comments',
    image: 'chat.jpg',
    body: [
      'Click "Chat" at the top right to talk to the family. Messages stay there, so you can see what people said while you were away, or leave a message for someone who isn\'t on yet. It opens at the latest message, with a red "New" line where the new ones start ("Jump to new messages" takes you there). Scroll up for older messages. The buttons under the title show All, only Chat messages, or only Comments on cards (every one, newest at the bottom). A red number on the button shows how many new messages and comments you haven\'t read yet. Opening the chat reads its messages; a comment on a card counts as read once it has been on your screen. "Mark all as read" at the top of the chat clears everything.',
      'To comment on one person, open their card and click "Comments" near the bottom (it opens by itself when there are new comments), for example a question or something to check. Comments also show in the chat, marked "Comment on" and the person\'s name (tap the name to open the card at its comments), and cards with comments show a small speech bubble and the number of comments. A card with comments new to you also shows a red "1 new" (or more) on its corner.',
      'Type @ to mention someone who uses the app, or a card: a list comes up and narrows as you type. Press Tab (or tap a name) to add the highlighted one. People are listed before cards. Someone you mention sees "@" on their chat button and the message highlighted; tapping a mentioned card opens it at its comments.',
      'You can change or delete your own messages and comments: click "Edit" or "Delete" under them. Deleting asks first. The chat and an open card share the right of the screen: opening one closes the other.',
    ],
  },
  {
    id: 'signin',
    advanced: true,
    title: 'Signing in',
    image: 'signin.jpg',
    body: [
      'Sign in with your name (for example "Sam Taylor") or username ("sam.taylor") and your password.',
      'Leave "Remember me on this device" ticked on your own computer or tablet to stay signed in. Untick it on a shared computer: you\'ll be signed out when the browser closes.',
      'Forgot your password? Contact your system administrator to reset it. To sign out, click "You" at the top right, then "Sign out".',
    ],
  },
  {
    id: 'bin',
    advanced: true,
    title: 'Recycle bin and history',
    image: 'bin.jpg',
    body: [
      'Anything removed (a card, a section, a field, a file or document, a job, a connection or a section template) goes to the recycle bin for 30 days. Open it from "Advanced" → "Recycle bin" and click "Put back": it returns to where it was, for everyone. Filter by cards, sections & fields, or files. Something removed from a card that has since been deleted can only go back once the card is back. A template put back is linked to its sections on cards again.',
      'Click 🗑 to delete one thing for good, or "Empty the bin" for everything. After 30 days things are deleted automatically (they\'re still in the nightly backups).',
      '"Advanced" → "History" lists your own changes from the last hour with the time of each, most recent at the top. Click "Details" on one to see which fields it changed, with the old value crossed out and the new one beside it.',
      '"Undo only this" takes back just that change and keeps everything you did after it (if something it changed has been changed again since, it says so and changes nothing). "Undo back to here" takes back that change and everything after it, like pressing Ctrl+Z (⌘Z on a Mac) several times. "Redo" puts undone changes back.',
    ],
  },
  {
    id: 'saving',
    advanced: true,
    title: 'Saving and backups',
    image: 'saving.jpg',
    body: [
      'Your changes are saved to the shared family tree automatically every 15 seconds (and when you close the tab), and the toolbar shows when it last saved. Click the status to save now. If saving fails it says "Save failed — retrying" and keeps trying.',
      'Under "Advanced" at the top: "Export" downloads the whole tree, including files, as one file. "Import" replaces the shared tree for everyone with an exported file (it asks first). "Templates & backups" lists the backups saved in your browser before template changes, imports and restores.',
      'The whole tree, with every photo and document and the chat, is also backed up every night, and before every update of the site. If something goes badly wrong, whoever looks after the site can put everything back to how it was on an earlier night; if you have the tree open then, it tells you and reloads.',
      'Photos and documents share 1 GB of storage. When it\'s 80% full, "⚠ File storage …% full" appears in the toolbar (click it for what to do); when it\'s full, uploads are refused with a message until space is freed.',
    ],
  },
];

export const BASIC_STEPS = TUTORIAL_STEPS.filter((s) => !s.advanced);
export const ADVANCED_STEPS = TUTORIAL_STEPS.filter((s) => s.advanced);

export const TUTORIAL_SEEN_KEY = 'ft-tutorial-seen';
