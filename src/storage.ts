import { createStore, del, entries, get, set } from 'idb-keyval';
import { useEffect, useState } from 'react';
import type { Tree } from './types';
import { binFileIds } from './bin';

/**
 * Storage backend. The live site uses the shared tree in Supabase (src/cloud.ts): the tree is loaded and
 * saved there by App, and `storage` is switched to the Supabase file bucket with useCloudFiles().
 * The browser's IndexedDB is used only for the local demo (development / tutorial screenshots), for the
 * automatic local backups below, and to find cards saved in this browser before the tree was shared.
 */
export interface StorageAdapter {
  loadTree(): Promise<Tree | null>;
  saveTree(tree: Tree): Promise<void>;
  putFile(id: string, blob: Blob): Promise<void>;
  getFile(id: string): Promise<Blob | undefined>;
  deleteFile(id: string): Promise<void>;
  /** Bytes used by stored files (all of them, against the plan's quota), or null if unknown. */
  usage?(): Promise<number | null>;
}

const store = createStore('family-tree', 'kv');

export const localStorageAdapter: StorageAdapter = {
  async loadTree() {
    return ((await get('tree', store)) as Tree | undefined) ?? null;
  },
  async saveTree(tree) {
    await set('tree', tree, store);
  },
  async putFile(id, blob) {
    await set(`file:${id}`, blob, store);
  },
  async getFile(id) {
    return (await get(`file:${id}`, store)) as Blob | undefined;
  },
  async deleteFile(id) {
    await del(`file:${id}`, store);
  },
  async usage() {
    let n = 0;
    for (const [k, v] of await entries(store)) if (String(k).startsWith('file:') && v instanceof Blob) n += v.size;
    return n;
  },
};

let active: StorageAdapter = localStorageAdapter;

/** Called after a file is deleted (e.g. to update how much storage is used). */
const filesChanged = new Set<() => void>();
export const onFilesChanged = (l: () => void) => void filesChanged.add(l);

/** The current backend. Files are read and written through this (local demo: IndexedDB; live site: Supabase bucket). */
export const storage: StorageAdapter = {
  loadTree: () => active.loadTree(),
  saveTree: (t) => active.saveTree(t),
  putFile: (id, b) => active.putFile(id, b),
  getFile: (id) => active.getFile(id),
  usage: () => active.usage?.() ?? Promise.resolve(null),
  async deleteFile(id) {
    await active.deleteFile(id);
    filesChanged.forEach((l) => l());
    const url = urlCache.get(id);
    if (url) URL.revokeObjectURL(url);
    urlCache.delete(id);
  },
};

/** Store files in the shared tree's bucket. The tree itself is never saved to the browser in this mode. */
export function setCloudFiles(files: Pick<StorageAdapter, 'putFile' | 'getFile' | 'deleteFile' | 'usage'>) {
  const refuse = async () => {
    throw new Error('The shared tree is saved to the database, not this browser.');
  };
  active = { loadTree: refuse, saveTree: refuse, ...files };
}

/** Delete every stored file of a document (the original and its display copy). */
export async function deleteDocFiles(d: { fileId?: string; thumbId?: string } | undefined | null) {
  if (!d) return;
  await Promise.all([d.fileId, d.thumbId].filter((x): x is string => !!x).map((id) => storage.deleteFile(id)));
}

// ---------- files removed by a change that can still be undone ----------

/**
 * Files of documents removed (or replaced) by a saved change aren't deleted straight away: they're noted here
 * (in this browser) and deleted once the change can no longer be undone, unless something uses them again
 * (e.g. the removal was undone). See flushRetiredFiles, run by App.
 */
const RETIRED_KEY = 'ft-retired-files';
type Retired = { id: string; at: number };
const readRetired = (): Retired[] => {
  try {
    return JSON.parse(localStorage.getItem(RETIRED_KEY) ?? '[]') as Retired[];
  } catch {
    return [];
  }
};

export function retireFileIds(ids: string[]) {
  if (!ids.length) return;
  const at = Date.now();
  localStorage.setItem(RETIRED_KEY, JSON.stringify([...readRetired().filter((r) => !ids.includes(r.id)), ...ids.map((id) => ({ id, at }))]));
}

/** A saved document's files (original and display copy), deleted once the removal can't be undone. */
export const retireDocFiles = (d: { fileId?: string; thumbId?: string } | undefined | null) =>
  retireFileIds([d?.fileId, d?.thumbId].filter((x): x is string => !!x));

/** Delete retired files older than `minAgeMs` that nothing uses; forget any that are used again. */
export async function flushRetiredFiles(isUsed: (id: string) => boolean, minAgeMs: number) {
  const keep: Retired[] = [];
  for (const r of readRetired()) {
    if (isUsed(r.id)) continue;
    if (Date.now() - r.at < minAgeMs) keep.push(r);
    else await storage.deleteFile(r.id).catch(() => keep.push(r));
  }
  localStorage.setItem(RETIRED_KEY, JSON.stringify(keep));
}

// ---------- object URL cache for displaying stored files ----------

const urlCache = new Map<string, string>();
const pending = new Map<string, Promise<string | undefined>>();

export function fileUrl(id: string): Promise<string | undefined> {
  const cached = urlCache.get(id);
  if (cached) return Promise.resolve(cached);
  let p = pending.get(id);
  if (!p) {
    p = storage.getFile(id).then((blob) => {
      pending.delete(id);
      if (!blob) return undefined;
      const url = URL.createObjectURL(blob);
      urlCache.set(id, url);
      return url;
    });
    pending.set(id, p);
  }
  return p;
}

export function useFileUrl(id: string | undefined): string | undefined {
  const [url, setUrl] = useState<string | undefined>(id ? urlCache.get(id) : undefined);
  useEffect(() => {
    let alive = true;
    if (!id) {
      setUrl(undefined);
      return;
    }
    fileUrl(id).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [id]);
  return url;
}

// ---------- export / import (single JSON file, files embedded as data URLs) ----------

interface ExportFile {
  format: 'family-tree-export';
  exportedAt: string;
  tree: Tree;
  files: Record<string, string>;
}

const blobToDataUrl = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = rej;
    r.readAsDataURL(b);
  });

/** `from`: where to read files (default: the current backend). */
export async function exportTree(tree: Tree, from: Pick<StorageAdapter, 'getFile'> = storage): Promise<Blob> {
  const files: Record<string, string> = {};
  // every file on a card, and those kept for things in the recycle bin
  const ids = [...Object.values(tree.people).flatMap((p) => p.documents.flatMap((d) => [d.fileId, d.thumbId])), ...binFileIds(tree.bin)];
  for (const id of ids) {
    if (!id || files[id]) continue;
    const blob = await from.getFile(id);
    if (blob) files[id] = await blobToDataUrl(blob);
  }
  const data: ExportFile = { format: 'family-tree-export', exportedAt: new Date().toISOString(), tree, files };
  return new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
}

export async function importTree(file: Blob): Promise<Tree> {
  const data = JSON.parse(await file.text()) as ExportFile;
  if (data.format !== 'family-tree-export' || !data.tree?.people) throw new Error('Not a family tree export file');
  for (const [id, dataUrl] of Object.entries(data.files ?? {})) {
    const blob = await (await fetch(dataUrl)).blob();
    await storage.putFile(id, blob);
  }
  return data.tree;
}

// ---------- automatic local backups (e.g. before a template change is applied) ----------

export interface BackupInfo {
  id: string;
  at: string;
  reason: string;
  size: number;
}

const MAX_BACKUPS = 15;

/** Snapshot the whole board (tree JSON + every stored file) before a risky change. Keeps the latest 15. */
export async function backupNow(tree: Tree, reason: string): Promise<BackupInfo> {
  const blob = await exportTree(tree);
  const info: BackupInfo = { id: crypto.randomUUID(), at: new Date().toISOString(), reason, size: blob.size };
  await set(`backup:${info.id}`, blob, store);
  const list = [info, ...(await listBackups())];
  for (const old of list.slice(MAX_BACKUPS)) await del(`backup:${old.id}`, store);
  await set('backups', list.slice(0, MAX_BACKUPS), store);
  return info;
}

export async function listBackups(): Promise<BackupInfo[]> {
  return ((await get('backups', store)) as BackupInfo[] | undefined) ?? [];
}

export async function getBackup(id: string): Promise<Blob | undefined> {
  return (await get(`backup:${id}`, store)) as Blob | undefined;
}
