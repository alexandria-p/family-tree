import type { Person } from './types';
import { hasDate } from './model';

/**
 * Someone counts as alive unless their card has a death date or "Has died (date unknown)" is ticked.
 * Files can't be uploaded to a living person's card (only a profile picture), so that if the files were ever
 * leaked, nothing about living people is among them.
 */
export const hasDied = (p: Pick<Person, 'death' | 'deceased'>): boolean => !!p.deceased || hasDate(p.death);
export const isLiving = (p: Pick<Person, 'death' | 'deceased'>): boolean => !hasDied(p);

export const LIVING_NO_FILES =
  "Files can't be added for people who are still alive, to keep their details safe. Add a death date (or tick \"Has died (date unknown)\") to add files.";
