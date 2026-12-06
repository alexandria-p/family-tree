import { STORAGE_QUOTA_BYTES } from './limits';
import { onFilesChanged, storage } from './storage';

/**
 * How much of the plan's file storage is used: read from the storage backend when the app starts, after
 * uploads and deletions, and every 10 minutes (others upload too). `used` is null until known (or if the
 * backend can't tell).
 */
export interface StorageUsage {
  used: number | null;
  quota: number;
}

let state: StorageUsage = { used: null, quota: STORAGE_QUOTA_BYTES };
const listeners = new Set<() => void>();
const emit = (s: StorageUsage) => {
  state = s;
  listeners.forEach((l) => l());
};

export const storageUsage = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  get: () => state,
};

let timer: ReturnType<typeof setTimeout> | undefined;
let running: Promise<void> | null = null;

/** Ask the backend again (soon, so several uploads or deletions only ask once). */
export function refreshStorageUsage(delay = 1500) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    running ??= storage
      .usage?.()
      .then((used) => emit({ ...state, used }))
      .catch(() => {})
      .finally(() => (running = null)) ?? null;
  }, delay);
}

/** Count bytes just uploaded straight away, before the backend is asked again. */
export function addStorageUsage(bytes: number) {
  if (state.used != null) emit({ ...state, used: state.used + bytes });
  refreshStorageUsage();
}

/** Would `bytes` more go over the quota? (False if usage isn't known: the upload is then just tried.) */
export const wouldOverfill = (bytes: number) => state.used != null && state.used + bytes > state.quota;

onFilesChanged(() => refreshStorageUsage());
