import type { Person } from './types';
import { hasDate } from './model';
import { confirmAction } from './components/ConfirmDialog';

/**
 * Someone counts as alive unless their card has a death date or "Has died (date unknown)" is ticked.
 * Before a photo or file is chosen for a living person's card, a warning asks people not to upload sensitive
 * documents (birth certificates, licences…), so that if the files were ever leaked, nothing like that about
 * living people is among them. Profile pictures don't ask.
 */
export const hasDied = (p: Pick<Person, 'death' | 'deceased'>): boolean => !!p.deceased || hasDate(p.death);
export const isLiving = (p: Pick<Person, 'death' | 'deceased'>): boolean => !hasDied(p);

const warning = (name: string, onConfirm?: () => void) =>
  confirmAction({
    title: `${name || 'This person'} is still alive`,
    message:
      "There's no death date on this card, so they count as a living person. Please don't upload sensitive documents for anyone still alive, such as birth certificates, driver's licences, passports, or bank or medical records: if the site were ever broken into, they could be used to steal their identity. Photos and everyday documents are fine.",
    tone: 'warn',
    cancelLabel: "Okay, I won't attach anything right now",
    confirmLabel: 'Yes, I understand, continue',
    onConfirm,
  });

/**
 * Open the file chooser (`open`, e.g. an input's click) for a card: straight away for someone who has died,
 * after the warning for someone still alive. The chooser opens from the warning's own button click, as
 * browsers only open it during a click.
 */
export function chooseFiles(p: Pick<Person, 'death' | 'deceased'>, name: string, open: () => void): void {
  if (isLiving(p)) void warning(name, open);
  else open();
}

/** For a file already chosen (e.g. the photo a new card is read from): the same warning, if they're alive. */
export async function mayAddFiles(p: Pick<Person, 'death' | 'deceased'>, name: string): Promise<boolean> {
  return !isLiving(p) || warning(name);
}
