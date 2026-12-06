import { useEffect, useSyncExternalStore } from 'react';
import { STORAGE_WARN_AT, sizeLabel } from '../limits';
import { refreshStorageUsage, storageUsage } from '../storageUsage';
import { tellUser } from './ConfirmDialog';

const gb = (b: number) => (b >= 1024 ** 3 ? `${+(b / 1024 ** 3).toFixed(1)} GB` : sizeLabel(b));

/**
 * Shown in the toolbar once the family's file storage is nearly full (80% of the plan's quota), and in red
 * when it's full. Click for what that means and what to do.
 */
export function StorageWarning() {
  const { used, quota } = useSyncExternalStore(storageUsage.subscribe, storageUsage.get);
  useEffect(() => {
    refreshStorageUsage(0);
    const t = setInterval(() => refreshStorageUsage(0), 10 * 60 * 1000); // others upload too
    return () => clearInterval(t);
  }, []);
  if (used == null || used < quota * STORAGE_WARN_AT) return null;
  const full = used >= quota;
  const pct = Math.min(100, Math.round((used / quota) * 100));
  const detail = `${gb(used)} of ${gb(quota)} used`;
  return (
    <button
      className={'storage-warning' + (full ? ' full' : '')}
      title={detail}
      onClick={() =>
        tellUser(
          full ? 'File storage is full' : 'File storage is nearly full',
          `${detail} (${pct}%). This is the space for every photo and document in the family tree.\n\n` +
            (full ? 'New photos and files can\'t be uploaded until space is freed. ' : 'When it is full, new photos and files can\'t be uploaded. ') +
            'Remove photos or files you no longer need (removing them frees their space), or ask the tree\'s owner to move to a bigger storage plan. Everything already in the tree is safe.',
        )
      }
    >
      <span aria-hidden="true">{full ? '⛔' : '⚠'}</span> <span>{full ? "File storage is full" : `File storage ${pct}% full`}</span>
    </button>
  );
}
