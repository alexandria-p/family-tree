import { useEffect, useState } from 'react';
import { LimitedInput } from './Limited';
import { LIMIT } from '../limits';
import { createPortal } from 'react-dom';
import { useBoard } from '../context';
import { confirmAction } from './ConfirmDialog';
import { fieldTypeLabel, uid } from '../model';
import { backupNow, getBackup, importTree, listBackups, type BackupInfo } from '../storage';
import {
  commitTemplate,
  deleteTemplate,
  diffTemplate,
  isEmptyDiff,
  templatesOf,
  templateUses,
  type ApplyMode,
  type TemplateDiff,
} from '../templates';
import type { FieldType, SectionTemplate, Tree } from '../types';

const TYPES = Object.keys(fieldTypeLabel) as FieldType[];

export function Portal({ children }: { children: React.ReactNode }) {
  return createPortal(children, document.body);
}

function DiffList({ d }: { d: TemplateDiff }) {
  return (
    <ul className="tpl-diff">
      {d.title && (
        <li>
          Section title: <s>{d.title[0] || 'Untitled'}</s> → <b>{d.title[1] || 'Untitled'}</b>
        </li>
      )}
      {d.renamed.map(([a, b]) => (
        <li key={a + b}>
          Renamed: <s>{a}</s> → <b>{b}</b>
        </li>
      ))}
      {d.added.map((a) => (
        <li key={'+' + a}>
          Added: <b>{a}</b>
        </li>
      ))}
      {d.removed.map((r) => (
        <li key={'-' + r.label}>
          Removed: <s>{r.label}</s>
          {r.keptOn > 0 && (
            <span className="muted">
              {' '}
              — kept on {r.keptOn} card{r.keptOn === 1 ? '' : 's'} where it's filled in
            </span>
          )}
        </li>
      ))}
      {d.retyped.map((r) => (
        <li key={'t' + r}>
          Input type changed: <b>{r}</b> <span className="muted">(not changed on cards where the value wouldn't fit)</span>
        </li>
      ))}
      {d.reordered && (
        <li>
          Fields reordered: <b>{d.order.join(', ')}</b>
        </li>
      )}
    </ul>
  );
}

/**
 * Confirm a template change: shows what changes, asks whether to apply it to every card using the template
 * or only to sections added from now on, then backs up all data and applies it.
 */
export function ApplyTemplateDialog({
  prev,
  next,
  exceptSectionId,
  apply,
  onClose,
}: {
  prev: SectionTemplate;
  next: SectionTemplate;
  /** The section the change came from (not counted as an "other" use). */
  exceptSectionId?: string;
  apply: (t: Tree, mode: ApplyMode) => void;
  onClose: (done: boolean) => void;
}) {
  const { tree, updateBoard } = useBoard();
  const [mode, setMode] = useState<ApplyMode>('all');
  const [busy, setBusy] = useState(false);
  const d = diffTemplate(tree, prev, next, exceptSectionId);
  const others = templateUses(tree, prev.id).filter((u) => u.section.id !== exceptSectionId);
  const cards = new Set(others.map((u) => u.personId)).size;

  const go = async () => {
    setBusy(true);
    try {
      await backupNow(tree, `Before updating template "${prev.title || 'Untitled'}"`);
    } catch (e) {
      setBusy(false);
      if (!confirm(`Couldn't save a backup first (${e}). Update the template anyway?`)) return;
    }
    updateBoard((t) => apply(t, mode));
    onClose(true);
  };

  return (
    <Portal>
      <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose(false)}>
        <div className="modal narrow tpl-apply">
          <h2>Update template "{prev.title || 'Untitled'}"</h2>
          {isEmptyDiff(d) ? <p>No changes to the template's title or fields.</p> : <DiffList d={d} />}
          <div className="radio-list">
            <label>
              <input type="radio" checked={mode === 'all'} onChange={() => setMode('all')} />
              <span>
                <b>Update every card using this template</b>
                <span className="muted small">
                  {' '}
                  ({cards} other card{cards === 1 ? '' : 's'}). Renames, new fields and the field order apply everywhere; removed fields stay
                  where they're filled in. Nothing entered on a card is lost.
                </span>
              </span>
            </label>
            <label>
              <input type="radio" checked={mode === 'new'} onChange={() => setMode('new')} />
              <span>
                <b>Only for sections added from now on</b>
                <span className="muted small"> Cards already using it stay as they are.</span>
              </span>
            </label>
          </div>
          <p className="muted small">A backup of all data is saved first. Restore it from "Templates" → "Backups".</p>
          <div className="modal-actions">
            <button className="primary" disabled={busy} onClick={go}>
              {busy ? 'Backing up…' : 'Update template'}
            </button>
            <button disabled={busy} onClick={() => onClose(false)}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    </Portal>
  );
}

/** Toolbar "Templates": view, edit, create and delete section templates; see and restore backups. */
export function TemplatesDialog({ onClose }: { onClose: () => void }) {
  const { tree, updateBoard } = useBoard();
  const templates = templatesOf(tree);
  const [editing, setEditing] = useState<SectionTemplate | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [tab, setTab] = useState<'templates' | 'backups'>('templates');

  const startNew = () => {
    setIsNew(true);
    setEditing({ id: uid(), title: '', fields: [], updatedAt: new Date().toISOString() });
  };
  const save = () => {
    if (!editing) return;
    if (isNew) {
      updateBoard((t) => void (t.templates = [...templatesOf(t), { ...editing, title: editing.title.trim() }]));
      setEditing(null);
    } else setConfirming(true);
  };
  const prev = editing && templates.find((x) => x.id === editing.id);

  return (
    <Portal>
      <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal tpl-manager">
          <h2>Section templates</h2>
          <div className="attach-filter" role="tablist">
            <button className={tab === 'templates' ? 'on' : ''} onClick={() => setTab('templates')}>
              Templates <span className="n">{templates.length}</span>
            </button>
            <button className={tab === 'backups' ? 'on' : ''} onClick={() => setTab('backups')}>
              Backups
            </button>
          </div>

          {tab === 'backups' ? (
            <Backups onRestored={onClose} />
          ) : editing ? (
            <TemplateEditor tpl={editing} onChange={setEditing} />
          ) : (
            <>
              <p className="muted small">
                A template is a section title plus its fields and input types. Use one from "+ Add section" on any card. Save a
                card's section as a template with "Save as template" under that section.
              </p>
              {templates.length === 0 && <p className="muted">No templates yet.</p>}
              <ul className="tpl-list">
                {templates.map((t) => {
                  const uses = templateUses(tree, t.id);
                  const cards = new Set(uses.map((u) => u.personId)).size;
                  return (
                    <li key={t.id}>
                      <div className="tpl-info">
                        <b>{t.title || 'Untitled'}</b>
                        <span className="muted small">
                          {t.fields.map((f) => f.label || 'Untitled').join(', ') || 'No fields'}
                        </span>
                        <span className="muted small">
                          Used on {cards} card{cards === 1 ? '' : 's'}
                        </span>
                      </div>
                      <button
                        onClick={() => {
                          setIsNew(false);
                          setEditing(structuredClone(t));
                        }}
                      >
                        Edit
                      </button>
                      <button
                        className="link danger"
                        onClick={async () =>
                          (await confirmAction({
                            title: `Are you sure you want to delete the template "${t.title || 'Untitled'}"?`,
                            message: 'Cards using it keep their sections and fields; they just stop being linked to it. You can put the template back from Advanced → Recycle bin for 30 days.',
                            confirmLabel: 'Delete template',
                          })) && updateBoard((x) => deleteTemplate(x, t.id))
                        }
                      >
                        Delete
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          <div className="modal-actions">
            {tab === 'templates' && editing ? (
              <>
                <button className="primary" onClick={save}>
                  {isNew ? 'Create template' : 'Save changes…'}
                </button>
                <button onClick={() => setEditing(null)}>Cancel</button>
              </>
            ) : (
              <>
                {tab === 'templates' && (
                  <button className="add" onClick={startNew}>
                    + New template
                  </button>
                )}
                <span className="spacer" />
                <button onClick={onClose}>Close</button>
              </>
            )}
          </div>
        </div>
      </div>
      {confirming && editing && prev && (
        <ApplyTemplateDialog
          prev={prev}
          next={editing}
          apply={(t, mode) => commitTemplate(t, editing, mode)}
          onClose={(done) => {
            setConfirming(false);
            if (done) setEditing(null);
          }}
        />
      )}
    </Portal>
  );
}

function TemplateEditor({ tpl, onChange }: { tpl: SectionTemplate; onChange: (t: SectionTemplate) => void }) {
  const set = (fn: (t: SectionTemplate) => void) => {
    const c = structuredClone(tpl);
    fn(c);
    onChange(c);
  };
  return (
    <div className="tpl-editor">
      <div className="field">
        <label>Section title</label>
        <LimitedInput max={LIMIT.title} list="section-titles" value={tpl.title} onChange={(e) => set((t) => void (t.title = e.target.value))} />
      </div>
      <label className="muted small">Fields</label>
      {tpl.fields.length === 0 && <p className="muted small">No fields yet.</p>}
      {tpl.fields.map((f, i) => (
        <div key={f.id} className="tpl-field">
          <LimitedInput max={LIMIT.title}
            list="field-labels"
            aria-label="Field label"
            placeholder="Field label"
            value={f.label}
            onChange={(e) => set((t) => void (t.fields[i].label = e.target.value))}
          />
          <select aria-label="Input type" value={f.type} onChange={(e) => set((t) => void (t.fields[i].type = e.target.value as FieldType))}>
            {TYPES.map((ty) => (
              <option key={ty} value={ty}>
                {fieldTypeLabel[ty]}
              </option>
            ))}
          </select>
          <button
            className="small-btn"
            title="Move up"
            disabled={i === 0}
            onClick={() => set((t) => void ([t.fields[i - 1], t.fields[i]] = [t.fields[i], t.fields[i - 1]]))}
          >
            ↑
          </button>
          <button
            className="small-btn"
            title="Move down"
            disabled={i === tpl.fields.length - 1}
            onClick={() => set((t) => void ([t.fields[i + 1], t.fields[i]] = [t.fields[i], t.fields[i + 1]]))}
          >
            ↓
          </button>
          <button className="small-btn danger" title="Remove field" onClick={async () =>
              (await confirmAction({
                title: `Are you sure you want to remove the field "${f.label || 'Untitled field'}" from this template?`,
                message: 'Nothing changes on cards until you save the template.',
                confirmLabel: 'Remove field',
              })) && set((t) => void t.fields.splice(i, 1))
            }
          >
            ✕
          </button>
        </div>
      ))}
      <button className="add" onClick={() => set((t) => void t.fields.push({ id: uid(), label: '', type: 'text' }))}>
        + Add field
      </button>
    </div>
  );
}

function Backups({ onRestored }: { onRestored: () => void }) {
  const { replaceTree, tree } = useBoard();
  const [list, setList] = useState<BackupInfo[] | null>(null);
  useEffect(() => void listBackups().then(setList), []);

  const download = async (b: BackupInfo) => {
    const blob = await getBackup(b.id);
    if (!blob) return alert('This backup is no longer available.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `family-tree-backup-${b.at.slice(0, 19).replace(/[:T]/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const restore = async (b: BackupInfo) => {
    const ok = await confirmAction({
      title: 'Are you sure you want to restore this backup?',
      message: `The whole family tree goes back to how it was on ${new Date(b.at).toLocaleString()}, for everyone. Changes made since then are lost (a backup of the current tree is saved first).`,
      confirmLabel: 'Restore backup',
    });
    if (!ok) return;
    const blob = await getBackup(b.id);
    if (!blob) return alert('This backup is no longer available.');
    await backupNow(tree, 'Before restoring a backup');
    await replaceTree(await importTree(blob));
    onRestored();
  };

  return (
    <div>
      <p className="muted small">
        A full backup (all cards, templates and files) is saved in this browser automatically before any template update,
        import or restore you make. The latest 15 are kept. Download one to keep it safe elsewhere. (The whole shared tree is
        also backed up to Dropbox every night.)
      </p>
      {list && list.length === 0 && <p className="muted">No backups yet.</p>}
      <ul className="tpl-list">
        {list?.map((b) => (
          <li key={b.id}>
            <div className="tpl-info">
              <b>{new Date(b.at).toLocaleString()}</b>
              <span className="muted small">
                {b.reason} · {(b.size / 1024).toFixed(0)} KB
              </span>
            </div>
            <button onClick={() => download(b)}>Download</button>
            <button onClick={() => restore(b)}>Restore</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
