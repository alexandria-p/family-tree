import { useState } from 'react';
import { BIN_DAYS, BIN_ICONS, inBinPeriod } from '../bin';
import { isImage, viewFileId } from '../model';
import { useFileUrl } from '../storage';
import type { BinItem, BinKind, DocItem } from '../types';
import { confirmAction } from './ConfirmDialog';
import { Portal } from './TemplatesDialog';

const FILTERS: { label: string; kinds: BinKind[] | null }[] = [
  { label: 'Everything', kinds: null },
  { label: 'Cards', kinds: ['card'] },
  { label: 'Sections & fields', kinds: ['section', 'field'] },
  { label: 'Files', kinds: ['document'] },
  { label: 'Other', kinds: ['job', 'relationship', 'template'] },
];

const DAY = 24 * 3600 * 1000;
export function ago(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

/** Local time to the second, e.g. "14:32:05". */
export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Local date and time to the second, e.g. "7 Dec 2026, 14:32:05" (date left out for today). */
export function when(ms: number): string {
  const d = new Date(ms);
  const today = d.toDateString() === new Date().toDateString();
  return today ? `today ${clock(ms)}` : `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}, ${clock(ms)}`;
}

function Thumb({ item }: { item: BinItem }) {
  const doc = item.kind === 'document' ? (item.item as DocItem) : null;
  const url = useFileUrl(doc && isImage(doc.mime) ? viewFileId(doc) : undefined);
  return url ? <img className="bin-thumb" src={url} alt="" /> : <span className="bin-icon">{BIN_ICONS[item.kind]}</span>;
}

/** Advanced → Recycle bin: everything removed from the tree in the last BIN_DAYS days, newest first. */
export function RecycleBinDialog({
  bin,
  onRestore,
  onDeleteForever,
  onClose,
}: {
  bin: BinItem[];
  onRestore: (id: string) => void;
  onDeleteForever: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState(0);
  const now = Date.now();
  const all = bin.filter((b) => inBinPeriod(b, now)).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  const kinds = FILTERS[filter].kinds;
  const shown = kinds ? all.filter((b) => kinds.includes(b.kind)) : all;

  const forever = async (items: BinItem[]) => {
    const one = items.length === 1;
    const ok = await confirmAction({
      title: one
        ? `Are you sure you want to delete ${items[0].label.replace(/^\w/, (c) => c.toLowerCase())} for good?`
        : `Are you sure you want to empty the recycle bin? (${items.length} item${items.length === 1 ? '' : 's'})`,
      message: `${one ? 'It' : 'They'} can't be put back from the recycle bin after this (only from a backup). Files are deleted too, unless they're still used on a card.`,
      confirmLabel: one ? 'Delete for good' : 'Empty the bin',
    });
    if (ok) onDeleteForever(items.map((b) => b.id));
  };

  return (
    <Portal>
      <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal recycle-bin" role="dialog" aria-labelledby="bin-title" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
          <h2 id="bin-title">♻️ Recycle bin</h2>
          <p className="muted small">
            Everything removed from the family tree in the last {BIN_DAYS} days, by anyone. "Put back" returns it to where it was.
          </p>
          <div className="bin-filters" role="tablist">
            {FILTERS.map((f, i) => {
              const n = f.kinds ? all.filter((b) => f.kinds!.includes(b.kind)).length : all.length;
              return (
                <button key={f.label} role="tab" aria-selected={i === filter} className={i === filter ? 'on' : ''} onClick={() => setFilter(i)}>
                  {f.label} {n > 0 && <span className="count">{n}</span>}
                </button>
              );
            })}
          </div>
          {shown.length > 0 && <div className="bin-order muted small">Most recently removed at the top ↓</div>}
          {shown.length === 0 ? (
            <p className="muted bin-empty">{all.length ? 'Nothing of this kind in the bin.' : 'The recycle bin is empty.'}</p>
          ) : (
            <ul className="bin-list">
              {shown.map((b) => {
                const left = Math.max(1, Math.ceil((Date.parse(b.deletedAt) + BIN_DAYS * DAY - now) / DAY));
                return (
                  <li key={b.id}>
                    <Thumb item={b} />
                    <div className="bin-what">
                      <strong>{b.label}</strong>
                      {b.from && <span className="muted"> · {b.from}</span>}
                      <div className="muted small">
                        Removed {when(Date.parse(b.deletedAt))} ({ago(now - Date.parse(b.deletedAt))})
                        {b.deletedBy ? ` by ${b.deletedBy}` : ''} · deleted for good in {left} day{left === 1 ? '' : 's'}
                      </div>
                    </div>
                    <div className="bin-actions">
                      <button className="primary" onClick={() => onRestore(b.id)}>
                        Put back
                      </button>
                      <button className="danger-link" onClick={() => forever([b])} title="Delete for good" aria-label={`Delete ${b.label} for good`}>
                        🗑
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="modal-actions">
            {all.length > 0 && (
              <button className="danger" onClick={() => forever(all)}>
                Empty the bin
              </button>
            )}
            <span style={{ flex: 1 }} />
            <button onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </Portal>
  );
}
