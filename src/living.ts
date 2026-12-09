import type { Person } from './types';
import { hasDate } from './model';
import { getPrefs } from './prefs';
import { confirmAction, tellUser } from './components/ConfirmDialog';

/**
 * Someone counts as alive unless their card has a death date or "Has died (date unknown)" is ticked.
 * Files can't be uploaded to a living person's card (a profile picture can), so that if the files were ever
 * leaked, nothing about living people is among them. Someone who turns on "Files for living people" in their
 * Preferences can, after a warning they must tick to accept, every time.
 */
export const hasDied = (p: Pick<Person, 'death' | 'deceased'>): boolean => !!p.deceased || hasDate(p.death);
export const isLiving = (p: Pick<Person, 'death' | 'deceased'>): boolean => !hasDied(p);

export const LIVING_NO_FILES =
  'Files can\'t be added for people who are still alive, to keep their details safe. Add a death date (or tick "Has died (date unknown)") to add files, or set "Files for living people" to "Ask each time" in your Preferences.';
export const LIVING_WARN = "This person counts as still alive. You'll be asked to confirm before each upload.";

/** May files be added to this card now? Asks (with an "I understand" tick) if they're alive and it's allowed. */
export async function mayAddFiles(p: Pick<Person, 'death' | 'deceased'>, name: string, count = 1): Promise<boolean> {
  if (!isLiving(p)) return true;
  if (!getPrefs().livingFiles) {
    void tellUser("Files can't be added for living people", LIVING_NO_FILES);
    return false;
  }
  return confirmAction({
    title: `${name || 'This person'} is still alive`,
    message:
      'There is no death date on this card, so they count as a living person. Files kept here could be seen by others if the site were ever broken into. Only add ' +
      (count > 1 ? 'these files' : 'this file') +
      ' if you have their permission and are comfortable with that.',
    acknowledge: 'I understand the risk of keeping files about a living person',
    confirmLabel: count > 1 ? `Upload ${count} files` : 'Upload anyway',
  });
}
