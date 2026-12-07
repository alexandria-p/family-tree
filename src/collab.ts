import { useCallback, useEffect, useRef, useState } from 'react';
import type { BinItem, ChatMessage, Person, Relationship, SectionTemplate, Tree } from './types';
import { uid } from './model';
import { supabase } from './supabase';

/**
 * Real-time collaboration layer: who's here, their cursor / open card / field, and live edits.
 *
 * Live site: a private Supabase Realtime channel per tree (`tree:<id>`); only members of the tree may join
 * (policies on realtime.messages, supabase/migrations/0002_realtime.sql). Edits are sent as small "ops" the
 * moment they happen and saved to the database by the person who made them (autosave, src/App.tsx).
 * Local demo (development / screenshots only): the browser's BroadcastChannel, between tabs of one browser.
 */

export interface Me {
  id: string;
  name: string;
  color: string;
  /** Optional custom initials (otherwise derived from name). */
  initials?: string;
  /** Signed-in account id (Supabase), when sign-in is enabled. `id` stays per-tab. */
  userId?: string;
}

export interface PresenceState {
  /** Cursor position in canvas (flow) coordinates, null when off-canvas. */
  cursor: { x: number; y: number } | null;
  /** Person whose detail panel this user has open. */
  openPersonId: string | null;
  /** Field key (see data-field attributes) this user is editing. */
  field: string | null;
}

export interface Peer extends Me, PresenceState {
  lastSeen: number;
}

export type Op =
  | { type: 'person'; person: Person }
  | { type: 'person-delete'; id: string }
  /** Relationships added/changed (`upsert`) or removed (by id). */
  | { type: 'rels'; upsert: Relationship[]; remove: string[] }
  /** Local demo: the whole tree (a newcomer catching up, or an import). */
  | { type: 'tree'; tree: Tree }
  /** Live site: the whole tree was replaced (import / restore) and saved — load it again from the database. */
  | { type: 'reload' }
  /** Several people changed at once plus the board's section templates (template save/update). */
  | { type: 'bulk'; people: Person[]; templates: SectionTemplate[] }
  /** Recycle bin items added (`upsert`) or taken out (restored / deleted for good). */
  | { type: 'bin'; upsert: BinItem[]; remove: string[] }
  /** Chat messages / card comments sent or edited (`upsert`) or deleted (already saved by the sender). */
  | { type: 'chat'; upsert: ChatMessage[]; remove: string[] };

type Message =
  | { kind: 'presence'; from: Me; state: PresenceState }
  | { kind: 'leave'; from: Me }
  | { kind: 'hello'; from: Me }
  | { kind: 'op'; from: Me; op: Op; to?: string }
  /** Sent by the restore script (scripts/ops/restore.mjs) after it put the tree back from a backup. */
  | { kind: 'restored'; from: { id: string }; backupFrom?: string };

export type LinkStatus = 'connecting' | 'live' | 'offline';

interface Transport {
  /** false if the message couldn't be sent (not connected). */
  send(m: Message): boolean;
  onMessage(cb: (m: Message) => void): void;
  close(): void;
}

/** Local demo only: tabs of the same browser. */
function createLocalTransport(onStatus: (s: LinkStatus, first: boolean) => void): Transport {
  const ch = new BroadcastChannel('family-tree:default');
  queueMicrotask(() => onStatus('live', true));
  return {
    send: (m) => (ch.postMessage(m), true),
    onMessage: (cb) => {
      ch.onmessage = (e) => cb(e.data as Message);
    },
    close: () => ch.close(),
  };
}

/** Live site: the tree's private Supabase Realtime channel. Reconnects by itself after a dropped connection. */
function createSupabaseTransport(treeId: string, onStatus: (s: LinkStatus, first: boolean) => void): Transport {
  const sb = supabase!;
  let cb: ((m: Message) => void) | null = null;
  let live = false;
  let everLive = false;
  let closed = false;
  const ch = sb.channel(`tree:${treeId}`, { config: { private: true, broadcast: { self: false } } });
  ch.on('broadcast', { event: 'm' }, ({ payload }) => cb?.(payload as Message));
  void Promise.resolve(sb.realtime.setAuth())
    .catch(() => {})
    .then(() => {
      if (closed) return;
      ch.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          live = true;
          onStatus('live', !everLive);
          everLive = true;
        } else if (!closed) {
          live = false;
          onStatus('offline', false);
        }
      });
    });
  return {
    send(m) {
      if (!live) return false;
      void ch.send({ type: 'broadcast', event: 'm', payload: m });
      return true;
    },
    onMessage: (c) => void (cb = c),
    close() {
      closed = true;
      live = false;
      void sb.removeChannel(ch);
    },
  };
}

// ---------- identity ----------

/** Colour choices for collaborators (all dark enough for white initials). */
export const PEER_COLOR_NAMES: Record<string, string> = {
  '#9775fa': 'Lilac',
  '#7048e8': 'Purple',
  '#ae3ec9': 'Grape',
  '#d6336c': 'Pink',
  '#e03131': 'Red',
  '#e8590c': 'Orange',
  '#e67700': 'Amber',
  '#66a80f': 'Lime green',
  '#2f9e44': 'Green',
  '#087f5b': 'Forest green',
  '#0c8599': 'Teal',
  '#1c7ed6': 'Blue',
  '#364fc7': 'Navy',
  '#845422': 'Brown',
  '#495057': 'Slate grey',
};
export const PEER_COLORS = Object.keys(PEER_COLOR_NAMES);

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** Identity is per-tab in the mockup (sessionStorage) so two tabs act as two people. */
export function loadMe(): Me | null {
  const raw = sessionStorage.getItem('ft-me') ?? localStorage.getItem('ft-me');
  if (!raw) return null;
  const me = JSON.parse(raw) as Me;
  // new tab: same name but a fresh session id so tabs are distinct peers
  if (!sessionStorage.getItem('ft-me')) {
    me.id = uid();
    sessionStorage.setItem('ft-me', JSON.stringify(me));
  }
  return me;
}

export function userInitials(u: { name: string; initials?: string }): string {
  return (u.initials?.trim() || initials(u.name)).slice(0, 3).toUpperCase();
}

/** Save display preferences in the browser. Keeps the tab's peer id if it already has one. */
export function saveMe(prefs: { name: string; color: string; initials?: string }, existing?: Me | null): Me {
  const me: Me = {
    id: existing?.id ?? uid(),
    name: prefs.name.trim(),
    color: prefs.color,
    initials: prefs.initials?.trim().slice(0, 3).toUpperCase() || undefined,
    userId: existing?.userId,
  };
  sessionStorage.setItem('ft-me', JSON.stringify(me));
  if (!me.userId) localStorage.setItem('ft-me', JSON.stringify(me)); // signed in: the profile lives in Supabase
  return me;
}

// ---------- hook ----------

const STALE_MS = 7000;
const HEARTBEAT_MS = 2500;

export interface CollabOptions {
  /** The shared tree's id (live site). Without it: local demo between tabs of this browser. */
  treeId?: string;
  /** Runs each time the connection is (re)established, before saying hello. `reconnect` is false the first time. */
  onConnected?: (reconnect: boolean) => Promise<void> | void;
  /** Live site: ops a newcomer needs from us — our edits that aren't saved to the database yet. */
  unsavedOps?: () => Op[];
  /** The tree was just restored from a backup (what's in memory is out of date). */
  onRestored?: (backupFrom?: string) => void;
}

export function useCollab(me: Me | null, onOp: (op: Op) => void, getSnapshot: () => Tree | null, opts: CollabOptions = {}) {
  const [peers, setPeers] = useState<Record<string, Peer>>({});
  const [status, setStatus] = useState<LinkStatus>('connecting');
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const treeId = opts.treeId;
  // fewer cursor messages on the live site (the free Realtime plan counts messages)
  const cursorMs = treeId ? 100 : 40;
  const transport = useRef<Transport | null>(null);
  const state = useRef<PresenceState>({ cursor: null, openPersonId: null, field: null });
  const onOpRef = useRef(onOp);
  onOpRef.current = onOp;
  const snapRef = useRef(getSnapshot);
  snapRef.current = getSnapshot;
  const throttle = useRef<number | null>(null);
  // Keep the latest profile (name/colour/initials) without reconnecting when it changes
  const meRef = useRef(me);
  meRef.current = me;
  const meId = me?.id;

  const sendPresence = useCallback(() => {
    if (!meRef.current || !transport.current) return;
    transport.current.send({ kind: 'presence', from: meRef.current, state: state.current });
  }, []);

  // Re-announce when the profile changes
  useEffect(() => {
    sendPresence();
  }, [me?.name, me?.color, me?.initials, sendPresence]);

  useEffect(() => {
    if (!meId) return;
    const self = () => meRef.current!;
    const announce = () => {
      t.send({ kind: 'hello', from: self() });
      t.send({ kind: 'presence', from: self(), state: state.current });
    };
    let alive = true;
    const onStatus = (s: LinkStatus, first: boolean) => {
      if (!alive) return;
      setStatus(s);
      if (s !== 'live') return;
      void Promise.resolve(optsRef.current.onConnected?.(!first))
        .catch((e) => console.error(e))
        .then(() => alive && announce());
    };
    const t = treeId ? createSupabaseTransport(treeId, onStatus) : createLocalTransport(onStatus);
    transport.current = t;
    t.onMessage((m) => {
      if (m.from.id === meId) return;
      if (m.kind === 'restored') {
        optsRef.current.onRestored?.(m.backupFrom);
      } else if (m.kind === 'presence') {
        setPeers((ps) => ({ ...ps, [m.from.id]: { ...m.from, ...m.state, lastSeen: Date.now() } }));
      } else if (m.kind === 'leave') {
        setPeers((ps) => {
          const { [m.from.id]: _gone, ...rest } = ps;
          return rest;
        });
      } else if (m.kind === 'hello') {
        t.send({ kind: 'presence', from: self(), state: state.current });
        if (treeId) {
          // live site: the newcomer loaded the database; send only what we haven't saved yet
          for (const op of optsRef.current.unsavedOps?.() ?? []) t.send({ kind: 'op', from: self(), to: m.from.id, op });
        } else {
          // local demo: bring the newcomer up to date with the latest (possibly unsaved) tree
          const snap = snapRef.current();
          if (snap) t.send({ kind: 'op', from: self(), to: m.from.id, op: { type: 'tree', tree: snap } });
        }
      } else if (m.kind === 'op') {
        if (m.to && m.to !== meId) return;
        onOpRef.current(m.op);
      }
    });
    const beat = window.setInterval(() => {
      t.send({ kind: 'presence', from: self(), state: state.current });
      setPeers((ps) => {
        const now = Date.now();
        const live = Object.fromEntries(Object.entries(ps).filter(([, p]) => now - p.lastSeen < STALE_MS));
        return Object.keys(live).length === Object.keys(ps).length ? ps : live;
      });
    }, HEARTBEAT_MS);
    const leave = () => t.send({ kind: 'leave', from: self() });
    window.addEventListener('pagehide', leave);
    return () => {
      alive = false;
      leave();
      window.removeEventListener('pagehide', leave);
      window.clearInterval(beat);
      t.close();
      transport.current = null;
    };
  }, [meId, treeId]);

  /** Merge into this user's presence and broadcast (cursor moves are throttled). */
  const updatePresence = useCallback(
    (patch: Partial<PresenceState>) => {
      state.current = { ...state.current, ...patch };
      const onlyCursor = Object.keys(patch).length === 1 && 'cursor' in patch;
      if (!onlyCursor) return sendPresence();
      if (throttle.current) return;
      throttle.current = window.setTimeout(() => {
        throttle.current = null;
        sendPresence();
      }, cursorMs);
    },
    [sendPresence, cursorMs],
  );

  /** Send an edit to everyone. Returns false if not connected (the caller re-sends it on reconnect). */
  const sendOp = useCallback((op: Op): boolean => {
    if (!meRef.current || !transport.current) return false;
    return transport.current.send({ kind: 'op', from: meRef.current, op });
  }, []);

  return { peers: Object.values(peers), status, updatePresence, sendOp };
}
