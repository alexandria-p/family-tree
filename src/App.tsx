import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Background,
  ConnectionMode,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  ControlButton,
  ViewportPortal,
  type Connection,
  type Edge,
  type NodeChangeset,
  type OnNodeDrag,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './styles.css';

import { loadMe, useCollab, type LinkStatus, type Me, type Op, type Peer } from './collab';
import { BoardContext, type BoardCtx, type RelDialogState } from './context';
import {
  CARD_H,
  CARD_W,
  adoptLinkedDocs,
  allFieldLabels,
  allJobTitles,
  allSectionTitles,
  displayName,
  docFileIds,
  freeArea,
  newPerson,
  placeRelative,
  placementFor,
  uid,
  unionEdgeLabel,
} from './model';
import { backupNow, exportTree, flushRetiredFiles, importTree, retireFileIds, storage } from './storage';
import { applyDiff, applyList, diffList, diffTrees, isEmptyDiff, loadTree, saveDiff, type CloudTree } from './cloud';
import { confirmAction, tellUser } from './components/ConfirmDialog';
import { isLiving } from './living';
import { LocalCardsOffer } from './components/LocalCardsOffer';
import type { EdgeRoute, ParentLink, Person, Relationship, SectionTemplate, Tree, Union } from './types';
import { mergeCardIn } from './merge';
import { ChatContext, useChatState } from './chat';
import { ChatButton, ChatPanel, chatCanClose } from './components/ChatPanel';
import type { ParsedRecord } from './ocr';
import { useIsTouch, useMediaQuery } from './useMedia';
import { rowMates, snapDragged, SNAP_KEY } from './snap';
import { logStep, startChangeLog, unlogStep } from './changeLog';
import { resolvedTheme, usePrefs } from './prefs';
import { PersonCard, type PersonNode } from './components/PersonCard';
import { DetailPanel, hasUnfinishedEdit, uploadFiles } from './components/DetailPanel';
import { RelationshipDialog } from './components/RelationshipDialog';
import { PhotoImportDialog } from './components/PhotoImportDialog';
import { ProfileDialog } from './components/ProfileDialog';
import { TutorialDialog } from './components/TutorialDialog';
import { StorageWarning } from './components/StorageWarning';
import { DatabaseWarning } from './components/DatabaseWarning';
import { cardsOf, changeDetails, describe, entryFor, undoOnly, mergeEntries, pushEntry, restore, stillAsLeft, typingIn, UNDO_MAX_AGE_MS, type UndoEntry } from './undo';
import { binFileIds, binItemsFor, restoreFromBin } from './bin';
import { RecycleBinDialog } from './components/RecycleBinDialog';
import { HistoryDialog } from './components/HistoryDialog';
import { TemplatesDialog } from './components/TemplatesDialog';
import { ConfirmHost } from './components/ConfirmDialog';
import { QuestionIcon, RedoIcon, SnapIcon, TutorialIcon, UndoIcon } from './components/Icons';
import { AdvancedMenu } from './components/AdvancedMenu';
import { tutorialSeen } from './tutorial';
import { Avatar, PeerCursors } from './components/Presence';
import { CoupleEdge, FamilyEdge } from './components/FamilyEdge';

const AUTOSAVE_MS = 15_000;
const nodeTypes = { person: PersonCard };
const edgeTypes = { family: FamilyEdge, couple: CoupleEdge };

type SaveState = { status: 'saved' | 'dirty' | 'saving' | 'error'; at?: Date };

export interface AppProps {
  /** The tree as loaded (live site: from the database; local demo: from this browser or the example tree). */
  initial: Tree;
  /** The shared tree in Supabase. null only in the local demo (development / tutorial screenshots). */
  cloud: CloudTree | null;
  /** Local demo: the initial tree hasn't been saved yet (the example tree). */
  initialUnsaved?: boolean;
}

export default function App(props: AppProps) {
  return (
    <ReactFlowProvider>
      <Board {...props} />
    </ReactFlowProvider>
  );
}

/** Which entities changed while we were offline, so they can be sent once the connection is back. */
interface Unsent {
  people: Set<string>;
  rels: Set<string>;
  templates: boolean;
  bin: Set<string>;
}

function Board({ initial, cloud, initialUnsaved }: AppProps) {
  const rf = useReactFlow();
  const isTouch = useIsTouch();
  const dark = resolvedTheme(usePrefs().theme) === 'dark';
  const isPhone = useMediaQuery('(max-width: 640px)');
  const [me, setMe] = useState<Me | null>(() => loadMe());
  const [editingProfile, setEditingProfile] = useState(false);
  const [tree, setTreeState] = useState<Tree | null>(initial);
  const treeRef = useRef<Tree | null>(initial);
  /** Live site: the tree as it is in the database (as last saved by us, or received from a collaborator). */
  const baseRef = useRef<Tree>(initial);
  const dirty = useRef(!!initialUnsaved);
  const [save, setSave] = useState<SaveState>({ status: initialUnsaved ? 'dirty' : 'saved' });
  const readOnly = cloud?.role === 'viewer';
  const unsent = useRef<Unsent>({ people: new Set(), rels: new Set(), templates: false, bin: new Set() });
  const reloadPending = useRef(false);
  const [openPersonId, setOpenPersonId] = useState<string | null>(null);
  const [relDialog, setRelDialog] = useState<RelDialogState | null>(null);
  const [photoOpen, setPhotoOpen] = useState(false);
  // shown automatically the first time someone uses the app in this browser
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const edgeClickTimer = useRef<number | undefined>(undefined);
  const [tutorialOpen, setTutorialOpen] = useState(() => !!me && !tutorialSeen(me.userId));
  // Shown once per person in each browser: check again when someone else signs in here.
  const signedIn = !!me;
  const tutorialUser = me?.userId;
  useEffect(() => {
    if (signedIn) setTutorialOpen(!tutorialSeen(tutorialUser));
  }, [signedIn, tutorialUser]);
  const [chatOpen, setChatOpen] = useState(false);
  const chatOpenRef = useRef(false);
  chatOpenRef.current = chatOpen;
  const sendOpRef = useRef<(op: Op) => boolean>(() => false);
  // the chat: messages are saved the moment they're sent, then sent live (see chat.ts)
  const chatSend = useCallback((op: Op) => void sendOpRef.current(op), []);
  // who's online (set below, once the live connection exists): in the local demo, they can be @mentioned
  const [chatPeers, setChatPeers] = useState<Peer[]>([]);
  const chat = useChatState({ cloud, me, peers: chatPeers, send: chatSend });
  const chatRemote = useRef(chat.applyRemote);
  chatRemote.current = chat.applyRemote;
  const chatReload = useRef(chat.reload);
  chatReload.current = chat.reload;
  const [nodes, setNodes] = useState<PersonNode[]>([]);

  /** Our own change: shown at once, saved by the next autosave. */
  const commit = useCallback((next: Tree) => {
    treeRef.current = next;
    setTreeState(next);
    dirty.current = true;
    setSave((s) => (s.status === 'saving' ? s : { ...s, status: 'dirty' }));
  }, []);

  // ---------- undo / redo (own changes only) ----------
  const history = useRef<UndoEntry[]>([]);
  const future = useRef<UndoEntry[]>([]);
  /** undefined: not grouping; null: grouping, nothing yet; entry: grouping */
  const grouping = useRef<UndoEntry | null | undefined>(undefined);
  const dragging = useRef(false);
  const [undoable, setUndoable] = useState({ undo: false, redo: false, past: [] as UndoEntry[], future: [] as UndoEntry[] });
  const syncUndo = useCallback(
    () => setUndoable({ undo: history.current.length > 0, redo: future.current.length > 0, past: history.current, future: future.current }),
    [],
  );
  const nameOf = useCallback((id: string) => displayName(treeRef.current?.people[id]), []);
  const meRef = useRef(me);
  meRef.current = me;
  // ---------- change history (kept for good, everyone's): each undo step is a row; undoing takes it out ----------
  useEffect(() => startChangeLog(cloud?.id ?? null, me?.userId), [cloud?.id, me?.userId]);
  const logEntry = useCallback(
    (e: UndoEntry) => {
      if (e.noLog) return;
      logStep({ id: e.id, authorName: meRef.current?.name ?? '', at: e.at, label: e.label ?? describe(e, nameOf), cardIds: cardsOf(e), details: changeDetails(e, nameOf) });
    },
    [nameOf],
  );
  const remember = useCallback(
    (e: UndoEntry) => {
      e.label ??= describe(e, nameOf);
      history.current = pushEntry(history.current, e);
      future.current = [];
      logEntry(history.current[history.current.length - 1]); // (grown into the last step, if it continues it)
      syncUndo();
    },
    [syncUndo, nameOf, logEntry],
  );
  /** Set once `share` exists (it needs the live connection, which is set up further down). */
  const shareRef = useRef<(op: Op) => void>(() => {});
  /** Our own change, remembered so it can be undone. Anything it removed goes to the recycle bin. */
  const commitMine = useCallback(
    (prev: Tree, given: Tree, opts?: { noBin?: boolean }) => {
      let next = given;
      const binned = opts?.noBin ? [] : binItemsFor(prev, next, meRef.current?.name);
      if (binned.length) {
        next = { ...next, bin: [...(next.bin ?? []), ...binned] };
        shareRef.current({ type: 'bin', upsert: binned, remove: [] });
      }
      const e = entryFor(prev, next);
      if (e) {
        e.merge = dragging.current ? 'drag' : typingIn();
        if (grouping.current !== undefined) grouping.current = grouping.current ? mergeEntries(grouping.current, e) : e;
        else remember(e);
      }
      commit(next);
    },
    [commit, remember],
  );
  /** Several changes made as one undo step. */
  const asOneStep = useCallback(
    (fn: () => void) => {
      const outer = grouping.current !== undefined;
      if (!outer) grouping.current = null;
      try {
        fn();
      } finally {
        if (!outer) {
          const g = grouping.current;
          grouping.current = undefined;
          if (g) remember(g);
        }
      }
    },
    [remember],
  );

  /** A collaborator's change: shown at once; they save it, so it also moves our saved baseline. */
  const applyBoth = useCallback(
    (fn: (t: Tree) => Tree) => {
      const next = fn(treeRef.current!);
      treeRef.current = next;
      setTreeState(next);
      if (cloud) baseRef.current = fn(baseRef.current);
      else commit(next); // local demo: every tab saves the whole tree to the same browser storage
    },
    [cloud, commit],
  );

  /**
   * Cards changed by a collaborator. Live site: if we have unsaved changes to the same card, both sides'
   * changes are merged part by part (see merge.ts), so different fields edited at the same time both stay.
   * Their copy is what they save, so it becomes our saved baseline. `templates`: a template save/update,
   * which only touches cards already on the board.
   */
  const applyPeople = useCallback(
    (incoming: Person[], templates?: SectionTemplate[]) => {
      const t = treeRef.current!;
      const base = baseRef.current;
      const only = templates ? incoming.filter((p) => t.people[p.id]) : incoming;
      const people = { ...t.people };
      for (const p of only) people[p.id] = cloud ? mergeCardIn(base.people[p.id], t.people[p.id], p) : p;
      const next = { ...t, people, ...(templates ? { templates } : {}) };
      treeRef.current = next;
      setTreeState(next);
      if (!cloud) return commit(next); // local demo: every tab saves the whole tree to the same browser storage
      const bp = { ...base.people };
      for (const p of only) bp[p.id] = p;
      baseRef.current = { ...base, people: bp, ...(templates ? { templates } : {}) };
    },
    [cloud, commit],
  );

  // ---------- remote changes from collaborators ----------
  const applyRemote = useCallback(
    (op: Op) => {
      if (!treeRef.current) return;
      if (op.type === 'tree') return void (cloud ? undefined : commit(op.tree));
      if (op.type === 'reload') {
        if (!cloud) return;
        loadTree(cloud.id).then(
          (t) => {
            baseRef.current = t;
            treeRef.current = t;
            setTreeState(t);
            dirty.current = false;
            setSave({ status: 'saved', at: new Date() });
            setOpenPersonId((o) => (o && t.people[o] ? o : null));
          },
          (e) => console.error(e),
        );
        return;
      }
      if (op.type === 'person') return applyPeople([op.person]);
      if (op.type === 'person-delete') {
        setOpenPersonId((o) => (o === op.id ? null : o));
        return applyBoth((t) => {
          const { [op.id]: _gone, ...people } = t.people;
          return { ...t, people };
        });
      }
      if (op.type === 'rels')
        return applyBoth((t) => ({ ...t, relationships: applyList(t.relationships, { upsert: op.upsert, remove: op.remove }) }));
      if (op.type === 'chat') return chatRemote.current(op);
      if (op.type === 'bin') return applyBoth((t) => ({ ...t, bin: applyList(t.bin ?? [], { upsert: op.upsert, remove: op.remove }) }));
      if (op.type === 'bulk') return applyPeople(op.people, op.templates);
    },
    [cloud, commit, applyBoth, applyPeople],
  );

  /** Ops that bring someone up to date with what we've changed since the database last had it. */
  const unsavedOps = useCallback((): Op[] => {
    const d = diffTrees(baseRef.current, treeRef.current!);
    const ops: Op[] = [
      ...d.people.upsert.map((person): Op => ({ type: 'person', person })),
      ...d.people.remove.map((id): Op => ({ type: 'person-delete', id })),
    ];
    if (d.relationships.upsert.length || d.relationships.remove.length) ops.push({ type: 'rels', ...d.relationships });
    if (d.templates.upsert.length || d.templates.remove.length) ops.push({ type: 'bulk', people: [], templates: treeRef.current!.templates ?? [] });
    if (d.bin.upsert.length || d.bin.remove.length) ops.push({ type: 'bin', ...d.bin });
    return ops;
  }, []);

  // (re)connected: catch up with the database after a dropped connection, then send what others missed
  // The tree was restored from a backup while open: what's here is out of date, so don't save any of it
  // (that would undo the restore); say so and load the restored tree.
  const restoredAway = useRef(false);
  const onRestored = useCallback((backupFrom?: string) => {
    if (restoredAway.current) return;
    restoredAway.current = true;
    dirty.current = false;
    const when = backupFrom ? new Date(backupFrom).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
    void tellUser(
      'The family tree was restored from a backup',
      `It's now as it was${when ? ` on ${when}` : ''}. Changes made since then (including any you hadn't saved) are not in it. The page will reload to show it.`,
    ).then(() => window.location.reload());
  }, []);

  const onConnected = useCallback(
    async (reconnect: boolean) => {
      if (!cloud) return;
      if (reconnect) {
        const fresh = await loadTree(cloud.id);
        const old = baseRef.current;
        const mine = diffTrees(old, treeRef.current!); // our unsaved edits, kept on top
        baseRef.current = fresh;
        // our unsaved changes to a card someone else also changed meanwhile are merged with theirs
        const next = applyDiff(fresh, mine);
        for (const p of mine.people.upsert)
          if (fresh.people[p.id]) next.people[p.id] = mergeCardIn(old.people[p.id], p, fresh.people[p.id]);
        treeRef.current = next;
        setTreeState(next);
        setOpenPersonId((o) => (o && next.people[o] ? o : null));
        void chatReload.current(); // messages sent while we were away
      }
      const u = unsent.current;
      unsent.current = { people: new Set(), rels: new Set(), templates: false, bin: new Set() };
      const t = treeRef.current!;
      for (const id of u.people) sendOpRef.current(t.people[id] ? { type: 'person', person: t.people[id] } : { type: 'person-delete', id });
      if (u.rels.size)
        sendOpRef.current({ type: 'rels', upsert: t.relationships.filter((r) => u.rels.has(r.id)), remove: [...u.rels].filter((id) => !t.relationships.some((r) => r.id === id)) });
      if (u.templates) sendOpRef.current({ type: 'bulk', people: [], templates: t.templates ?? [] });
      if (u.bin.size)
        sendOpRef.current({ type: 'bin', upsert: (t.bin ?? []).filter((b) => u.bin.has(b.id)), remove: [...u.bin].filter((id) => !(t.bin ?? []).some((b) => b.id === id)) });
    },
    [cloud],
  );

  const { peers, status: link, updatePresence, sendOp } = useCollab(me, applyRemote, () => treeRef.current, {
    treeId: cloud?.id,
    onConnected,
    unsavedOps,
    onRestored,
  });
  sendOpRef.current = sendOp;
  useEffect(() => setChatPeers(peers), [peers]);

  /** Send an edit to collaborators; if we're offline, remember what changed and send it on reconnect. */
  const share = useCallback(
    (op: Op) => {
      if (sendOp(op) || !cloud) return;
      const u = unsent.current;
      if (op.type === 'person') u.people.add(op.person.id);
      else if (op.type === 'person-delete') u.people.add(op.id);
      else if (op.type === 'rels') [...op.upsert.map((r) => r.id), ...op.remove].forEach((id) => u.rels.add(id));
      else if (op.type === 'bulk') {
        op.people.forEach((p) => u.people.add(p.id));
        u.templates = true;
      } else if (op.type === 'bin') [...op.upsert.map((b) => b.id), ...op.remove].forEach((id) => u.bin.add(id));
    },
    [sendOp, cloud],
  );
  shareRef.current = share;

  // ---------- autosave ----------
  const saving = useRef(false);
  const saveNow = useCallback(async (): Promise<boolean> => {
    if (!treeRef.current || saving.current || restoredAway.current) return false;
    if (!cloud) {
      // local demo: the whole tree in this browser
      if (!dirty.current) return true;
      dirty.current = false;
      setSave({ status: 'saving' });
      try {
        await storage.saveTree(treeRef.current);
        setSave({ status: dirty.current ? 'dirty' : 'saved', at: new Date() });
        return true;
      } catch (e) {
        console.error(e);
        dirty.current = true;
        setSave({ status: 'error' });
        return false;
      }
    }
    // live site: only the rows that changed since the database last had them
    const d = diffTrees(baseRef.current, treeRef.current);
    if (isEmptyDiff(d)) {
      dirty.current = false;
      setSave((s) => (s.status === 'saved' ? s : { status: 'saved', at: new Date() }));
      return true;
    }
    if (readOnly) return false;
    saving.current = true;
    dirty.current = false;
    setSave({ status: 'saving' });
    try {
      await saveDiff(cloud.id, d);
      baseRef.current = applyDiff(baseRef.current, d);
      dirty.current = !isEmptyDiff(diffTrees(baseRef.current, treeRef.current!));
      setSave({ status: dirty.current ? 'dirty' : 'saved', at: new Date() });
      if (reloadPending.current) {
        reloadPending.current = false;
        sendOp({ type: 'reload' });
      }
      return true;
    } catch (e) {
      console.error(e);
      dirty.current = true;
      setSave({ status: 'error' });
      return false;
    } finally {
      saving.current = false;
    }
  }, [cloud, readOnly, sendOp]);

  useEffect(() => {
    const id = window.setInterval(saveNow, AUTOSAVE_MS);
    const onHide = () => document.visibilityState === 'hidden' && saveNow();
    document.addEventListener('visibilitychange', onHide);
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current) saveNow();
      // unsaved changes, or an edit on the open card that hasn't been finished (Done / Cancel)
      if (restoredAway.current) return;
      if (dirty.current || hasUnfinishedEdit()) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', warn);
    };
  }, [saveNow]);

  // ---------- local mutations (also broadcast to collaborators) ----------
  const updatePerson = useCallback(
    (id: string, fn: (p: Person) => void) => {
      const cur = treeRef.current;
      if (readOnly || !cur?.people[id]) return;
      const p = structuredClone(cur.people[id]);
      fn(p);
      commitMine(cur, { ...cur, people: { ...cur.people, [id]: p } });
      share({ type: 'person', person: p });
    },
    [commitMine, share, readOnly],
  );

  const addPerson = useCallback(
    (p: Person) => {
      if (readOnly) return;
      const cur = treeRef.current!;
      commitMine(cur, { ...cur, people: { ...cur.people, [p.id]: p } });
      share({ type: 'person', person: p });
    },
    [commitMine, share, readOnly],
  );

  /** Change templates and/or several people at once (only changed people are sent to collaborators). */
  const updateBoard = useCallback(
    (fn: (t: Tree) => void) => {
      if (readOnly) return;
      const cur = treeRef.current!;
      const draft: Tree = { ...cur, people: structuredClone(cur.people), templates: structuredClone(cur.templates ?? []) };
      fn(draft);
      const changed = Object.values(draft.people).filter((p) => cur.people[p.id] && JSON.stringify(p) !== JSON.stringify(cur.people[p.id]));
      const people = { ...cur.people };
      changed.forEach((p) => (people[p.id] = p));
      commitMine(cur, { ...cur, people, templates: draft.templates });
      share({ type: 'bulk', people: changed, templates: draft.templates ?? [] });
    },
    [commitMine, share, readOnly],
  );

  const updateRelationships = useCallback(
    (fn: (r: Relationship[]) => Relationship[], opts: { place?: boolean } = {}) => {
      if (readOnly) return;
      const cur = treeRef.current!;
      const relationships = fn(cur.relationships);
      const d = diffList(cur.relationships, relationships);
      if (!d.upsert.length && !d.remove.length) return;
      let next: Tree = { ...cur, relationships };
      // A card's first connection: move it next to the person it's now connected to (partners side by side,
      // children below, parents above), into free space. Only for a single new line, and only a card that had
      // no connections before, so nothing someone has already arranged gets moved.
      const added = d.upsert.filter((r) => !cur.relationships.some((o) => o.id === r.id));
      let moved: Person | null = null;
      if (opts.place !== false && added.length === 1 && !d.remove.length) {
        const r = added[0];
        const ends = r.kind === 'union' ? [r.aId, r.bId] : [r.parentId, r.childId];
        const loose = ends.filter((id) => !cur.relationships.some((o) => (o.kind === 'union' ? o.aId === id || o.bId === id : o.parentId === id || o.childId === id)));
        // both new: move the second one (the one the line was drawn to / the child)
        const movingId = loose.length === 2 ? ends[1] : loose[0];
        if (movingId && cur.people[movingId]) {
          const { anchorId, how } = placementFor(r, movingId);
          moved = { ...cur.people[movingId], position: placeRelative(next, movingId, anchorId, how) };
          next = { ...next, people: { ...cur.people, [movingId]: moved } };
        }
      }
      commitMine(cur, next);
      share({ type: 'rels', ...d });
      if (moved) share({ type: 'person', person: moved });
    },
    [commitMine, share, readOnly],
  );

  const updateRoute = useCallback(
    (relId: string, patch: Partial<EdgeRoute>) =>
      updateRelationships((rels) =>
        rels.map((r) => {
          if (r.id !== relId) return r;
          const route = { ...r.route, ...patch };
          (Object.keys(route) as (keyof EdgeRoute)[]).forEach((k) => route[k] === undefined && delete route[k]);
          return { ...r, route: Object.keys(route).length ? route : undefined };
        }),
      ),
    [updateRelationships],
  );

  /** `quiet`: an untouched new card going away — not put in the recycle bin, and whatever card is open stays open. */
  const deletePerson = useCallback(
    (id: string, opts?: { quiet?: boolean }) => {
      if (readOnly) return;
      const cur = treeRef.current!;
      const victim = cur.people[id];
      const { [id]: _gone, ...people } = cur.people;
      const relationships = cur.relationships.filter((r) =>
        r.kind === 'parent' ? r.parentId !== id && r.childId !== id : r.aId !== id && r.bId !== id,
      );
      const removedRels = cur.relationships.filter((r) => !relationships.includes(r)).map((r) => r.id);
      // documents also used on other cards move to one of those cards instead of being deleted
      const { changed, keepFiles } = adoptLinkedDocs(cur, id);
      commitMine(cur, { ...cur, people: { ...people, ...changed }, relationships }, { noBin: opts?.quiet });
      share({ type: 'person-delete', id });
      for (const person of Object.values(changed)) share({ type: 'person', person });
      if (removedRels.length) share({ type: 'rels', upsert: [], remove: removedRels });
      // deleted for good later, so undoing this brings the files back too
      retireFileIds((victim?.documents ?? []).flatMap(docFileIds).filter((f) => !keepFiles.has(f)));
      if (opts?.quiet) return;
      setOpenPersonId(null);
      updatePresence({ openPersonId: null, field: null });
    },
    [commitMine, share, updatePresence, readOnly],
  );

  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showFlash = (text: string) => {
    setFlash(text);
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 1600);
  };

  /** After an undo / redo: send the change to everyone, and let go of files nothing uses any more. */
  const publishUndo = useCallback(
    (cur: Tree, next: Tree) => {
      // files no longer used (an upload undone, a removal redone): deleted later, like any removal
      const filesIn = (t: Tree) => new Set([...Object.values(t.people).flatMap((p) => p.documents.flatMap(docFileIds)), ...binFileIds(t.bin)]);
      const still = filesIn(next);
      retireFileIds([...filesIn(cur)].filter((f) => !still.has(f)));
      const d = diffTrees(cur, next);
      d.people.upsert.forEach((person) => share({ type: 'person', person }));
      d.people.remove.forEach((id) => share({ type: 'person-delete', id }));
      if (d.relationships.upsert.length || d.relationships.remove.length) share({ type: 'rels', ...d.relationships });
      if (d.templates.upsert.length || d.templates.remove.length) share({ type: 'bulk', people: [], templates: next.templates ?? [] });
      if (d.bin.upsert.length || d.bin.remove.length) share({ type: 'bin', ...d.bin });
    },
    [share],
  );

  /** Undo (or redo) our last change, unless someone else has changed the same things since. */
  const undoRedo = useCallback(
    (dir: 'undo' | 'redo', quiet = false): boolean => {
      if (readOnly || !treeRef.current) return false;
      const fresh = (l: UndoEntry[]) => l.filter((e) => Date.now() - e.at < UNDO_MAX_AGE_MS);
      history.current = fresh(history.current);
      future.current = fresh(future.current);
      const from = dir === 'undo' ? history : future;
      const e = from.current[from.current.length - 1];
      if (!e) {
        syncUndo();
        return false;
      }
      from.current = from.current.slice(0, -1);
      const cur = treeRef.current;
      if (!stillAsLeft(cur, dir === 'undo' ? e.after : e.before)) {
        syncUndo();
        void tellUser(
          dir === 'undo' ? "That can't be undone" : "That can't be redone",
          `"${e.label ?? 'That change'}": someone else has changed the same card or line since, so it has been left as they have it.`,
        );
        return false;
      }
      const next = restore(cur, dir === 'undo' ? e.before : e.after);
      commit(next);
      publishUndo(cur, next);
      (dir === 'undo' ? future : history).current.push(e);
      if (dir === 'undo') unlogStep(e.id);
      else logEntry(e);
      syncUndo();
      setOpenPersonId((o) => (o && next.people[o] ? o : null));
      if (!quiet) showFlash(`${dir === 'undo' ? 'Undone' : 'Redone'}: ${e.label ?? ''}`.replace(/: $/, ''));
      return true;
    },
    [readOnly, commit, publishUndo, syncUndo, logEntry],
  );

  // Ctrl+Z / ⌘Z undo, Ctrl+Shift+Z / Ctrl+Y redo. Inside a text box the browser's own text undo is used.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      const redo = (k === 'z' && e.shiftKey) || (k === 'y' && !e.shiftKey);
      if (k !== 'z' && !redo) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (document.querySelector('.modal-backdrop')) return; // a dialog is open
      if (el?.closest('.chat-panel, .card-comments')) return; // the chat and comments aren't part of undo
      e.preventDefault();
      undoRedo(redo ? 'redo' : 'undo');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undoRedo]);

  /** History list: undo (or redo) the latest `n` steps, stopping at one that someone else's change blocks. */
  const undoRedoMany = useCallback(
    (dir: 'undo' | 'redo', n: number) => {
      let done = 0;
      while (done < n && undoRedo(dir, true)) done++;
      if (done) showFlash(`${dir === 'undo' ? 'Undid' : 'Redid'} ${done} step${done === 1 ? '' : 's'}`);
    },
    [undoRedo],
  );

  /**
   * History → "Undo only this": reverse just what one earlier step changed, keeping everything done since.
   * It becomes a new step ("Undid only: …"), so it can be undone in turn; the original leaves the list.
   */
  const undoOneStep = useCallback(
    (e: UndoEntry) => {
      const cur = treeRef.current;
      if (readOnly || !cur) return;
      const r = undoOnly(cur, e, nameOf);
      if ('problem' in r) return void tellUser(`"${e.label ?? 'That change'}" can't be undone on its own`, r.problem);
      const next = r.tree;
      const step = entryFor(cur, next);
      history.current = history.current.filter((x) => x !== e);
      if (!step) {
        syncUndo();
        return void tellUser('Nothing to undo', `"${e.label ?? 'That change'}" has already been undone.`);
      }
      step.label = `Undid only: ${e.label ?? 'a change'}`;
      step.noLog = true; // the step it undid leaves the change history instead
      unlogStep(e.id);
      remember(step);
      commit(next);
      publishUndo(cur, next);
      setOpenPersonId((o) => (o && next.people[o] ? o : null));
      showFlash(`Undid only: ${e.label ?? 'a change'}`);
    },
    [readOnly, nameOf, syncUndo, remember, commit, publishUndo],
  );

  // ---------- recycle bin ----------
  const [binOpen, setBinOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState<false | 'board' | 'mine'>(false);
  /** Put something back where it was (an ordinary change: shared, saved, and can be undone). */
  const restoreBinItem = useCallback(
    (id: string) => {
      const cur = treeRef.current;
      const item = cur?.bin?.find((b) => b.id === id);
      if (readOnly || !cur || !item) return;
      const r = restoreFromBin(cur, item);
      if ('problem' in r) return void tellUser(`"${item.label}" can't be put back yet`, r.problem);
      const next = r.tree;
      commitMine(cur, next);
      const d = diffTrees(cur, next);
      d.people.upsert.forEach((person) => share({ type: 'person', person }));
      if (d.relationships.upsert.length) share({ type: 'rels', ...d.relationships });
      if (d.templates.upsert.length) share({ type: 'bulk', people: [], templates: next.templates ?? [] });
      share({ type: 'bin', upsert: [], remove: [id] });
      showFlash(`Put back: ${item.label}`);
    },
    [readOnly, commitMine, share],
  );
  /** Take things out of the bin for good; their files are deleted later, if nothing else uses them. */
  const deleteForever = useCallback(
    (ids: string[]) => {
      const cur = treeRef.current;
      if (readOnly || !cur || !ids.length) return;
      const gone = (cur.bin ?? []).filter((b) => ids.includes(b.id));
      commitMine(cur, { ...cur, bin: (cur.bin ?? []).filter((b) => !ids.includes(b.id)) });
      share({ type: 'bin', upsert: [], remove: ids });
      retireFileIds(binFileIds(gone));
    },
    [readOnly, commitMine, share],
  );

  // files removed by our changes are deleted for good once they can no longer be undone (and nothing uses them)
  useEffect(() => {
    // in use: on a card, or kept for something in the recycle bin
    const used = (id: string) =>
      Object.values(treeRef.current?.people ?? {}).some((p) => p.documents.some((d) => d.fileId === id || d.thumbId === id)) ||
      binFileIds(treeRef.current?.bin).includes(id);
    const run = () => treeRef.current && void flushRetiredFiles(used, UNDO_MAX_AGE_MS + 5 * 60 * 1000);
    const first = setTimeout(run, 20_000);
    const t = setInterval(run, 5 * 60 * 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);

  const leaveGuard = useRef<(() => boolean) | null>(null);
  const openIdRef = useRef<string | null>(null);
  useEffect(() => void (openIdRef.current = openPersonId), [openPersonId]);
  const setLeaveGuard = useCallback((g: (() => boolean) | null) => void (leaveGuard.current = g), []);
  const openPerson = useCallback(
    (id: string | null): boolean => {
      if (id === openIdRef.current) return true;
      if (openIdRef.current && leaveGuard.current && !leaveGuard.current()) return false;
      // one side panel at a time: a card opening closes the chat
      if (id && chatOpenRef.current) {
        if (!chatCanClose()) return false;
        setChatOpen(false);
      }
      openIdRef.current = id;
      setOpenPersonId(id);
      updatePresence({ openPersonId: id, field: null });
      return true;
    },
    [updatePresence],
  );

  // A card made with "+ New card" and closed (or left for another card) without any change is taken off the board again.
  const untouchedNew = useRef<{ id: string; json: string } | null>(null);
  useEffect(() => {
    const fresh = untouchedNew.current;
    if (!fresh || openPersonId === fresh.id) return;
    untouchedNew.current = null;
    const t = treeRef.current;
    const p = t?.people[fresh.id];
    if (!t || !p || withoutPosition(p) !== fresh.json) return;
    if (t.relationships.some((r) => (r.kind === 'parent' ? r.parentId === p.id || r.childId === p.id : r.aId === p.id || r.bId === p.id))) return;
    deletePerson(p.id, { quiet: true });
  }, [openPersonId, deletePerson]);

  const focusPerson = useCallback(
    (id: string) => {
      const p = treeRef.current?.people[id];
      if (p) rf.setCenter(p.position.x + CARD_W / 2, p.position.y + CARD_H / 2, { zoom: Math.max(rf.getZoom(), 0.9), duration: 400 });
      setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
    },
    [rf],
  );

  /** A free spot near the middle of the screen, so new cards don't land on top of existing ones. */
  const viewportCenter = () => {
    const c = rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const pos = { x: c.x - CARD_W / 2, y: c.y - CARD_H / 2 };
    const others = Object.values(treeRef.current?.people ?? {}).map((p) => p.position);
    const clash = () => others.some((o) => Math.abs(o.x - pos.x) < CARD_W + 20 && Math.abs(o.y - pos.y) < CARD_H + 20);
    for (let i = 0; i < 40 && clash(); i++) pos.y += CARD_H + 30;
    return pos;
  };

  // ---------- canvas nodes & edges ----------
  useEffect(() => {
    if (!tree) return;
    setNodes((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n]));
      return Object.values(tree.people).map((p) => {
        const old = byId.get(p.id);
        return {
          ...(old ?? {}),
          id: p.id,
          type: 'person' as const,
          position: old?.dragging ? old.position : p.position,
          data: old?.data.personId === p.id ? old.data : { personId: p.id },
        };
      });
    });
  }, [tree]);

  const edges = useMemo<Edge[]>(() => {
    if (!tree) return [];
    const unionOf = new Map<string, Union>();
    for (const r of tree.relationships)
      if (r.kind === 'union') {
        unionOf.set(`${r.aId}|${r.bId}`, r);
        unionOf.set(`${r.bId}|${r.aId}`, r);
      }
    const out: Edge[] = [];

    // Lines to children. A child whose two parents are a couple gets one line from the
    // middle of the couple's line; siblings share the couple's bus (offsets stored on the union).
    const links = tree.relationships.filter(
      (r): r is ParentLink => r.kind === 'parent' && !!tree.people[r.parentId] && !!tree.people[r.childId],
    );
    const byChild = new Map<string, ParentLink[]>();
    for (const l of links) byChild.set(l.childId, [...(byChild.get(l.childId) ?? []), l]);
    for (const [childId, ls] of byChild) {
      const couple = ls.length === 2 ? unionOf.get(`${ls[0].parentId}|${ls[1].parentId}`) : undefined;
      const group = couple ? [ls[0]] : ls;
      for (const l of group) {
        const owner: Relationship = couple ?? l;
        out.push({
          id: l.id,
          source: l.parentId,
          target: childId,
          sourceHandle: 'bottom',
          targetHandle: 'top',
          type: 'family',
          className: 'edge-parent',
          data: {
            otherParentId: couple ? ls[1].parentId : undefined,
            coupleDy: couple?.route?.dy,
            routeOwnerId: owner.id,
            busDy: owner.route?.busDy,
            dropDx: owner.route?.dropDx,
            endDx: l.route?.endDx,
          },
        });
      }
    }

    // Couple lines
    for (const r of tree.relationships) {
      if (r.kind !== 'union') continue;
      const a = tree.people[r.aId];
      const b = tree.people[r.bId];
      if (!a || !b) continue;
      const aLeft = a.position.x <= b.position.x;
      out.push({
        id: r.id,
        source: r.aId,
        target: r.bId,
        sourceHandle: aLeft ? 'right' : 'left',
        targetHandle: aLeft ? 'left' : 'right',
        type: 'couple',
        data: { dy: r.route?.dy },
        label: unionEdgeLabel(r) || undefined,
        className: `edge-union edge-${r.unionKind}${r.partnerSubtype === 'outside-marriage' ? ' edge-outside' : ''}${
          r.endReason ? ' edge-ended' : ''
        }${r.endReason === 'widowed' ? ' edge-widowed' : ''}`,
        labelBgPadding: [6, 3],
        labelBgBorderRadius: 4,
        zIndex: 1,
      });
    }
    return out;
  }, [tree]);

  // "Snap into line": a dragged card lines up with its spouse / siblings when it comes close to their row
  const [snapOn, setSnapOn] = useState(() => localStorage.getItem(SNAP_KEY) !== '0'); // on unless turned off in this browser
  const snapRef = useRef(snapOn);
  snapRef.current = snapOn;
  const toggleSnap = () => {
    localStorage.setItem(SNAP_KEY, snapOn ? '0' : '1');
    setSnapOn(!snapOn);
  };
  const mates = useMemo(() => rowMates(tree?.relationships ?? []), [tree?.relationships]);
  const matesRef = useRef(mates);
  matesRef.current = mates;
  const dragIds = useRef(new Set<string>());
  const snapGuide = useMemo(() => {
    const moving = new Set(nodes.filter((n) => n.dragging).map((n) => n.id));
    return snapOn && moving.size ? snapDragged(nodes, mates, moving).guide : null;
  }, [nodes, mates, snapOn]);
  /** Where dragged cards end up once snapped (what's saved and shared). */
  const snapped = useCallback(
    (dragged: PersonNode[]) => {
      if (!snapRef.current) return dragged;
      const ids = new Set(dragged.map((n) => n.id));
      const all = (rf.getNodes() as PersonNode[]).map((n) => dragged.find((d) => d.id === n.id) ?? n);
      return snapDragged(all, matesRef.current, ids).nodes.filter((n) => ids.has(n.id));
    },
    [rf],
  );

  const onNodesChange = useCallback((changes: NodeChangeset<PersonNode>) => {
    setNodes((ns) => {
      const next = changes.applyTo(ns);
      if (!snapRef.current) return next;
      const moving = new Set(next.filter((n) => n.dragging || dragIds.current.has(n.id)).map((n) => n.id));
      return moving.size ? snapDragged(next, matesRef.current, moving).nodes : next;
    });
  }, []);
  const onNodeDragStart: OnNodeDrag<PersonNode> = useCallback((_e, _n, dragged) => {
    dragIds.current = new Set(dragged.map((n) => n.id));
  }, []);

  // Live-share card positions while dragging (throttled), commit on drop
  const lastDragSend = useRef(0);
  const onNodeDrag: OnNodeDrag<PersonNode> = useCallback(
    (_e, _n, dragged) => {
      const now = Date.now();
      if (now - lastDragSend.current < 60) return;
      lastDragSend.current = now;
      dragging.current = true;
      asOneStep(() => snapped(dragged).forEach((n) => updatePerson(n.id, (p) => void (p.position = { ...n.position }))));
      dragging.current = false;
    },
    [updatePerson, asOneStep, snapped],
  );
  const onNodeDragStop: OnNodeDrag<PersonNode> = useCallback(
    (_e, _n, dragged) => {
      dragging.current = true;
      asOneStep(() => snapped(dragged).forEach((n) => updatePerson(n.id, (p) => void (p.position = { ...n.position }))));
      dragging.current = false;
      setTimeout(() => dragIds.current.clear());
    },
    [updatePerson, asOneStep, snapped],
  );

  const onConnect = useCallback((c: Connection) => {
    if (c.source && c.target && c.source !== c.target) setRelDialog({ mode: 'create', aId: c.source, bId: c.target });
  }, []);

  // ---------- toolbar actions ----------
  const addBlank = () => {
    const p = newPerson(viewportCenter());
    addPerson(p);
    if (openPerson(p.id)) untouchedNew.current = { id: p.id, json: withoutPosition(p) };
  };

  const createFromPhoto = async (r: ParsedRecord, photo: File | null) => {
    // the photo the card was read from goes on the card too (uploaded first, so card and photo are one undo step;
    // if it can't be uploaded, the person is told and the card is made without it)
    // not for someone still alive (no death date read from the card): no files are kept for living people
    const keepPhoto = !!photo && !isLiving(r);
    const [scan] = keepPhoto ? await uploadFiles([photo]) : [];
    if (photo && !keepPhoto)
      void tellUser(
        "The photo wasn't kept",
        "No death date was read from this card, so the person counts as still alive, and files aren't kept for living people. The card was made without the photo. If they have died, add the death date (or tick \"Has died (date unknown)\") and then add the photo in Documents.",
      );
    if (scan) scan.name = 'Original index card (photo)';
    const { jobs, sections, relatives, ...fields } = r;
    const notes = relatives.filter((x) => x.action === 'note');
    const p = newPerson(viewportCenter(), {
      ...fields,
      ...(scan ? { documents: [scan] } : {}),
      jobs: jobs.map((title) => ({ id: uid(), title, start: {}, end: {} })),
      sections: [
        ...sections.map((s) => ({ id: uid(), title: s.title, text: s.text })),
        // relatives kept as a note on this card
        ...notes.map((x) => ({
          id: uid(),
          title: x.label,
          text: [[x.firstName, x.knownAs && `“${x.knownAs}”`, x.middleName, x.surname].filter(Boolean).join(' ') + (x.maidenName ? ` (née ${x.maidenName})` : ''), x.notes]
            .filter(Boolean)
            .join('\n'),
        })),
      ],
    });
    // everyone else named on the card: their own card (or one already on the board), connected to this one.
    // Lay them out like a family tree: partners beside, parents above, children below, in free space.
    const work: Tree = { ...treeRef.current!, people: { ...treeRef.current!.people, [p.id]: p }, relationships: [...treeRef.current!.relationships] };
    const link = (x: (typeof relatives)[number], otherId: string): Relationship | null =>
      x.role === 'spouse' || x.role === 'partner'
        ? { id: uid(), kind: 'union', aId: p.id, bId: otherId, unionKind: x.role === 'spouse' ? 'married' : 'partner', partnerSubtype: '', start: {}, end: {}, endReason: '' }
        : x.role === 'parent' ? { id: uid(), kind: 'parent', parentId: otherId, childId: p.id }
        : x.role === 'child' ? { id: uid(), kind: 'parent', parentId: p.id, childId: otherId }
        : null;
    const rels: Relationship[] = [];
    const newPeople: Person[] = [];
    const how = (x: (typeof relatives)[number]) => (x.role === 'parent' ? 'parent' : x.role === 'child' ? 'child' : 'partner') as 'partner' | 'parent' | 'child';
    // 1. people already on the board: connect, and put this new card next to the first of them
    let placed = false;
    for (const x of relatives) {
      const id = x.action === 'existing' && x.existingId && work.people[x.existingId] ? x.existingId : '';
      if (!id) continue;
      const r = link(x, id);
      if (!r) continue;
      rels.push(r);
      work.relationships.push(r);
      if (!placed) {
        // this card relative to them: their child (below), their parent (above) or their partner (beside)
        const mine = x.role === 'parent' ? 'child' : x.role === 'child' ? 'parent' : 'partner';
        p.position = placeRelative(work, p.id, id, mine);
        work.people[p.id] = p;
        placed = true;
      }
    }
    if (!placed && relatives.some((x) => x.action === 'new')) {
      // nobody to sit next to: start the family in an empty patch near the middle of the screen, with room for
      // partners to the right, parents above and children below
      const cells: [number, number][] = [];
      const n = (role: string) => relatives.filter((x) => x.action === 'new' && x.role === role).length;
      for (let i = 1; i <= n('spouse') + n('partner') + n('sibling'); i++) cells.push([i, 0]);
      for (let i = 0; i < n('parent'); i++) cells.push([i, -1]);
      for (let i = 0; i < n('child'); i++) cells.push([i, 1]);
      const others = Object.values(treeRef.current!.people).map((q) => q.position);
      p.position = freeArea(p.position, others, cells);
      work.people[p.id] = p;
    }
    // 2. new cards, each placed around this one (partners first, so children go under the couple)
    const order = { spouse: 0, partner: 0, parent: 1, child: 2, sibling: 3 } as const;
    for (const x of [...relatives].sort((a, b) => order[a.role] - order[b.role])) {
      if (x.action !== 'new') continue;
      const other = newPerson(p.position, {
        firstName: x.firstName,
        middleName: x.middleName,
        knownAs: x.knownAs,
        surname: x.surname,
        maidenName: x.maidenName,
        gender: x.gender,
        birth: x.birth,
        death: x.death,
        sections: [
          ...(x.notes ? [{ id: uid(), title: 'Notes', text: x.notes }] : []),
          // brothers and sisters can't be joined by a line without a parent card, so say who they are
          ...(x.role === 'sibling'
            ? [{ id: uid(), title: 'Family', text: `${x.label.replace(/s$/i, '')} of ${displayName(p)} (from the same photo).` }]
            : []),
        ],
      });
      work.people[other.id] = other;
      const r = link(x, other.id);
      if (r) {
        rels.push(r);
        work.relationships.push(r);
        other.position = placeRelative(work, other.id, p.id, how(x));
      } else {
        // a brother or sister: on the same row, beside
        other.position = placeRelative(work, other.id, p.id, 'partner');
      }
      newPeople.push(other);
    }
    asOneStep(() => {
      addPerson(p);
      newPeople.forEach(addPerson);
      if (rels.length) updateRelationships((rs) => [...rs, ...rels], { place: false });
    });
    setPhotoOpen(false);
    openPerson(p.id);
  };

  const doExport = async () => {
    if (!treeRef.current) return;
    const blob = await exportTree(treeRef.current);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `family-tree-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  /** Replace the whole board (import / restore from a backup). Live site: saved at once, then everyone reloads. */
  const replaceTree = useCallback(
    async (t: Tree) => {
      if (readOnly) return;
      openPerson(null);
      commit(t);
      if (!cloud) return void sendOp({ type: 'tree', tree: t });
      reloadPending.current = true; // sent to everyone after the save succeeds (now, or on the next autosave)
      if (!(await saveNow())) alert("The tree was replaced here, but saving it failed. It will keep trying; don't close this tab yet.");
    },
    [commit, sendOp, openPerson, cloud, saveNow, readOnly],
  );

  const importInput = useRef<HTMLInputElement>(null);
  const doImport = async (f: File | undefined) => {
    if (!f) return;
    try {
      const ok = await confirmAction({
        title: cloud ? 'Replace the shared family tree for everyone?' : 'Replace the current tree with this file?',
        message: cloud
          ? 'Everyone will see the cards from this file instead of the current ones. A backup of the current tree is saved in this browser first (Advanced → Templates & backups → Backups).'
          : 'A backup of the current tree is saved in this browser first.',
        confirmLabel: 'Replace the tree',
      });
      if (!ok) return;
      await backupNow(treeRef.current!, `Before importing "${f.name}"`);
      await replaceTree(await importTree(f));
      setTimeout(() => rf.fitView({ duration: 400 }), 50);
    } catch (e) {
      alert(String(e));
    } finally {
      if (importInput.current) importInput.current.value = '';
    }
  };

  const ctx: BoardCtx | null =
    tree && me
      ? {
          tree,
          me,
          peers,
          openPersonId,
          updatePerson,
          addPerson,
          deletePerson,
          updateRelationships,
          updateBoard,
          replaceTree,
          updateRoute,
          openPerson,
          setLeaveGuard,
          readOnly,
          snapOn,
          focusPerson,
          openRelDialog: setRelDialog,
          updatePresence,
        }
      : null;

  useToolbarFit(openPersonId, !!me && !!ctx); // once the board is on screen
  if (!me) return <ProfileDialog me={null} onSave={setMe} />;
  if (!ctx) return <div className="loading">Loading…</div>;

  const jobTitles = allJobTitles(ctx.tree);
  const sectionTitles = allSectionTitles(ctx.tree);

  return (
    <BoardContext.Provider value={ctx}>
      <ChatContext.Provider value={chat.state}>
      <div
        className={'board' + (isTouch ? ' touch' : '') + (openPersonId ? ' has-panel' : '')}
        onPointerMove={(e) => updatePresence({ cursor: rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }) })}
        onPointerLeave={() => updatePresence({ cursor: null })}
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStart={onNodeDragStart}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onNodeClick={(_e, n) => openPerson(n.id)}
          onPaneClick={() => {
            // clicking the board closes whichever side panel is open: a card, or the chat
            openPerson(null);
            if (chatOpenRef.current && chatCanClose()) setChatOpen(false);
          }}
          onEdgeClick={(e, edge) => {
            // Wait a moment before opening, so a double-click (reset the line) doesn't also open the relationship.
            window.clearTimeout(edgeClickTimer.current);
            if (e.detail > 1) return;
            edgeClickTimer.current = window.setTimeout(() => setRelDialog({ mode: 'edit', relId: edge.id }), 260);
          }}
          onConnect={onConnect}
          connectionMode={ConnectionMode.Loose}
          deleteKeyCode={null}
          // a finger wobbles: small movements count as a tap (open card), not a drag
          nodeDragThreshold={isTouch ? 10 : 3}
          connectOnClick
          minZoom={0.1}
          maxZoom={2.5}
          fitView
          fitViewOptions={{ padding: 0.2, minZoom: isPhone ? 0.6 : 0.1 }} // keep cards readable on phones; pan to see the rest
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={24} color={dark ? '#3b332b' : '#d9cfbf'} />
          <Controls position="bottom-left" showInteractive={false}>
            <ControlButton
              className={`snap-toggle${snapOn ? ' on' : ''}`}
              onClick={toggleSnap}
              title={snapOn ? 'Snap into line: on (cards line up with their family)' : 'Snap into line: off'}
              aria-label="Snap cards into line"
              aria-pressed={snapOn}
            >
              <SnapIcon />
            </ControlButton>
          </Controls>
          {snapGuide && (
            <ViewportPortal>
              <div
                className={`snap-guide${snapGuide.overlap ? ' overlap' : ''}`}
                style={{
                  transform: `translate(${snapGuide.x1}px, ${snapGuide.top}px)`,
                  width: snapGuide.x2 - snapGuide.x1,
                  height: snapGuide.bottom - snapGuide.top,
                }}
              />
            </ViewportPortal>
          )}
          {!openPersonId && <MiniMap position="bottom-right" pannable zoomable nodeColor={dark ? '#4a4037' : '#e9dfc9'} maskColor={dark ? 'rgba(0, 0, 0, 0.45)' : undefined} />}
          <PeerCursors />

          <Panel position="top-left" className="toolbar">
            <strong className="brand">🌳 <span className="brand-text">Family Tree</span></strong>
            <button className="new-card" onClick={addBlank}>
              + <span className="label">New card</span>
            </button>
            {!readOnly && (
              <span className="undo-redo">
                <button onClick={() => undoRedo('undo')} disabled={!undoable.undo} title="Undo (Ctrl+Z)" aria-label="Undo">
                  <UndoIcon />
                </button>
                <button onClick={() => undoRedo('redo')} disabled={!undoable.redo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
                  <RedoIcon />
                </button>
              </span>
            )}
            <span className="sep" />
            <AdvancedMenu
              items={[
                { icon: '📷', label: 'Card from photo', hint: 'Read a handwritten card or record into a new card', onClick: () => setPhotoOpen(true) },
                { icon: '📋', label: 'Templates & backups', hint: 'Section templates; restore a backup', onClick: () => setTemplatesOpen(true) },
                { icon: '⬇', label: 'Export', hint: 'Download everything as one JSON file', onClick: doExport },
                { icon: '⬆', label: 'Import', hint: 'Replace the tree with an export / backup file', onClick: () => importInput.current?.click() },
                { icon: '📜', label: 'Board history', hint: "View everyone's changes to the tree", onClick: () => setHistoryOpen('board') },
                ...(readOnly
                  ? []
                  : [
                      { icon: '🕘', label: 'My recent changes', hint: 'Undo or redo back to any of your changes from the last hour', onClick: () => setHistoryOpen('mine') },
                      {
                        icon: '♻️',
                        label: 'Recycle bin',
                        hint: `Put back removed cards, sections, fields, files…${ctx.tree.bin?.length ? ` (${ctx.tree.bin.length})` : ''}`,
                        onClick: () => setBinOpen(true),
                      },
                    ]),
              ]}
            />
            <input ref={importInput} type="file" accept="application/json,.json" hidden onChange={(e) => doImport(e.target.files?.[0])} />
            <span className="sep" />
            <button onClick={() => setTutorialOpen(true)} title="View tutorial">
              <TutorialIcon />
              <QuestionIcon /> <span className="label">View tutorial</span>
            </button>
            <span className="sep" />
            <SaveIndicator save={save} onSave={saveNow} readOnly={readOnly} />
            {/* just below the toolbar, only once file storage or the database is nearly full */}
            <div className="usage-warnings">
              <StorageWarning />
              <DatabaseWarning />
            </div>
          </Panel>

          {cloud && <OfflineBanner link={link} />}
          {flash && (
            <Panel position="bottom-center" className="undo-flash" role="status">
              {flash}
            </Panel>
          )}

          {cloud && Object.keys(ctx.tree.people).length === 0 && (
            <Panel position="top-center" className="empty-hint">
              The family tree is empty. {readOnly ? 'Cards appear here as others add them.' : 'Click "+ New card" to add the first person.'}
            </Panel>
          )}

          <Panel position="top-right" className="people-online" style={{ marginRight: openPersonId ? 440 : 15 }}>
            <ChatButton
              onClick={() => {
                if (chatOpen) {
                  if (chatCanClose()) setChatOpen(false);
                } else if (openPerson(null)) setChatOpen(true); // one side panel at a time: the chat replaces the open card
              }}
            />
            {peers.map((p) => (
              <Avatar
                key={p.id}
                name={p.name}
                color={p.color}
                initials={p.initials}
                title={`${p.name}${p.openPersonId ? ` — viewing ${displayName(ctx.tree.people[p.openPersonId])}` : ''}`}
              />
            ))}
            <button className="me-btn" onClick={() => setEditingProfile(true)} title="Your profile (colour, initials)">
              <Avatar name={me.name} color={me.color} initials={me.initials} />
              <span className="me-label">You</span>
            </button>
          </Panel>

          <Panel position="bottom-left" className="legend">
            <span><i className="l-parent" /> Parent → child</span>
            <span><i className="l-married" /> Married</span>
            <span><i className="l-unmarried" /> Unmarried couple</span>
            <span><i className="l-partner" /> Partner</span>
            <span><i className="l-ended" /> Ended</span>
            <span className="muted">
              {isTouch
                ? 'Tap a card to open it. To connect two people, tap a dot on a selected card, then a dot on the other card'
                : 'Drag between the dots on two cards to connect them'}
            </span>
          </Panel>
        </ReactFlow>

        {openPersonId && ctx.tree.people[openPersonId] && <DetailPanel key={openPersonId} personId={openPersonId} onClose={() => openPerson(null)} />}
      </div>

      <datalist id="job-titles">
        {jobTitles.map((j) => (
          <option key={j} value={j} />
        ))}
      </datalist>
      <datalist id="field-labels">
        {allFieldLabels(ctx.tree).map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <datalist id="section-titles">
        {sectionTitles.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>

      {cloud && !readOnly && <LocalCardsOffer />}
      {relDialog && <RelationshipDialog key={JSON.stringify(relDialog)} state={relDialog} onClose={() => setRelDialog(null)} />}
      {chatOpen && <ChatPanel onClose={() => chatCanClose() && setChatOpen(false)} />}
      {photoOpen && <PhotoImportDialog onCreate={createFromPhoto} onClose={() => setPhotoOpen(false)} />}
      <ConfirmHost />
      {templatesOpen && <TemplatesDialog onClose={() => setTemplatesOpen(false)} />}
      {tutorialOpen && <TutorialDialog userId={me.userId} onClose={() => setTutorialOpen(false)} />}
      {binOpen && (
        <RecycleBinDialog
          bin={ctx.tree.bin ?? []}
          onRestore={restoreBinItem}
          onDeleteForever={deleteForever}
          onClose={() => setBinOpen(false)}
        />
      )}
      {historyOpen && (
        <HistoryDialog
          view={historyOpen}
          past={undoable.past.filter((e) => Date.now() - e.at < UNDO_MAX_AGE_MS)}
          future={undoable.future.filter((e) => Date.now() - e.at < UNDO_MAX_AGE_MS)}
          onUndo={(n) => undoRedoMany('undo', n)}
          onRedo={(n) => undoRedoMany('redo', n)}
          onUndoOnly={undoOneStep}
          details={(e) => changeDetails(e, nameOf)}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {editingProfile && (
        <ProfileDialog
          me={me}
          onSave={(m) => {
            setMe(m);
            setEditingProfile(false);
          }}
          onClose={() => setEditingProfile(false)}
        />
      )}
      </ChatContext.Provider>
    </BoardContext.Provider>
  );
}

function SaveIndicator({ save, onSave, readOnly }: { save: SaveState; onSave: () => void; readOnly: boolean }) {
  if (readOnly)
    return (
      <span className="save save-saved" title="You can look at the tree but not change it. Ask the tree's owner if you need to edit.">
        View only
      </span>
    );
  const label =
    save.status === 'saving'
      ? 'Saving…'
      : save.status === 'dirty'
        ? 'Unsaved changes'
        : save.status === 'error'
          ? 'Save failed — retrying'
          : save.at
            ? `Saved ${save.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
            : 'All changes saved';
  return (
    <>
      <button className={`save save-${save.status}`} onClick={onSave} title="Autosaves every 15 seconds. Click to save now.">
        {label}
      </button>
    </>
  );
}

/**
 * The toolbar (top left) never runs under the people / chat box (top right): it gets the room left of that box and
 * wraps within it. The box changes width (labels, who's online, an open card pushing it left), so it's measured.
 */
function useToolbarFit(openPersonId: string | null, shown: boolean) {
  useEffect(() => {
    const right = document.querySelector<HTMLElement>('.react-flow__panel.people-online');
    const bar = document.querySelector<HTMLElement>('.react-flow__panel.toolbar');
    if (!right || !bar) return;
    const fit = () => {
      right.style.top = '';
      right.classList.remove('compact');
      const barLeft = bar.getBoundingClientRect().left;
      const room = right.getBoundingClientRect().left - barLeft - 12;
      if (room >= 220) {
        bar.style.maxWidth = `${Math.floor(room)}px`;
        return;
      }
      // not enough room side by side (narrow window with a card open): the box goes under the toolbar, without labels
      const rightGap = parseFloat(right.style.marginRight) || 15;
      bar.style.maxWidth = `${Math.max(180, Math.floor(window.innerWidth - barLeft - rightGap - 15))}px`;
      right.classList.add('compact');
      right.style.top = `${bar.offsetHeight + 8}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(right);
    ro.observe(bar);
    window.addEventListener('resize', fit);
    right.addEventListener('transitionend', fit); // its margin slides when a card opens or closes
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', fit);
      right.removeEventListener('transitionend', fit);
    };
  }, [openPersonId, shown]);
}

/** Where to check the connection: the database's server (any answer will do), else this site. */
const PROBE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '') ?? location.origin;

/**
 * True while there's a network connection. The browser's own "offline" can be wrong (some phone hotspots and
 * tethered connections, VPNs, Firefox deciding it's offline), so when it says offline we check for ourselves every
 * few seconds and believe that instead. Its flag is also re-read regularly, in case an "online" event was missed.
 */
function useOnline() {
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  const [reachable, setReachable] = useState<boolean | null>(null);
  useEffect(() => {
    const read = () => setBrowserOnline(navigator.onLine);
    window.addEventListener('online', read);
    window.addEventListener('offline', read);
    const t = window.setInterval(read, 3000);
    return () => {
      window.removeEventListener('online', read);
      window.removeEventListener('offline', read);
      window.clearInterval(t);
    };
  }, []);
  useEffect(() => {
    setReachable(null);
    if (browserOnline) return;
    let stopped = false;
    const probe = async () => {
      const c = new AbortController();
      const t = window.setTimeout(() => c.abort(), 4000);
      try {
        // no-cors: we only need to know something answered, not what it said
        await fetch(`${PROBE_URL}/?online-check=${Date.now()}`, { mode: 'no-cors', cache: 'no-store', signal: c.signal });
        if (!stopped) setReachable(true);
      } catch {
        if (!stopped) setReachable(false);
      } finally {
        window.clearTimeout(t);
      }
    };
    void probe();
    const t = window.setInterval(probe, 5000);
    return () => {
      stopped = true;
      window.clearInterval(t);
    };
  }, [browserOnline]);
  return browserOnline || reachable === true;
}

/**
 * While the site can't reach the shared tree (internet down, live channel down, or still connecting after a few
 * seconds) the whole page is blocked behind a centred notice, so nobody makes changes that can't be saved or shared.
 */
function OfflineBanner({ link }: { link: LinkStatus }) {
  const online = useOnline();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (link !== 'connecting') return setSlow(false);
    const t = window.setTimeout(() => setSlow(true), 5000);
    return () => window.clearTimeout(t);
  }, [link]);
  const blocked = !online || link === 'offline' || (link === 'connecting' && slow);
  useEffect(() => {
    if (!blocked) return;
    // no typing into a field that still has focus, no clicks, no keyboard shortcuts
    const root = document.getElementById('root');
    (document.activeElement as HTMLElement | null)?.blur?.();
    root?.setAttribute('inert', '');
    return () => root?.removeAttribute('inert');
  }, [blocked]);
  if (!blocked) return null;
  return createPortal(
    <div className="offline-overlay" role="alertdialog" aria-modal="true" aria-labelledby="offline-title" aria-describedby="offline-text">
      <div className="offline-box">
        <span className="spinner" aria-hidden="true" />
        <h2 id="offline-title">{online ? 'Connection lost' : 'You are offline'}</h2>
        <p className="offline-wait">Waiting to reconnect…</p>
        <p id="offline-text">
          The family tree can&rsquo;t be changed until the connection is back. Anything you&rsquo;d already changed is kept and
          will be saved as soon as you&rsquo;re reconnected — please keep this page open.
        </p>
      </div>
    </div>,
    document.body,
  );
}

/** A card as JSON, leaving out where it sits on the board (moving a new card doesn't count as filling it in). */
function withoutPosition(p: Person): string {
  const { position: _position, ...rest } = p;
  return JSON.stringify(rest);
}
