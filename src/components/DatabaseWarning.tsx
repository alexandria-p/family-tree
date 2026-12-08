import { useEffect, useState } from 'react';
import { DB_QUOTA_BYTES, STORAGE_WARN_AT, sizeLabel } from '../limits';
import { supabase } from '../supabase';
import { tellUser } from './ConfirmDialog';

const gb = (b: number) => (b >= 1024 ** 3 ? `${+(b / 1024 ** 3).toFixed(1)} GB` : sizeLabel(b));

/**
 * Shown next to the storage warning once the database (cards, lines, chat, change history) is nearly full:
 * 80% of the plan's size, red when full. Asked when the app starts and every 10 minutes (migration 0010).
 * Not shown in the browser-only demo.
 */
export function DatabaseWarning() {
  const [used, setUsed] = useState<number | null>(null);
  useEffect(() => {
    if (!supabase) return;
    const db = supabase;
    const ask = () =>
      void db.rpc('database_used').then(
        ({ data, error }) => setUsed(error || data == null ? null : Number(data)),
        () => {},
      );
    ask();
    const t = setInterval(ask, 10 * 60 * 1000);
    return () => clearInterval(t);
  }, []);
  const quota = DB_QUOTA_BYTES;
  if (used == null || used < quota * STORAGE_WARN_AT) return null;
  const full = used >= quota;
  const pct = Math.min(100, Math.round((used / quota) * 100));
  const detail = `${gb(used)} of ${gb(quota)} used`;
  return (
    <button
      className={'storage-warning database-warning' + (full ? ' full' : '')}
      title={detail}
      onClick={() =>
        tellUser(
          full ? 'The database is full' : 'The database is nearly full',
          `${detail} (${pct}%). The database holds the cards, lines, chat messages and change history (photos and files are counted separately).\n\n` +
            (full ? 'Changes may stop saving until space is freed. ' : 'When it is full, changes may stop saving. ') +
            "Ask the tree's owner to tidy up (for example empty the recycle bin) or move to a bigger database plan. Everything already in the tree is safe.",
        )
      }
    >
      <span aria-hidden="true">{full ? '⛔' : '⚠'}</span> <span>{full ? 'Database is full' : `Database ${pct}% full`}</span>
    </button>
  );
}
