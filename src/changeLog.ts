import { useEffect, useState, useSyncExternalStore } from 'react';
import { supabase } from './supabase';
import type { ChangeLine } from './undo';

/**
 * Change history, kept for good (table `change_log`, migration 0009): one row per undo step, for everyone in
 * the tree. Our own steps are queued and written a few seconds later (a step that's still growing — typing in
 * one box — is updated in place); an undone step is taken back out. The local demo keeps it in memory.
 */
export interface LogRow {
  id: string;
  authorId?: string;
  authorName: string;
  /** When the step was (last) made. */
  at: number;
  label: string;
  cardIds: string[];
  details: ChangeLine[];
}

const PAGE = 100;
const DETAIL_LINES = 60;
const VALUE_CHARS = 300;
const FLUSH_MS = 3000;

let treeId: string | null = null;
let myId: string | undefined;
/** Waiting to be written (newest version of each step). */
const pending = new Map<string, LogRow>();
/** Undone: to be deleted (if it was written) or dropped from `pending`. */
const removed = new Set<string>();
/** Local demo: the whole log. */
const memory: LogRow[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
/** `local`: our queued steps changed (redraw); `saved`: the database changed (load again). */
let local = 0;
let saved = 0;
const listeners = new Set<() => void>();
const changed = (what: 'local' | 'saved' = 'local') => {
  if (what === 'saved') saved++;
  else local++;
  listeners.forEach((l) => l());
};

export function startChangeLog(tree: string | null, userId: string | undefined) {
  treeId = tree;
  myId = userId;
}

const clip = (s: string) => (s.length > VALUE_CHARS ? s.slice(0, VALUE_CHARS - 1) + '…' : s);

/** Our own step (new, grown, or redone). */
export function logStep(row: LogRow) {
  const r = { ...row, authorId: myId, details: row.details.slice(0, DETAIL_LINES).map((l) => ({ where: l.where, before: clip(l.before ?? ''), after: clip(l.after ?? '') })) };
  removed.delete(r.id);
  if (!supabase || !treeId) {
    const i = memory.findIndex((x) => x.id === r.id);
    if (i > -1) memory.splice(i, 1);
    memory.unshift(r);
    return changed('saved');
  }
  pending.set(r.id, r);
  schedule();
  changed();
}

/** One of our steps was undone: it leaves the history. */
export function unlogStep(id: string) {
  if (!supabase || !treeId) {
    const i = memory.findIndex((x) => x.id === id);
    if (i > -1) memory.splice(i, 1);
    return changed('saved');
  }
  pending.delete(id);
  removed.add(id);
  schedule();
  changed();
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => void flushChangeLog(), FLUSH_MS);
}

/** Write what's queued (also when the page is being left). */
export async function flushChangeLog() {
  clearTimeout(timer);
  if (!supabase || !treeId) return;
  const rows = [...pending.values()];
  const gone = [...removed];
  pending.clear();
  removed.clear();
  try {
    if (rows.length) {
      const { error } = await supabase.from('change_log').upsert(
        rows.map((r) => ({ tree_id: treeId, id: r.id, card_ids: r.cardIds, data: { label: r.label, authorName: r.authorName, details: r.details } })),
        { onConflict: 'tree_id,id' },
      );
      if (error) throw error;
    }
    if (gone.length) {
      const { error } = await supabase.from('change_log').delete().eq('tree_id', treeId).in('id', gone);
      if (error) throw error;
    }
    if (rows.length || gone.length) changed('saved');
  } catch {
    // try again shortly (offline, or the database didn't answer)
    for (const r of rows) if (!pending.has(r.id) && !removed.has(r.id)) pending.set(r.id, r);
    for (const id of gone) if (!pending.has(id)) removed.add(id);
    timer = setTimeout(() => void flushChangeLog(), FLUSH_MS * 5);
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => void flushChangeLog());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && void flushChangeLog());
}

type DbRow = { id: string; author_id: string; card_ids: string[]; updated_at: string; data: { label?: string; authorName?: string; details?: ChangeLine[] } };
const fromDb = (r: DbRow): LogRow => ({
  id: r.id,
  authorId: r.author_id,
  authorName: r.data.authorName ?? '',
  at: Date.parse(r.updated_at),
  label: r.data.label ?? 'Change',
  cardIds: r.card_ids ?? [],
  details: r.data.details ?? [],
});

/** Newest first: what's saved, with our queued steps on top and undone ones left out. */
function withLocal(rows: LogRow[], cardId?: string): LogRow[] {
  const mine = [...pending.values()].filter((r) => !cardId || r.cardIds.includes(cardId));
  const ids = new Set(mine.map((r) => r.id));
  return [...mine, ...rows.filter((r) => !ids.has(r.id) && !removed.has(r.id))].sort((a, b) => b.at - a.at);
}

async function fetchRows(opts: { cardId?: string; before?: number }): Promise<{ rows: LogRow[]; more: boolean }> {
  if (!supabase || !treeId) {
    const rows = memory.filter((r) => (!opts.cardId || r.cardIds.includes(opts.cardId)) && (!opts.before || r.at < opts.before));
    return { rows: rows.slice(0, PAGE), more: rows.length > PAGE };
  }
  let q = supabase.from('change_log').select('id, author_id, card_ids, updated_at, data').eq('tree_id', treeId);
  if (opts.cardId) q = q.contains('card_ids', [opts.cardId]);
  if (opts.before) q = q.lt('updated_at', new Date(opts.before).toISOString());
  const { data, error } = await q.order('updated_at', { ascending: false }).limit(PAGE + 1);
  if (error) throw error;
  const rows = (data as DbRow[]).map(fromDb);
  return { rows: rows.slice(0, PAGE), more: rows.length > PAGE };
}

/** The board's history (or one card's), loaded a page at a time; redrawn as our own steps come and go. */
export function useChangeLog(cardId?: string) {
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  };
  const v = useSyncExternalStore(subscribe, () => saved);
  useSyncExternalStore(subscribe, () => local); // redraw with our queued steps
  const [state, setState] = useState<{ rows: LogRow[]; more: boolean; loading: boolean; error: string }>({ rows: [], more: false, loading: true, error: '' });
  const [pages, setPages] = useState(1);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        let rows: LogRow[] = [];
        let more = false;
        for (let p = 0; p < pages; p++) {
          const r = await fetchRows({ cardId, before: rows.length ? rows[rows.length - 1].at : undefined });
          rows = [...rows, ...r.rows];
          more = r.more;
          if (!more) break;
        }
        if (alive) setState({ rows, more, loading: false, error: '' });
      } catch (e) {
        if (alive) setState((s) => ({ ...s, loading: false, error: `Couldn't load the history: ${(e as Error).message}` }));
      }
    })();
    return () => {
      alive = false;
    };
  }, [cardId, pages, v]);
  return { ...state, rows: withLocal(state.rows, cardId), loadMore: () => setPages((p) => p + 1) };
}
