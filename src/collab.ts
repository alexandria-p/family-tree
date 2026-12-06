import { useCallback, useEffect, useRef, useState } from 'react';
import type { Person, Relationship, SectionTemplate, Tree } from './types';
import { uid } from './model';

/**
 * Real-time collaboration layer.
 *
 * MOCKUP: uses the browser's BroadcastChannel, so it syncs between tabs/windows
 * of the same browser only. Open the app in two tabs to see it working.
 *
 * PRODUCTION: swap `createTransport` for a hosted realtime service
 * (e.g. Supabase Realtime channels, Liveblocks, or a Yjs websocket provider).
 * The message shapes below map directly onto "presence" + "broadcast" features.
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
  | { type: 'relationships'; relationships: Relationship[] }
  | { type: 'tree'; tree: Tree }
  /** Several people changed at once plus the board's section templates (template save/update). */
  | { type: 'bulk'; people: Person[]; templates: SectionTemplate[] };

type Message =
  | { kind: 'presence'; from: Me; state: PresenceState }
  | { kind: 'leave'; from: Me }
  | { kind: 'hello'; from: Me }
  | { kind: 'op'; from: Me; op: Op; to?: string };

interface Transport {
  send(m: Message): void;
  onMessage(cb: (m: Message) => void): void;
  close(): void;
}

function createTransport(room: string): Transport {
  const ch = new BroadcastChannel(`family-tree:${room}`);
  return {
    send: (m) => ch.postMessage(m),
    onMessage: (cb) => {
      ch.onmessage = (e) => cb(e.data as Message);
    },
    close: () => ch.close(),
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

export function useCollab(me: Me | null, onOp: (op: Op) => void, getSnapshot: () => Tree | null) {
  const [peers, setPeers] = useState<Record<string, Peer>>({});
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
    const t = createTransport('default');
    transport.current = t;
    t.onMessage((m) => {
      if (m.from.id === meId) return;
      if (m.kind === 'presence') {
        setPeers((ps) => ({ ...ps, [m.from.id]: { ...m.from, ...m.state, lastSeen: Date.now() } }));
      } else if (m.kind === 'leave') {
        setPeers((ps) => {
          const { [m.from.id]: _gone, ...rest } = ps;
          return rest;
        });
      } else if (m.kind === 'hello') {
        t.send({ kind: 'presence', from: self(), state: state.current });
        // bring the newcomer up to date with the latest (possibly unsaved) tree
        const snap = snapRef.current();
        if (snap) t.send({ kind: 'op', from: self(), to: m.from.id, op: { type: 'tree', tree: snap } });
      } else if (m.kind === 'op') {
        if (m.to && m.to !== meId) return;
        onOpRef.current(m.op);
      }
    });
    t.send({ kind: 'hello', from: self() });
    t.send({ kind: 'presence', from: self(), state: state.current });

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
      leave();
      window.removeEventListener('pagehide', leave);
      window.clearInterval(beat);
      t.close();
      transport.current = null;
    };
  }, [meId]);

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
      }, 40);
    },
    [sendPresence],
  );

  const sendOp = useCallback(
    (op: Op) => {
      if (meRef.current) transport.current?.send({ kind: 'op', from: meRef.current, op });
    },
    [],
  );

  return { peers: Object.values(peers), updatePresence, sendOp };
}
