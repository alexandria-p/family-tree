import { createContext, useContext } from 'react';
import type { Me, Peer, PresenceState } from './collab';
import type { EdgeRoute, Person, Relationship, Tree } from './types';

export type RelDialogState = { mode: 'create'; aId: string; bId?: string } | { mode: 'edit'; relId: string };

export interface BoardCtx {
  tree: Tree;
  me: Me;
  peers: Peer[];
  openPersonId: string | null;
  /** A viewer: can look at the tree but not change it. */
  readOnly: boolean;
  /** "Snap into line" is on: dragged cards, and dragged lines, line up with their family's. */
  snapOn: boolean;
  updatePerson: (id: string, fn: (p: Person) => void) => void;
  addPerson: (p: Person) => void;
  deletePerson: (id: string, opts?: { quiet?: boolean }) => void;
  /** `place: false` keeps cards where they are (by default a card's first connection moves it next to the other person). */
  updateRelationships: (fn: (rels: Relationship[]) => Relationship[], opts?: { place?: boolean }) => void;
  updateBoard: (fn: (t: Tree) => void) => void;
  replaceTree: (t: Tree) => void;
  updateRoute: (relId: string, patch: Partial<EdgeRoute>) => void;
  /**
   * Open a card (or close with null); it replaces the chat, so only one side panel is ever open. Does nothing
   * (returns false) if the open card or the chat refuses to be left (an unfinished edit).
   */
  openPerson: (id: string | null) => boolean;
  /** The open card registers a check that runs before it is closed / switched away from. */
  setLeaveGuard: (guard: (() => boolean) | null) => void;
  focusPerson: (id: string) => void;
  openRelDialog: (s: RelDialogState) => void;
  updatePresence: (p: Partial<PresenceState>) => void;
}

export const BoardContext = createContext<BoardCtx | null>(null);

export function useBoard(): BoardCtx {
  const c = useContext(BoardContext);
  if (!c) throw new Error('useBoard outside provider');
  return c;
}
