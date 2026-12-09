import { useEffect, useRef, useState, type FocusEvent } from 'react';
import { CardHistoryPage } from './ChangeHistory';
import { LimitedInput, LimitedTextarea } from './Limited';
import { CARD_WARN_BYTES, LIMIT, MAX_FILE_MB, cardBytes, fileTooBig, sizeLabel } from '../limits';
import { useBoard } from '../context';
import { getPrefs, usePrefs } from '../prefs';
import {
  displayName,
  formatDate,
  immediateFamily,
  isImage,
  lifespan,
  parentLinks,
  unionDates,
  unionsOf,
  otherSide,
  uid,
  attachmentUses,
  attachmentFieldUses,
  personDocs,
  docLinkedFrom,
  linkDoc,
  dropDocs,
  type ShownDoc,
  docSections,
  setDocSections,
  renameDocSection,
  dropDocSection,
  fieldTypeLabel,
  DOC_ICONS,
  docIcon,
  viewFileId,
  hasDate,
} from '../model';
import { isLiving, mayAddFiles, LIVING_NO_FILES, LIVING_WARN } from '../living';
import { makeDisplayCopy, stripMetadata } from '../images';
import { addStorageUsage, wouldOverfill } from '../storageUsage';
import { UploadError } from '../cloud';
import { deleteDocFiles, retireDocFiles, storage, useFileUrl } from '../storage';
import { fieldInUse, findTemplate, retypeField, proposedFromSection, saveAsTemplate, sectionFromTemplate, templatesOf, updateTemplateFromSection } from '../templates';
import { ApplyTemplateDialog } from './TemplatesDialog';
import { confirmAction, tellUser } from './ConfirmDialog';
import type { CustomSection, DocItem, FieldType, Gender, Job, Person, SectionField } from '../types';
import { AdvancedMenu } from './AdvancedMenu';
import { EyeIcon } from './Icons';
import { DocPreview } from './DocPreview';
import { CardReadView } from './CardReadView';
import { CardComments } from './ChatPanel';
import { FuzzyDateInput } from './FuzzyDateInput';
import { Avatar, PanelPersonContext, PField } from './Presence';

/** File types that may be shown/opened directly. Anything else (HTML, SVG, scripts…) is stored as a plain download. */
const SAFE_MIME = /^(image\/(jpeg|png|webp|gif|heic|heif|bmp)|application\/pdf|text\/plain|audio\/[\w.+-]+|video\/(mp4|webm|quicktime))$/;

/** An upload that was turned away, with the reason to show. */
class UploadRefused extends Error {}

const STORAGE_FULL =
  'The family tree\'s file storage is full. Remove photos or files you no longer need, or ask the tree\'s owner to move to a bigger storage plan.';

async function putOrRefuse(id: string, blob: Blob) {
  try {
    await storage.putFile(id, blob);
  } catch (e) {
    console.error('upload failed', e);
    const kind = e instanceof UploadError ? e.kind : 'other';
    throw new UploadRefused(
      kind === 'full'
        ? STORAGE_FULL
        : kind === 'too-big'
          ? `It's bigger than the ${MAX_FILE_MB} MB the storage accepts.`
          : navigator.onLine
            ? 'The upload failed. Please try again.'
            : "You're offline. Try again once you're connected.",
    );
  }
}

/**
 * Store an upload. The original is kept as it was (photos: hidden location and camera details removed, the
 * picture itself untouched) for preview and download; a photo also gets a smaller display copy for the app.
 */
async function storeUpload(file: File): Promise<DocItem> {
  let original: Blob = await stripMetadata(file);
  if (fileTooBig(original)) throw new UploadRefused(`It is ${sizeLabel(original.size)}; files can be up to ${MAX_FILE_MB} MB.`);
  if (!SAFE_MIME.test(original.type)) original = new Blob([original], { type: 'application/octet-stream' });
  const display = await makeDisplayCopy(original);
  const bytes = original.size + (display?.size ?? 0);
  if (wouldOverfill(bytes)) throw new UploadRefused(STORAGE_FULL);
  const fileId = uid();
  await putOrRefuse(fileId, original);
  let thumbId: string | undefined;
  if (display) {
    thumbId = uid();
    try {
      await putOrRefuse(thumbId, display);
    } catch (e) {
      await storage.deleteFile(fileId); // don't leave half an upload behind
      throw e;
    }
  }
  addStorageUsage(bytes);
  return {
    id: uid(),
    name: file.name.replace(/\.[^.]+$/, ''),
    date: {},
    section: '',
    fileId,
    ...(thumbId ? { thumbId } : {}),
    fileName: file.name,
    mime: original.type,
    addedAt: new Date().toISOString(),
  };
}

/**
 * Upload files, telling the person (once, for all of them) about any that couldn't be: too big, or the
 * upload failed. Returns the documents for the ones that worked, in order.
 */
export async function uploadFiles(files: File[]): Promise<DocItem[]> {
  const results = await Promise.allSettled(files.map(storeUpload));
  const failed = results.flatMap((r, i) =>
    r.status === 'rejected' ? [`${files[i].name}: ${r.reason instanceof UploadRefused ? r.reason.message : 'the upload failed.'}`] : [],
  );
  if (failed.length) void tellUser(failed.length === 1 ? "This file couldn't be added" : "These files couldn't be added", failed.join('\n'));
  return results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
}

/**
 * Called before the card closes (or another card opens, or the view switches to Read). If something is still
 * being edited (a document, a field's label/type, a field being added, a new section with no title yet), keep
 * the card open: open its section, scroll to it and outline it in red with a message. Returns true if OK to leave.
 */
const UNFINISHED = '.panel .doc.editing, .panel .custom-field.editing, .panel .add-field, .panel details.custom.draft, .panel .chat-msg.editing';
/** Something on the open card is still being edited (also asked before the page is closed). */
export const hasUnfinishedEdit = () => !!document.querySelector(UNFINISHED);
function stopIfUnfinished(): boolean {
  const el = document.querySelector<HTMLElement>(UNFINISHED);
  if (!el) return true;
  const det = el.closest('details');
  if (det) det.open = true;
  el.classList.remove('must-finish');
  void el.offsetWidth; // restart the shake animation
  el.classList.add('must-finish');
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return false;
}

const genderIcon = (p: Person) => ({ female: '♀', male: '♂', other: '⚥', unknown: '👤' })[p.gender];

/** The view last chosen with the Edit / Read switch, kept while the page is open (cards opened next use it). */
let chosenView: 'edit' | 'read' | null = null;

/** The card's "History" section (collapsed at first): a button that slides the card's history in. */
function CardHistorySection({ onOpen }: { onOpen: () => void }) {
  return (
    <details className="section card-history">
      <summary>History</summary>
      <p className="muted small">Every change to this card, by anyone: who made it, when, and what changed.</p>
      <button className="view-history" onClick={onOpen}>
        <span aria-hidden="true">🕘</span> View history <span className="view-history-arrow" aria-hidden="true">›</span>
      </button>
    </details>
  );
}

/** Said where an upload button would be, on a living person's card. */
function LivingNoFiles({ person }: { person: Person }) {
  usePrefs(); // redraw when "Files for living people" changes
  const blocked = filesBlocked(person);
  return (
    <p className={'living-no-files small' + (blocked ? '' : ' warn')} role="note">
      <span aria-hidden="true">{blocked ? '🔒' : '⚠'}</span> {blocked ? LIVING_NO_FILES : LIVING_WARN}
    </p>
  );
}

/** No uploads here: they're alive, and "Files for living people" isn't turned on. */
const filesBlocked = (p: Person) => isLiving(p) && !getPrefs().livingFiles;

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export function DetailPanel({ personId, onClose }: { personId: string; onClose: () => void }) {
  const { tree, peers, updatePerson, deletePerson, updatePresence, setLeaveGuard, readOnly } = useBoard();
  useEffect(() => {
    setLeaveGuard(stopIfUnfinished);
    return () => setLeaveGuard(null);
  }, [setLeaveGuard]);
  const { cardView, cardHistory } = usePrefs();
  // Read or edit: starts as the person's preference, and stays as chosen while they move between cards
  const [chosen, setViewState] = useState<'edit' | 'read'>(chosenView ?? cardView);
  const view = readOnly ? 'read' : chosen; // viewers can't change anything, so they always see Read
  const setView = (v: 'edit' | 'read') => setViewState((chosenView = v));
  // the card's history slides in over the panel; "closing" while it slides away again
  const [history, setHistory] = useState<'closed' | 'open' | 'closing'>('closed');
  useEffect(() => setHistory('closed'), [personId]);
  const closeHistory = () => {
    setHistory('closing');
    setTimeout(() => setHistory((h) => (h === 'closing' ? 'closed' : h)), reducedMotion() ? 0 : 230);
  };
  const p = tree.people[personId];
  if (!p) return null;
  const up = (fn: (p: Person) => void) => updatePerson(personId, fn);
  // an unfinished document edit has to be finished first (it would be lost)
  const switchTo = (v: 'edit' | 'read') => v !== view && (v === 'edit' || stopIfUnfinished()) && setView(v);
  const viewers = peers.filter((x) => x.openPersonId === personId);
  const cardSize = cardBytes(p);

  // Broadcast which field this user is editing
  const onFocus = (e: FocusEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-field]');
    updatePresence({ field: el?.dataset.field ?? null });
  };
  const onBlur = (e: FocusEvent) => {
    const next = e.relatedTarget as HTMLElement | null;
    if (!next || !e.currentTarget.contains(next)) updatePresence({ field: null });
  };

  return (
    <PanelPersonContext.Provider value={personId}>
      <aside className={'panel' + (history === 'open' ? ' history-on' : '')} onFocus={onFocus} onBlur={onBlur}>
        <header className="panel-head">
          <ProfilePicture person={p} readOnly={view === 'read'} />
          <div className="panel-title">
            <h2>{displayName(p)}</h2>
            <div className="muted">{lifespan(p)}</div>
            {viewers.length > 0 && (
              <div className="panel-viewers">
                Also here:{' '}
                {viewers.map((v) => (
                  <Avatar key={v.id} name={v.name} color={v.color} initials={v.initials} small />
                ))}
              </div>
            )}
          </div>
          <button className="icon close-btn" onClick={onClose} aria-label="Close">
            <span className="close-x">✕</span>
            <span className="close-back">← Back to tree</span>
          </button>
        </header>
        {readOnly ? (
          <p className="view-only-note muted small">You can view this family tree, but not change it.</p>
        ) : (
        <div className="view-tabs" role="tablist" aria-label="View">
          <button role="tab" className={view === 'edit' ? 'on' : ''} aria-selected={view === 'edit'} onClick={() => switchTo('edit')}>
            ✎ Edit
          </button>
          <button role="tab" className={view === 'read' ? 'on' : ''} aria-selected={view === 'read'} onClick={() => switchTo('read')}>
            <EyeIcon /> Read
          </button>
        </div>
        )}

        <div className="panel-scroll">
          {cardSize > CARD_WARN_BYTES && (
            <p className="card-size-warning" role="status">
              ⚠ This card is very large ({sizeLabel(cardSize)}). Changes to cards over about 250 KB may not show live for others
              (they still save). Long stories are better uploaded as a document.
            </p>
          )}
          {view === 'read' ? (
            <>
              <CardReadView person={p} />
              <CardComments person={p} />
              {cardHistory && <CardHistorySection onOpen={() => setHistory('open')} />}
            </>
          ) : (
          <>
          <details open className="section">
            <summary>Details</summary>
            <div className="row2">
              <PField k="firstName" label="First name">
                <LimitedInput max={LIMIT.name} value={p.firstName} onChange={(e) => up((x) => void (x.firstName = e.target.value))} />
              </PField>
              <PField k="middleName" label="Middle name(s)">
                <LimitedInput max={LIMIT.name} value={p.middleName ?? ''} onChange={(e) => up((x) => void (x.middleName = e.target.value))} />
              </PField>
            </div>
            <div className="row2">
              <PField k="surname" label="Surname">
                <LimitedInput max={LIMIT.name} value={p.surname} onChange={(e) => up((x) => void (x.surname = e.target.value))} />
              </PField>
              <PField k="maidenName" label="Maiden name">
                <LimitedInput max={LIMIT.name} value={p.maidenName} onChange={(e) => up((x) => void (x.maidenName = e.target.value))} />
              </PField>
            </div>
            <div className="row2">
              <PField k="knownAs" label="Known as (nickname)">
                <LimitedInput max={LIMIT.name}
                  value={p.knownAs ?? ''}
                  placeholder="e.g. Bob, Nana"
                  title="A nickname or preferred name. It's shown in quotes after the first name on the card."
                  onChange={(e) => up((x) => void (x.knownAs = e.target.value))}
                />
              </PField>
              <PField k="gender" label="Gender">
                <select value={p.gender} onChange={(e) => up((x) => void (x.gender = e.target.value as Gender))}>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="other">Other</option>
                  <option value="unknown">Unknown</option>
                </select>
              </PField>
            </div>
            <PField k="birth" label="Birth date">
              <FuzzyDateInput value={p.birth} onChange={(d) => up((x) => void (x.birth = d))} />
            </PField>
            <PField k="death" label="Death date">
              <FuzzyDateInput value={p.death} onChange={(d) => up((x) => void (x.death = d))} />
            </PField>
            {!hasDate(p.death) && (
              <label className="check-row deceased-check">
                <input
                  type="checkbox"
                  checked={!!p.deceased}
                  onChange={(e) =>
                    up((x) => {
                      if (e.target.checked) x.deceased = true;
                      else delete x.deceased;
                    })
                  }
                />
                Has died (date unknown)
              </label>
            )}
          </details>

          <FamilySection person={p} />
          <JobsSection person={p} up={up} />
          <CustomSections person={p} up={up} />
          {/* always the last section: every file on this card, wherever it's used */}
          <AttachmentsSection person={p} up={up} />
          <CardComments person={p} />
          {cardHistory && <CardHistorySection onOpen={() => setHistory('open')} />}

          <div className="panel-footer danger-zone">
            <h4>Danger zone</h4>
            <p className="small">Deleting removes this card, its documents and its relationship lines. You can put it back from the Recycle bin for 30 days.</p>
            <button
              className="danger-solid"
              onClick={async () =>
                (await confirmAction({
                  title: `Are you sure you want to delete ${displayName(p)}?`,
                  message: 'Their card, documents and all their relationship lines will be removed. You can put them back from Advanced → Recycle bin for 30 days.',
                  confirmLabel: 'Delete person',
                })) && deletePerson(personId)
              }
            >
              Delete person
            </button>
          </div>
          </>
          )}
        </div>
        {history !== 'closed' && <CardHistoryPage personId={p.id} name={displayName(p)} closing={history === 'closing'} onBack={closeHistory} />}
      </aside>
    </PanelPersonContext.Provider>
  );
}

// ---------------------------------------------------------------------------

function ProfilePicture({ person, readOnly = false }: { person: Person; readOnly?: boolean }) {
  const { updatePerson, tree } = useBoard();
  const docs = personDocs(tree, person);
  const doc = docs.find((d) => d.id === person.profileDocId && isImage(d.mime));
  const url = useFileUrl(doc ? viewFileId(doc) : undefined);
  const input = useRef<HTMLInputElement>(null);
  const images = docs.filter((d) => isImage(d.mime) && d.fileId);

  const upload = async (f: File | undefined) => {
    if (!f) return;
    const [d] = await uploadFiles([f]);
    if (!d) return;
    d.name = 'Profile photo';
    updatePerson(person.id, (x) => {
      x.documents.push(d);
      x.profileDocId = d.id;
    });
  };

  if (readOnly)
    return (
      <div className="profile">
        <div className="profile-img read-only">{url ? <img src={url} alt="" /> : <span aria-hidden="true">{genderIcon(person)}</span>}</div>
      </div>
    );
  return (
    <div className="profile">
      <button className="profile-img" onClick={() => input.current?.click()} title="Upload a new profile picture">
        {url ? <img src={url} alt="" /> : <span>+ Photo</span>}
      </button>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => upload(e.target.files?.[0])} />
      {images.length > 0 && (
        <select
          className="profile-pick"
          value={person.profileDocId ?? ''}
          onChange={(e) => updatePerson(person.id, (x) => void (x.profileDocId = e.target.value || undefined))}
          title="Use an attached image as the profile picture"
        >
          <option value="">No picture</option>
          {images.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name || d.fileName}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function FamilySection({ person }: { person: Person }) {
  const { tree, focusPerson, openPerson, openRelDialog, updateRelationships } = useBoard();
  const groups = immediateFamily(tree, person.id);
  /** The stored line behind a direct relation (parent, partner, child). Siblings, grandparents… are derived, so have none. */
  const relFor = (group: string, otherId: string) => {
    const links = parentLinks(tree);
    if (group === 'Parents') return links.find((r) => r.parentId === otherId && r.childId === person.id);
    if (group === 'Children') return links.find((r) => r.parentId === person.id && r.childId === otherId);
    if (group === 'Spouses & partners') return unionsOf(tree, person.id).find((u) => otherSide(u, person.id) === otherId);
  };
  const removeRel = async (relId: string, otherId: string, role: string) => {
    const ok = await confirmAction({
      title: 'Are you sure you want to remove this connection?',
      message: `${displayName(tree.people[otherId])} will no longer be shown as ${displayName(person)}'s ${role.toLowerCase()}. Both cards stay on the board.`,
      confirmLabel: 'Remove connection',
    });
    if (ok) updateRelationships((rels) => rels.filter((r) => r.id !== relId));
  };
  return (
    <details open className="section">
      <summary>Immediate family</summary>
      {groups.length === 0 && (
        <p className="muted">No family yet. Click "+ Add relationship", or drag from the dot on one card to another card.</p>
      )}
      {groups.map((g) => (
        <div key={g.label} className="family-group">
          <h4>{g.label}</h4>
          <div className="chips">
            {g.people.map(({ id, role }) => {
              const rel = relFor(g.label, id);
              return (
                <span key={id + role} className={'chip-wrap' + (rel ? ' has-actions' : '')}>
                  <button
                    className="chip"
                    onClick={() => {
                      focusPerson(id);
                      openPerson(id);
                    }}
                  >
                    <span className="chip-role">{role}</span> {displayName(tree.people[id])}
                    {rel?.kind === 'union' && unionDates(rel) && <span className="chip-date">{unionDates(rel)}</span>}
                  </button>
                  {rel && (
                    <>
                      <button
                        className="chip-act"
                        title="Edit this connection"
                        aria-label={`Edit connection to ${displayName(tree.people[id])}`}
                        onClick={() => openRelDialog({ mode: 'edit', relId: rel.id })}
                      >
                        ✎
                      </button>
                      <button
                        className="chip-act danger"
                        title="Remove this connection"
                        aria-label={`Remove connection to ${displayName(tree.people[id])}`}
                        onClick={() => removeRel(rel.id, id, role)}
                      >
                        ✕
                      </button>
                    </>
                  )}
                </span>
              );
            })}
          </div>
        </div>
      ))}
      <button className="add" onClick={() => openRelDialog({ mode: 'create', aId: person.id })}>
        + Add relationship
      </button>
    </details>
  );
}

type Up = (fn: (p: Person) => void) => void;

const BIN_NOTE = 'You can put it back from Advanced → Recycle bin for 30 days.';

function JobsSection({ person, up }: { person: Person; up: Up }) {
  // A new job stays a draft (not saved) until something is filled in; an untouched one is simply dropped.
  const [draft, setDraft] = useState<Job | null>(null);
  useEffect(() => setDraft(null), [person.id]);
  const isDraft = (j: Job) => draft?.id === j.id && !person.jobs.some((y) => y.id === j.id);
  const jobs = draft && isDraft(draft) ? [...person.jobs, draft] : person.jobs;
  const edit = (j: Job, fn: (job: Job, p: Person) => void) => {
    if (isDraft(j)) {
      up((x) => {
        const job: Job = { ...j, start: { ...j.start }, end: { ...j.end } };
        fn(job, x);
        x.jobs.push(job);
      });
      setDraft(null);
    } else {
      up((x) => {
        const job = x.jobs.find((y) => y.id === j.id);
        if (job) fn(job, x);
      });
    }
  };
  return (
    <details className="section">
      <summary>Jobs {person.jobs.length > 0 && <span className="count">{person.jobs.length}</span>}</summary>
      {jobs.map((j) => (
        <div key={j.id} className="item">
          <PField k={`job:${j.id}:title`} label="Job title">
            <LimitedInput max={LIMIT.title}
              list="job-titles"
              placeholder="e.g. Seamstress — choose or type a new one"
              value={j.title}
              onChange={(e) => edit(j, (job) => void (job.title = e.target.value))}
            />
          </PField>
          <PField k={`job:${j.id}:start`} label="Start">
            <FuzzyDateInput value={j.start} onChange={(d) => edit(j, (job) => void (job.start = d))} />
          </PField>
          <PField k={`job:${j.id}:end`} label="End">
            <FuzzyDateInput value={j.end} onChange={(d) => edit(j, (job) => void (job.end = d))} />
          </PField>
          {j.notes !== undefined && (
            <PField k={`job:${j.id}:notes`} label="Notes">
              <LimitedTextarea max={LIMIT.paragraph} rows={3} value={j.notes} onChange={(e) => edit(j, (job) => void (job.notes = e.target.value))} />
              <button
                className="link"
                onClick={async () =>
                  (!j.notes?.trim() ||
                    (await confirmAction({ title: 'Are you sure you want to remove the notes on this job?', message: 'You can get them back with Undo.', confirmLabel: 'Remove notes' }))) &&
                  edit(j, (job) => void delete job.notes)
                }
              >
                Remove notes
              </button>
            </PField>
          )}
          <JobDocs
            person={person}
            job={j}
            up={(fn) => edit(j, fn)}
            onAddNotes={j.notes === undefined ? () => edit(j, (job) => void (job.notes = '')) : undefined}
          />
          <button
            className="link danger"
            onClick={async () =>
              isDraft(j)
                ? setDraft(null)
                : (await confirmAction({ title: `Are you sure you want to remove the job "${j.title || 'Untitled job'}"?`, message: BIN_NOTE })) &&
                  up((x) => void x.jobs.splice(x.jobs.findIndex((y) => y.id === j.id), 1))
            }
          >
            Remove job
          </button>
        </div>
      ))}
      <button className="add" onClick={() => !draft && setDraft({ id: uid(), title: '', start: {}, end: {} })}>
        + Add job
      </button>
    </details>
  );
}

/** A job's documents: thumbnails, plus upload or choose one from this card's documents. */
function JobDocs({
  person,
  job,
  up,
  onAddNotes,
}: {
  person: Person;
  job: Job;
  up: (fn: (j: Job, p: Person) => void) => void;
  onAddNotes?: () => void;
}) {
  const { tree } = useBoard();
  const input = useRef<HTMLInputElement>(null);
  const [linking, setLinking] = useState(false);
  const [adding, setAdding] = useState(false);
  const docs = personDocs(tree, person);
  const mine = (job.docIds ?? []).map((id) => docs.find((d) => d.id === id)).filter((d): d is (typeof docs)[number] => !!d);
  const others = docs.filter((d) => !(job.docIds ?? []).includes(d.id));
  const attach = (id: string) => up((j) => void (j.docIds = [...(j.docIds ?? []).filter((x) => x !== id), id]));

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    if (!(await mayAddFiles(person, displayName(person), files.length))) {
      if (input.current) input.current.value = '';
      return;
    }
    const added = await uploadFiles([...files]);
    if (!added.length) return;
    up((j, p) => {
      p.documents.push(...added);
      j.docIds = [...(j.docIds ?? []), ...added.map((d) => d.id)];
    });
    if (input.current) input.current.value = '';
  };

  return (
    <div className="job-docs">
      {mine.length > 0 && (
        <div className="job-doc-list">
          {mine.map((d) => (
            <div key={d.id} className="job-doc">
              {/* the same row as under Documents: name, date, description, preview, download, edit */}
              <DocRow doc={d} person={person} up={(fn) => up((_, p) => fn(p))} />
              <button
                className="link job-doc-off"
                title="It stays in this card's Documents"
                onClick={() => up((j) => void (j.docIds = (j.docIds ?? []).filter((x) => x !== d.id)))}
              >
                Take off this job
              </button>
            </div>
          ))}
        </div>
      )}
      {adding ? (
        <div className="job-doc-add">
          {filesBlocked(person) ? (
            <LivingNoFiles person={person} />
          ) : (
            <button className="add" onClick={() => input.current?.click()}>
              + Upload photo or file
            </button>
          )}
          {others.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) attach(e.target.value);
                setAdding(false);
              }}
              aria-label="Choose one of this card's documents"
            >
              <option value="">Or choose one of this card's documents…</option>
              {others.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name || d.fileName || 'Untitled'}
                </option>
              ))}
            </select>
          )}
          <div className="job-doc-add-more">
            <button className="link" onClick={() => setLinking(true)}>
              From another person's card…
            </button>
            <button className="link" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="btn-row">
          {onAddNotes && (
            <button className="add" onClick={onAddNotes}>
              + Add notes
            </button>
          )}
          <button className="add" onClick={() => setAdding(true)}>
            + Add document
          </button>
        </div>
      )}
      <input
        ref={input}
        type="file"
        multiple
        accept={ATTACH_ACCEPT}
        hidden
        onChange={(e) => {
          void upload(e.target.files);
          setAdding(false);
        }}
      />
      {linking && (
        <LinkDocPicker
          person={person}
          onPick={(ownerId, docId) => {
            up((j, p) => {
              const id = linkDoc(tree, p, ownerId, docId, []);
              if (id) j.docIds = [...(j.docIds ?? []).filter((x) => x !== id), id];
            });
            setLinking(false);
            setAdding(false);
          }}
          onCancel={() => setLinking(false)}
        />
      )}
    </div>
  );
}

/** Photos plus common document types. */
const ATTACH_ACCEPT =
  'image/*,application/pdf,.doc,.docx,.odt,.rtf,.txt,.xls,.xlsx,.csv,audio/*,video/mp4,video/webm,video/quicktime';

type AttachFilter = 'all' | 'images' | 'files';
const FILTERS: { key: AttachFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'images', label: 'Images' },
  { key: 'files', label: 'Files' },
];
const isPhotoDoc = (d: DocItem) => isImage(d.mime) && !!d.fileId;

function AttachmentsSection({ person, up }: { person: Person; up: Up }) {
  const { documentsOpen } = usePrefs();
  const input = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<AttachFilter>('all');
  /** New documents not yet confirmed with Done (not part of the card until then). */
  const [pending, setPending] = useState<DocItem[]>([]);
  const { tree } = useBoard();
  const [linking, setLinking] = useState(false);
  const docs = personDocs(tree, person);
  const nImages = docs.filter(isPhotoDoc).length;
  const counts: Record<AttachFilter, number> = { all: docs.length, images: nImages, files: docs.length - nImages };
  const shown = docs.filter((d) => (filter === 'all' ? true : filter === 'images' ? isPhotoDoc(d) : !isPhotoDoc(d)));
  const groups = new Map<string, ShownDoc[]>();
  // a document in several sections is listed under each of them
  for (const d of shown)
    for (const k of docSections(d).length ? docSections(d) : ['']) groups.set(k, [...(groups.get(k) ?? []), d]);
  const ordered = [...groups.entries()].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));

  const upload = async (files: FileList | null) => {
    if (!files) return;
    if (!(await mayAddFiles(person, displayName(person), files.length))) {
      if (input.current) input.current.value = '';
      return;
    }
    const docs = await uploadFiles([...files]);
    if (input.current) input.current.value = '';
    if (!docs.length) return;
    setPending((p) => [...p, ...docs]);
    if (input.current) input.current.value = '';
  };
  const dropPending = (id: string) => setPending((p) => p.filter((d) => d.id !== id));

  return (
    // open or folded when the card opens: the person's preference (Your profile → Preferences)
    <details className="section attachments" open={documentsOpen}>
      <summary>
        Documents {person.documents.length > 0 && <span className="count">📎 {person.documents.length}</span>}
      </summary>
      <p className="muted small">
        Every photo and document on this card, including ones added through a section's fields. Upload here directly, or from a
        photo or attachment field in any section.
      </p>
      {person.documents.length > 0 && (
        <div className="attach-filter" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.key} className={filter === f.key ? 'on' : ''} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {f.label} <span className="n">{counts[f.key]}</span>
            </button>
          ))}
        </div>
      )}
      {person.documents.length > 0 && shown.length === 0 && (
        <p className="muted small">{filter === 'images' ? 'No images on this card yet.' : 'No other files on this card yet.'}</p>
      )}
      {ordered.map(([section, docs]) => (
        <div key={section || '__none'} className="doc-group">
          <h4>{section || 'Not in a section'}</h4>
          {docs.map((d) => (
            <DocRow key={d.id} doc={d} person={person} up={up} />
          ))}
        </div>
      ))}
      {linking && (
        <LinkDocPicker
          person={person}
          onPick={(ownerId, docId) => {
            up((x) => void linkDoc(tree, x, ownerId, docId));
            setLinking(false);
          }}
          onCancel={() => setLinking(false)}
        />
      )}
      {pending.length > 0 && (
        <div className="doc-group">
          <h4>New — click Done to add</h4>
          {pending.map((d) => (
            <DocRow
              key={d.id}
              doc={d}
              person={person}
              up={up}
              isNew
              onNewDone={(final) => {
                up((x) => void x.documents.push(final));
                dropPending(d.id);
              }}
              onNewCancel={() => {
                void deleteDocFiles(d);
                dropPending(d.id);
              }}
            />
          ))}
        </div>
      )}
      <input ref={input} className="docs-upload" type="file" multiple accept={ATTACH_ACCEPT} hidden onChange={(e) => upload(e.target.files)} />
      {isLiving(person) && <LivingNoFiles person={person} />}
      <div className="btn-row">
        {!filesBlocked(person) && (
          <button className="add" onClick={() => input.current?.click()}>
            + Upload photo or file
          </button>
        )}
        <button
          className="add"
          onClick={() => setPending((p) => [...p, { id: uid(), name: '', date: {}, section: '', addedAt: new Date().toISOString() }])}
          title="Note a document you know about but don't have a copy of"
        >
          + Record without file
        </button>
        <button className="add" onClick={() => setLinking(true)} title="Use a document that's on someone else's card, e.g. a marriage certificate">
          + From another person
        </button>
      </div>
      {!filesBlocked(person) && <p className="muted small upload-limit">Files can be up to {MAX_FILE_MB} MB each. Photos are kept at full size; a smaller copy is shown on the card.</p>}
    </details>
  );
}

/** Open the section holding a field, scroll to the field and briefly highlight it. */
function goToField(fieldId: string) {
  const el = document.querySelector<HTMLElement>(`.panel [data-field-id="${CSS.escape(fieldId)}"]`);
  if (!el) return;
  const sec = el.closest('details');
  if (sec) sec.open = true;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash-here');
  void el.offsetWidth; // restart the animation
  el.classList.add('flash-here');
}

/** Sections a document was put in that the card doesn't have yet ("+ Section" → New section…) are created. */
function addMissingSections(p: Person, titles: string[]) {
  for (const t of titles)
    if (t.trim() && !p.sections.some((x) => x.title.trim() === t.trim())) p.sections.push({ id: uid(), title: t.trim(), text: '', fields: [] });
}

/** The "+ Section" chip after a document's sections: one of this card's sections, or a new one. */
function SectionChipAdd({ choices, taken, onAdd }: { choices: string[]; taken: string[]; onAdd: (title: string) => void }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const clash = taken.some((t) => t.toLowerCase() === name.trim().toLowerCase());
  const bad = !name.trim() || clash || BUILT_IN_SECTIONS.test(name.trim());
  if (naming)
    return (
      <span className="new-section-chip">
        <LimitedInput max={LIMIT.title}
          autoFocus
          placeholder="New section title"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !bad) {
              e.preventDefault();
              onAdd(name.trim());
              setNaming(false);
              setName('');
            }
            if (e.key === 'Escape') setNaming(false);
          }}
        />
        <button type="button" className="primary" disabled={bad} onClick={() => (onAdd(name.trim()), setNaming(false), setName(''))}>
          Add
        </button>
        <button type="button" onClick={() => setNaming(false)}>
          Cancel
        </button>
        {clash && <span className="muted small">Already {choices.includes(name.trim()) ? 'a section on this card' : 'chosen'}.</span>}
      </span>
    );
  return (
    <AdvancedMenu
      className="section-chip-menu"
      title="Add to a section"
      trigger={<span className="chip add-chip">+ Section</span>}
      items={[
        ...choices.map((t) => ({ icon: '▸', label: t, onClick: () => onAdd(t) })),
        { icon: '＋', label: 'New section…', hint: 'Add a new section to this card', onClick: () => setNaming(true) },
      ]}
    />
  );
}

/** Built-in parts of a card: never offered as a section to put a document in. */
const BUILT_IN_SECTIONS = /^(details|marriages? & relationships|relationships|immediate family|documents|attachments|jobs)$/i;

/** Sections a document can be put in: this card's own (custom) sections. */
function docSectionChoices(person: Person): string[] {
  return [...new Set(person.sections.map((s) => s.title.trim()).filter((t) => t && !BUILT_IN_SECTIONS.test(t)))];
}

type NewFile = Pick<DocItem, 'fileId' | 'thumbId' | 'fileName' | 'mime'>;
/** A document being edited. `newFile`: a replacement file, already uploaded, used only on Done. */
type DocDraft = Pick<DocItem, 'name' | 'date' | 'icon' | 'note'> & { sections: string[]; newFile?: NewFile };
const draftOf = (d: DocItem): DocDraft => ({ name: d.name, sections: docSections(d), date: d.date, icon: d.icon, note: d.note ?? '' });

/**
 * One document. Read-only until "Edit"; edits are a local draft that only reaches the card (and autosave)
 * on "Done" — "Cancel" throws them away. While editing, the row carries .doc.editing so the panel
 * can stop the card closing (see useUnfinishedGuard).
 */
function DocRow({
  doc,
  person,
  up,
  isNew,
  onNewDone,
  onNewCancel,
}: {
  doc: ShownDoc;
  person: Person;
  up: Up;
  isNew?: boolean;
  onNewDone?: (d: DocItem) => void;
  onNewCancel?: () => void;
}) {
  const { tree, updatePerson, updateBoard, openPerson } = useBoard();
  // A linked document lives on another card: what it is (name, date, description, icon, file) is changed there,
  // so every card using it sees the change. Which of this card's sections it's in belongs to this card.
  const owner = doc.from?.personId ?? person.id;
  const origId = doc.link?.docId ?? doc.id;
  const upOrig = (fn: (d: DocItem) => void) =>
    updatePerson(owner, (x) => {
      const d = x.documents.find((y) => y.id === origId);
      if (d) fn(d);
    });
  const alsoOn = doc.link ? [] : docLinkedFrom(tree, person.id, doc.id);
  const fileInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  // a record made without a file: attach the photo or scan once you have it, keeping its name, date and group
  const addFile = async (f: File | undefined) => {
    if (!f) return;
    if (!(await mayAddFiles(person, displayName(person)))) {
      if (fileInput.current) fileInput.current.value = '';
      return;
    }
    setAdding(true);
    try {
      const [d] = await uploadFiles([f]);
      if (!d) return;
      const { fileId, thumbId, fileName, mime } = d;
      upOrig((d) => Object.assign(d, { fileId, thumbId, fileName, mime, name: d.name || f.name.replace(/\.[^.]+$/, '') }));
    } finally {
      setAdding(false);
    }
  };
  const [draft, setDraft] = useState<DocDraft | null>(isNew ? draftOf(doc) : null);
  const isProfile = person.profileDocId === doc.id;
  const uses = attachmentUses(person, doc.id).filter((u) => u !== 'Profile picture');
  const fieldUses = attachmentFieldUses(person, doc.id);
  const set = (patch: Partial<DocDraft>) => setDraft((d) => ({ ...d!, ...patch }));
  // while editing, a replacement file shows in place of the current one
  const shown: ShownDoc = draft?.newFile ? { ...doc, ...draft.newFile } : doc;
  const shownUrl = useFileUrl(viewFileId(shown));
  /** Choose a replacement file: uploaded now, but only used (and the old file deleted) on Done. */
  const chooseReplacement = async (f: File | undefined) => {
    if (!f || !draft) return;
    if (!(await mayAddFiles(person, displayName(person)))) {
      if (replaceInput.current) replaceInput.current.value = '';
      return;
    }
    setAdding(true);
    try {
      const [d] = await uploadFiles([f]);
      if (!d) return;
      const { fileId, thumbId, fileName, mime } = d;
      void deleteDocFiles(draft.newFile); // a replacement chosen before
      set({ newFile: { fileId, thumbId, fileName, mime } });
    } finally {
      setAdding(false);
      if (replaceInput.current) replaceInput.current.value = '';
    }
  };
  const undoReplacement = () => {
    void deleteDocFiles(draft?.newFile);
    set({ newFile: undefined });
  };

  const done = async () => {
    if (!draft) return;
    const { sections, note, newFile, ...rest } = draft;
    const oldFileId = doc.fileId;
    const oldFiles = { fileId: doc.fileId, thumbId: doc.thumbId };
    if (newFile && oldFileId && !isNew) {
      const elsewhere = alsoOn.length ? ` It changes on ${alsoOn.map((a) => `${a.name}'s card`).join(', ')} too.` : doc.from ? ` It changes on ${doc.from.name}'s card too.` : '';
      const ok = await confirmAction({
        title: `Replace the file of "${title}"?`,
        message: `"${doc.fileName || 'The current file'}" will be replaced by "${newFile.fileName}". Its name, date, sections and description stay as they are.${elsewhere} The old file will be deleted.`,
        confirmLabel: 'Replace file',
      });
      if (!ok) return;
    }
    const describe = (d: DocItem) => {
      Object.assign(d, rest);
      if (note?.trim()) d.note = note.trim();
      else delete d.note;
      if (newFile) Object.assign(d, newFile);
    };
    if (isNew) {
      if (newFile && oldFileId) void deleteDocFiles(oldFiles); // the first upload was never saved
      const d = { ...doc };
      describe(d);
      setDocSections(d, sections);
      onNewDone?.(d);
      up((x) => addMissingSections(x, sections));
    } else {
      if (doc.link && !doc.broken) upOrig(describe);
      up((x) => {
        addMissingSections(x, sections);
        const d = x.documents.find((y) => y.id === doc.id);
        if (!d) return;
        if (!doc.link || doc.broken) describe(d);
        setDocSections(d, sections);
      });
      if (newFile && oldFileId) retireDocFiles(oldFiles); // deleted later, so undo can bring it back
    }
    setDraft(null);
  };
  const cancel = () => {
    void deleteDocFiles(draft?.newFile);
    if (isNew) onNewCancel?.();
    setDraft(null);
  };
  const title = doc.name || doc.fileName || 'this document';
  const remove = async () => {
    const emptied = uses.length ? `It's used in: ${uses.join(', ')}. Those fields will be emptied. ` : '';
    if (doc.link) {
      // only this card's link goes; the original stays where it is
      const ok = await confirmAction({
        title: `Are you sure you want to remove "${title}" from this card?`,
        message: emptied + (doc.broken ? '' : `The original stays on ${doc.from!.name}'s card.`),
        confirmLabel: 'Remove from this card',
      });
      if (ok) up((x) => dropDocs(x, new Set([doc.id])));
      return;
    }
    const ok = await confirmAction({
      title: `Are you sure you want to remove "${title}"?`,
      message:
        emptied +
        (alsoOn.length ? `It's also on ${alsoOn.map((a) => `${a.name}'s card`).join(', ')}, and will be removed there too. ` : '') +
        BIN_NOTE,
    });
    if (!ok) return;
    if (alsoOn.length)
      updateBoard((t) => {
        for (const a of alsoOn) if (t.people[a.personId]) dropDocs(t.people[a.personId], new Set([a.linkId]));
        if (t.people[person.id]) dropDocs(t.people[person.id], new Set([doc.id]));
      });
    else up((x) => dropDocs(x, new Set([doc.id])));
    retireDocFiles(doc); // deleted later, so undo can bring it back
  };

  return (
    <div className={'doc' + (draft ? ' editing' : '')} data-doc={doc.id}>
      <button
        type="button"
        className="doc-thumb"
        disabled={!shown.fileId}
        onClick={() => setPreviewing(true)}
        title={shown.fileId ? 'Preview' : 'No file uploaded yet'}
        aria-label={shown.fileId ? `Preview ${title}` : 'No file uploaded yet'}
      >
        {isImage(shown.mime) && shownUrl ? <img src={shownUrl} alt="" /> : <span>{docIcon(draft ? { ...shown, icon: draft.icon } : shown)}</span>}
        {!shown.fileId && (
          <span className="doc-missing" aria-hidden="true">
            !
          </span>
        )}
      </button>
      {previewing && shown.fileId && <DocPreview doc={shown} onClose={() => setPreviewing(false)} />}
      {draft ? (
        <div className="doc-fields">
          <p className="unfinished-msg" role="alert">
            Finish this first: click Done to keep your changes, or Cancel to undo them.
          </p>
          <PField k={`doc:${doc.id}:name`}>
            <LimitedInput max={LIMIT.title} placeholder="Name, e.g. Death certificate" value={draft.name} autoFocus onChange={(e) => set({ name: e.target.value })} />
          </PField>
          {!doc.broken && (
            <div className="doc-file-row small">
              {draft.newFile ? (
                <>
                  <span>
                    New file: <strong>{draft.newFile.fileName}</strong>
                    {doc.fileId ? ` (replaces ${doc.fileName || 'the current file'} when you click Done)` : ''}
                  </span>
                  <button type="button" className="link" onClick={undoReplacement}>
                    Keep the {doc.fileId ? 'current' : 'record without a'} file
                  </button>
                </>
              ) : (
                <span className="muted">{doc.fileId ? `File: ${doc.fileName || 'attached'}` : 'No file uploaded yet'}</span>
              )}
              {!filesBlocked(person) && (
                <button type="button" className="link" disabled={adding} onClick={() => replaceInput.current?.click()}>
                  {adding ? 'Uploading…' : doc.fileId || draft.newFile ? '⇄ Replace file…' : '📎 Add file…'}
                </button>
              )}
              {shown.fileId && (
                <button type="button" className="link" onClick={() => setPreviewing(true)}>
                  <EyeIcon /> Preview
                </button>
              )}
              <input ref={replaceInput} type="file" accept={ATTACH_ACCEPT} hidden onChange={(e) => chooseReplacement(e.target.files?.[0])} />
            </div>
          )}
          <PField k={`doc:${doc.id}:section`} label="Sections (optional)">
            {/* this card's own sections; the document is listed under each one in Documents */}
            <div className="doc-sections">
              {draft.sections.map((t) => (
                <span key={t} className="chip doc-section-chip">
                  {t}
                  <button
                    type="button"
                    className="chip-x"
                    aria-label={`Remove from ${t}`}
                    title={`Remove from ${t}`}
                    onClick={() => set({ sections: draft.sections.filter((x) => x !== t) })}
                  >
                    ✕
                  </button>
                </span>
              ))}
              <SectionChipAdd
                choices={docSectionChoices(person).filter((t) => !draft.sections.includes(t))}
                taken={[...draft.sections, ...person.sections.map((x) => x.title.trim())]}
                onAdd={(t) => set({ sections: [...draft.sections, t] })}
              />
            </div>
          </PField>
          <PField k={`doc:${doc.id}:note`} label="Description (optional)">
            <LimitedTextarea max={LIMIT.note}
              rows={2}
              placeholder="e.g. Original kept by Aunt June; shows the family outside the farmhouse"
              value={draft.note ?? ''}
              onChange={(e) => set({ note: e.target.value })}
            />
          </PField>
          <PField k={`doc:${doc.id}:date`}>
            <FuzzyDateInput value={draft.date} onChange={(date) => set({ date })} />
          </PField>
          {!(isImage(doc.mime) && doc.fileId) && (
            <PField k={`doc:${doc.id}:icon`} label="Icon">
              <div className="icon-picker" role="radiogroup" aria-label="Icon">
                {DOC_ICONS.map((ic) => {
                  const on = docIcon({ ...doc, icon: draft.icon }) === ic.icon;
                  return (
                    <button
                      key={ic.icon}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      aria-label={ic.label}
                      title={ic.label}
                      className={on ? 'on' : ''}
                      onClick={() => set({ icon: ic.icon })}
                    >
                      {ic.icon}
                    </button>
                  );
                })}
              </div>
            </PField>
          )}
          <div className="doc-actions">
            <span className="spacer" />
            <button onClick={cancel}>Cancel</button>
            <button className="primary" onClick={done}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <div className="doc-fields doc-read">
          <div className="doc-name">{doc.name || doc.fileName || <span className="muted">Untitled document</span>}</div>
          <div className="muted small">
            {[formatDate(doc.date), doc.fileName && doc.fileName !== doc.name ? doc.fileName : ''].filter(Boolean).join(' · ')}
          </div>
          {!doc.fileId && (
            <div className="small doc-missing-line">
              <span className="doc-missing" aria-hidden="true">
                !
              </span>{' '}
              No file uploaded yet — placeholder record only
            </div>
          )}
          {doc.note && <p className="doc-note small">{doc.note}</p>}
          {doc.from && (
            <div className="small doc-link-line">
              🔗 From{' '}
              <button className="link" onClick={() => openPerson(doc.from!.personId)} title="Open that card">
                {doc.from.name}
              </button>
              's card — changes to it show on both cards
            </div>
          )}
          {doc.broken && <div className="small doc-missing-line">🔗 The original was removed from the other card.</div>}
          {alsoOn.length > 0 && (
            <div className="small doc-link-line">
              🔗 Also on{' '}
              {alsoOn.map((a, i) => (
                <span key={a.linkId}>
                  {i > 0 && ', '}
                  <button className="link" onClick={() => openPerson(a.personId)} title="Open that card">
                    {a.name}
                  </button>
                </span>
              ))}
              's card{alsoOn.length > 1 ? 's' : ''}
            </div>
          )}
          {fieldUses.length > 0 && (
            <div className="muted small doc-uses">
              Used in{fieldUses.length > 1 ? ` ${fieldUses.length} places` : ''}:
              <ul>
                {fieldUses.map((u) => (
                  <li key={u.fieldId}>
                    <button className="link" title="Go to this field" onClick={() => goToField(u.fieldId)}>
                      {u.label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="doc-actions">
            {doc.fileId && (
              <button className="link" onClick={() => setPreviewing(true)}>
                <EyeIcon /> Preview
              </button>
            )}
            <button className="link" onClick={() => setDraft(draftOf(doc))}>
              ✎ Edit
            </button>
            {!doc.fileId && !filesBlocked(person) && (
              <>
                <button className="link" disabled={adding} onClick={() => fileInput.current?.click()} title="Attach the photo or scan of this document">
                  {adding ? 'Uploading…' : '📎 Add file'}
                </button>
                <input ref={fileInput} type="file" accept={ATTACH_ACCEPT} hidden onChange={(e) => addFile(e.target.files?.[0])} />
              </>
            )}
            {isImage(doc.mime) &&
              (isProfile ? (
                <span className="badge">Profile picture</span>
              ) : (
                <button className="link" onClick={() => up((x) => void (x.profileDocId = doc.id))}>
                  Use as profile picture
                </button>
              ))}
            <button className="link danger" onClick={remove}>
              Remove
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function CustomSections({ person, up }: { person: Person; up: Up }) {
  const { tree } = useBoard();
  const [choosing, setChoosing] = useState(false);
  const templates = templatesOf(tree);
  // A new blank section is only a draft on this screen until it gets a title or a field: it isn't saved or
  // shared, and it's gone if the card is closed or the page is left before anything is added.
  const [draft, setDraft] = useState<CustomSection | null>(null);
  const add = (sec: CustomSection) => {
    up((x) => void x.sections.push(sec));
    setChoosing(false);
  };
  const blank = () => {
    setDraft({ id: uid(), title: '', text: '', fields: [] });
    setChoosing(false);
  };
  const draftUp: Up = (fn) => {
    if (!draft) return;
    const copy = structuredClone(person);
    copy.sections.push(structuredClone(draft));
    fn(copy);
    const sec = copy.sections.find((x) => x.id === draft.id);
    if (!sec) return setDraft(null); // removed
    if (isBlankSection(sec)) return setDraft(sec);
    up((x) => void x.sections.push(sec)); // first real change: now it's saved
    setDraft(null);
  };
  const list = draft ? [...person.sections, draft] : person.sections;
  return (
    <>
      {list.map((s, i) => (
        <CustomSectionView key={s.id} person={person} section={s} index={i} up={s === draft ? draftUp : up} isDraft={s === draft} />
      ))}
      {choosing ? (
        <div className="add-section-menu item">
          <b>Add a section</b>
          <button className="tpl-choice" onClick={blank}>
            <span>Blank section</span>
            <span className="muted small">Choose a title and add your own fields</span>
          </button>
          {templates.map((t) => (
            <button key={t.id} className="tpl-choice" onClick={() => add(sectionFromTemplate(t))}>
              <span>📋 {t.title || 'Untitled'}</span>
              <span className="muted small">{t.fields.map((f) => f.label || 'Untitled').join(', ') || 'No fields'}</span>
            </button>
          ))}
          <button className="link" onClick={() => setChoosing(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button className="add section-add" disabled={!!draft} title={draft ? 'Give the new section a title or a field first' : undefined} onClick={() => (templates.length ? setChoosing(true) : blank())}>
          + Add section
        </button>
      )}
    </>
  );
}

const isBlankSection = (s: CustomSection) => !s.title.trim() && !s.text.trim() && !(s.fields ?? []).length;

function CustomSectionView({
  person,
  section: s,
  index: i,
  up,
  isDraft = false,
}: {
  person: Person;
  section: CustomSection;
  index: number;
  up: Up;
  isDraft?: boolean;
}) {
  const { tree, updateBoard } = useBoard();
  const [adding, setAdding] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [saved, setSaved] = useState('');
  const fields = s.fields ?? [];
  const sec = (x: Person) => x.sections[i];
  // Sections only have a free-text box if they already had text (older cards, cards made from a photo); new
  // sections are a title plus fields. Decided once, so the box doesn't vanish while its text is being cleared.
  const [showText] = useState(() => !!s.text.trim());
  const tpl = findTemplate(tree, s.templateId);
  const proposed = updating ? proposedFromSection(tree, s) : undefined;

  const flash = (msg: string) => {
    setSaved(msg);
    setTimeout(() => setSaved(''), 2500);
  };
  const saveTemplate = () => {
    if (!s.title.trim() && !confirm('This section has no title. Save it as a template anyway?')) return;
    updateBoard((t) => void saveAsTemplate(t, person.id, s.id));
    flash('Saved as template');
  };

  const removeSection = async () =>
    // a draft was never saved: just take it away
    (isDraft ||
      (await confirmAction({
        title: `Are you sure you want to remove the section "${s.title || 'Untitled section'}"?`,
        message: `${[s.text.trim() && 'Its text', fields.length && `${fields.length} field${fields.length === 1 ? '' : 's'}`].filter(Boolean).join(' and ') || 'It'} will be removed from this card. Documents stay under Documents. ${BIN_NOTE}`,
        confirmLabel: 'Remove section',
      }))) &&
    up((x) => {
      x.sections.splice(x.sections.findIndex((y) => y.id === s.id), 1);
      dropDocSection(x, s.title); // its documents stay on the card, just not in that section
    });

  const addField = (label: string, type: FieldType) =>
    up((x) => {
      const t = sec(x);
      t.fields = [...(t.fields ?? []), { id: uid(), label: label.trim(), type }];
    });

  return (
    <details open className={'section custom' + (isDraft ? ' draft' : '')}>
      <summary>
        <span className="section-name">
          {s.title || (isDraft ? 'New section' : 'Untitled section')}
          {tpl && (
            <span className="tpl-badge" title={`Uses the template "${tpl.title || 'Untitled'}"`}>
              📋 template
            </span>
          )}
        </span>
        {saved && <span className="saved-flash">✓ {saved}</span>}
        {/* less-used actions, out of the way; clicks here don't fold the section */}
        <span className="section-menu" onClick={(e) => e.preventDefault()}>
          <AdvancedMenu
            className="dots"
            align="right"
            title="Section options"
            trigger="⋯"
            items={[
              ...(isDraft
                ? []
                : tpl
                  ? [
                      { icon: '📋', label: 'Update template', hint: `Save this section's title and fields into "${tpl.title || 'Untitled'}"`, onClick: () => setUpdating(true) },
                      { icon: '➕', label: 'Save as new template', hint: 'Save this section as a separate, new template', onClick: saveTemplate },
                    ]
                  : [{ icon: '📋', label: 'Save as template', hint: 'Reuse this title and these fields on other cards', onClick: saveTemplate }]),
              { icon: '🗑', label: 'Remove section', danger: true, onClick: removeSection },
            ]}
          />
        </span>
      </summary>
      {isDraft && (
        <p className="unfinished-msg" role="alert">
          Finish this first: give the new section a title or a field, or click Cancel.
        </p>
      )}
      <PField k={`section:${s.id}:title`} label="Section title">
        <LimitedInput max={LIMIT.title}
          list="section-titles"
          placeholder="Choose an existing title or type a new one"
          autoFocus={isDraft}
          value={s.title}
          onChange={(e) =>
            up((x) => {
              const old = sec(x).title;
              sec(x).title = e.target.value;
              renameDocSection(x, old, e.target.value); // its documents follow the new title
            })
          }
        />
      </PField>
      {showText && (
        <PField k={`section:${s.id}:text`} label="Text">
          <LimitedTextarea max={LIMIT.paragraph} rows={3} value={s.text} onChange={(e) => up((x) => void (sec(x).text = e.target.value))} />
        </PField>
      )}

      {fields.map((f, fi) => (
        <FieldView
          key={f.id}
          person={person}
          section={s}
          field={f}
          index={fi}
          count={fields.length}
          update={(fn) => up((x) => fn(sec(x).fields![fi], x))}
          remove={() => up((x) => void sec(x).fields!.splice(fi, 1))}
          move={(dir) =>
            up((x) => {
              const arr = sec(x).fields!;
              const j = fi + dir;
              if (j < 0 || j >= arr.length) return;
              [arr[fi], arr[j]] = [arr[j], arr[fi]];
            })
          }
          placeAt={(to) =>
            up((x) => {
              const arr = sec(x).fields!;
              const k = arr.findIndex((y) => y.id === f.id);
              if (k < 0) return;
              const [it] = arr.splice(k, 1);
              arr.splice(Math.min(to, arr.length), 0, it);
            })
          }
        />
      ))}

      {adding ? (
        <AddFieldForm
          onAdd={(label, type) => {
            addField(label, type);
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <button className="add add-field-btn" onClick={() => setAdding(true)}>
          + Add field
        </button>
      )}
      {isDraft && (
        <p className="muted small draft-hint">
          Give the section a title or add a field to keep it.{' '}
          <button className="link" onClick={removeSection}>
            Cancel
          </button>
        </p>
      )}
      {updating && tpl && proposed && (
        <ApplyTemplateDialog
          prev={tpl}
          next={proposed}
          exceptSectionId={s.id}
          apply={(t, mode) => updateTemplateFromSection(t, person.id, s.id, mode)}
          onClose={(done) => {
            setUpdating(false);
            if (done) flash('Template updated');
          }}
        />
      )}
    </details>
  );
}

function AddFieldForm({ onAdd, onCancel }: { onAdd: (label: string, type: FieldType) => void; onCancel: () => void }) {
  const [label, setLabel] = useState('');
  const [type, setType] = useState<FieldType>('text');
  return (
    <div className="add-field item">
      <p className="unfinished-msg" role="alert">
        Finish this first: click Add field, or Cancel.
      </p>
      <div className="row2">
        <div className="field">
          <label>Field label</label>
          <LimitedInput max={LIMIT.title}
            autoFocus
            list="field-labels"
            placeholder="e.g. Regiment, Place of burial"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && label.trim() && onAdd(label, type)}
          />
        </div>
        <div className="field">
          <label>Type</label>
          <select value={type} onChange={(e) => setType(e.target.value as FieldType)}>
            {(Object.keys(fieldTypeLabel) as FieldType[]).map((t) => (
              <option key={t} value={t}>
                {fieldTypeLabel[t]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="btn-row">
        <button className="primary" disabled={!label.trim()} onClick={() => onAdd(label, type)}>
          Add field
        </button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/**
 * One field of a custom section. "✎ Edit" opens its label, type, order and Remove: label and type are a draft
 * until Done (Cancel puts back the label, type and place it had). Changing the type converts what's entered
 * where it can; anything that would be lost is shown first and Done asks before removing it.
 */
function FieldView({
  person,
  section,
  field: f,
  index,
  count,
  update,
  remove,
  move,
  placeAt,
}: {
  person: Person;
  section: CustomSection;
  field: SectionField;
  index: number;
  count: number;
  update: (fn: (f: SectionField, p: Person) => void) => void;
  remove: () => void;
  move: (dir: -1 | 1) => void;
  placeAt: (index: number) => void;
}) {
  const [draft, setDraft] = useState<{ label: string; type: FieldType; index: number } | null>(null);
  const k = `section:${section.id}:field:${f.id}`;
  const docName = f.docId ? person.documents.find((d) => d.id === f.docId)?.name : undefined;
  const retype = draft ? retypeField(f, draft.type, docName || undefined) : null;
  const typeName = (t: FieldType) => fieldTypeLabel[t].toLowerCase();

  const cancel = () => {
    if (draft && draft.index !== index) placeAt(draft.index);
    setDraft(null);
  };
  const done = async () => {
    if (!draft) return;
    const label = draft.label;
    const r = retypeField(f, draft.type, docName || undefined);
    if (
      r.lossy &&
      !(await confirmAction({
        title: `Are you sure you want to change "${label.trim() || 'Untitled field'}" to ${typeName(draft.type)}?`,
        message: r.note,
        confirmLabel: 'Change type',
      }))
    )
      return;
    if (label !== f.label || draft.type !== f.type)
      update((x) => {
        x.label = label;
        r.apply(x);
      });
    setDraft(null);
  };

  if (draft)
    return (
      <div className="custom-field editing" data-field-id={f.id}>
        <p className="unfinished-msg" role="alert">
          Finish this first: click Done to keep your changes, or Cancel to undo them.
        </p>
        <div className="row2">
          <div className="field">
            <label>Field label</label>
            <LimitedInput
              max={LIMIT.title}
              list="field-labels"
              value={draft.label}
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && void done()}
              aria-label="Field label"
              autoFocus
            />
          </div>
          <div className="field">
            <label>Type</label>
            <select value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value as FieldType })} aria-label="Field type">
              {(Object.keys(fieldTypeLabel) as FieldType[]).map((t) => (
                <option key={t} value={t}>
                  {fieldTypeLabel[t]}
                </option>
              ))}
            </select>
          </div>
        </div>
        {retype?.note && <p className={'retype-note small' + (retype.lossy ? ' lossy' : '')}>{retype.note}</p>}
        <div className="field-edit-actions">
          <button className="small-btn" disabled={index === 0} onClick={() => move(-1)} aria-label="Move up">
            ↑ Up
          </button>
          <button className="small-btn" disabled={index === count - 1} onClick={() => move(1)} aria-label="Move down">
            ↓ Down
          </button>
          <span className="spacer" />
          <button
            className="link danger"
            onClick={async () =>
              (await confirmAction({
                title: `Are you sure you want to remove the field "${f.label || 'Untitled field'}"?`,
                message: `${fieldInUse(f) ? "What's entered in it will be removed from this card. " : ''}${BIN_NOTE}`,
                confirmLabel: 'Remove field',
              })) && remove()
            }
          >
            Remove field
          </button>
        </div>
        <div className="doc-actions">
          <span className="spacer" />
          <button onClick={cancel}>Cancel</button>
          <button className="primary" onClick={() => void done()}>
            Done
          </button>
        </div>
      </div>
    );

  return (
    <div className="custom-field" data-field-id={f.id}>
      <div className="custom-field-head">
        <span className="custom-field-label">{f.label || 'Untitled field'}</span>
        <span className="muted small">{fieldTypeLabel[f.type]}</span>
        <button className="link field-edit-btn" onClick={() => setDraft({ label: f.label, type: f.type, index })} title="Change the label or type, move or remove this field" aria-label="Edit field">
          ✎ Edit
        </button>
      </div>
      <PField k={k}>
        {f.type === 'text' && <LimitedInput max={LIMIT.text} value={f.text ?? ''} onChange={(e) => update((x) => void (x.text = e.target.value))} />}
        {f.type === 'paragraph' && (
          <LimitedTextarea max={LIMIT.paragraph} rows={4} value={f.text ?? ''} onChange={(e) => update((x) => void (x.text = e.target.value))} />
        )}
        {f.type === 'date' && <FuzzyDateInput value={f.date ?? {}} onChange={(d) => update((x) => void (x.date = d))} />}
        {(f.type === 'photo' || f.type === 'attachment') && (
          <AttachmentPicker person={person} section={section} field={f} update={update} />
        )}
      </PField>
    </div>
  );
}

function AttachmentPicker({
  person,
  section,
  field: f,
  update,
}: {
  person: Person;
  section: CustomSection;
  field: SectionField;
  update: (fn: (f: SectionField, p: Person) => void) => void;
}) {
  const { tree } = useBoard();
  const input = useRef<HTMLInputElement>(null);
  const [linking, setLinking] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const photo = f.type === 'photo';
  const docs = personDocs(tree, person);
  const doc = docs.find((d) => d.id === f.docId);
  const url = useFileUrl(doc ? viewFileId(doc) : undefined);
  const photos = docs.filter(isPhotoDoc);
  const files = docs.filter((d) => !isPhotoDoc(d));
  const options = photo ? photos : docs;

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (!(await mayAddFiles(person, displayName(person)))) {
      if (input.current) input.current.value = '';
      return;
    }
    const [d] = await uploadFiles([file]);
    if (!d) return;
    d.name = f.label || d.name;
    setDocSections(d, [section.title]); // listed under this section in Documents
    update((x, p) => {
      p.documents.push(d);
      x.docId = d.id;
    });
    if (input.current) input.current.value = '';
  };

  return (
    <div className="attach-picker">
      {doc && (
        <div className="attach-current">
          <button
            type="button"
            className="doc-thumb"
            disabled={!doc.fileId}
            onClick={() => setPreviewing(true)}
            title={doc.fileId ? 'Preview' : 'No file uploaded yet'}
          >
            {isImage(doc.mime) && url ? <img src={url} alt="" /> : <span>{docIcon(doc)}</span>}
            {!doc.fileId && (
              <span className="doc-missing" title="No file uploaded yet — placeholder record only">
                !
              </span>
            )}
          </button>
          {previewing && doc.fileId && <DocPreview doc={doc} onClose={() => setPreviewing(false)} />}
          <span className="attach-name">
            {doc.name || doc.fileName || 'Attachment'}
            {!doc.fileId && <span className="doc-missing-line small"> · No file uploaded yet</span>}
          </span>
        </div>
      )}
      <div className="attach-controls">
        <select
          value={f.docId ?? ''}
          onChange={(e) =>
            e.target.value === OTHER_PERSON
              ? setLinking(true)
              : update((x, p) => {
                  x.docId = e.target.value || undefined;
                  // listed under this section in Documents, unless it's already in one
                  const d = p.documents.find((y) => y.id === x.docId);
                  if (d && !docSections(d).length && section.title.trim()) setDocSections(d, [section.title]);
                })
          }
          aria-label={photo ? 'Choose a photo' : 'Choose a document'}
        >
          <option value="">{options.length ? `Choose from this card's ${photo ? 'photos' : 'documents'}…` : `No ${photo ? 'photos' : 'documents'} yet`}</option>
          {(photo ? [['Photos', photos]] : [['Photos', photos], ['Files', files]]).map(([label, ds]) =>
            (ds as DocItem[]).length ? (
              <optgroup key={label as string} label={label as string}>
                {(ds as DocItem[]).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name || d.fileName || 'Untitled'}
                  </option>
                ))}
              </optgroup>
            ) : null,
          )}
          <optgroup label="Elsewhere">
            <option value={OTHER_PERSON}>{photo ? 'Photo' : 'Document'} from another person…</option>
          </optgroup>
        </select>
        {!filesBlocked(person) && (
          <button className="add" onClick={() => input.current?.click()}>
            {photo ? '+ Upload photo' : '+ Upload photo or file'}
          </button>
        )}
        <input ref={input} type="file" accept={photo ? 'image/*' : ATTACH_ACCEPT} hidden onChange={(e) => upload(e.target.files?.[0])} />
      </div>
      {linking && (
        <LinkDocPicker
          person={person}
          photoOnly={photo}
          onPick={(ownerId, docId) => {
            update((x, p) => {
              const id = linkDoc(tree, p, ownerId, docId, section.title.trim() ? [section.title] : []);
              if (id) x.docId = id;
            });
            setLinking(false);
          }}
          onCancel={() => setLinking(false)}
        />
      )}
    </div>
  );
}

const OTHER_PERSON = '__other_person__';

/**
 * Choose a document from someone else's card to use on this one (it stays on their card; this card links to it).
 * Relatives come first.
 */
function LinkDocPicker({
  person,
  photoOnly = false,
  onPick,
  onCancel,
}: {
  person: Person;
  photoOnly?: boolean;
  onPick: (ownerId: string, docId: string) => void;
  onCancel: () => void;
}) {
  const { tree } = useBoard();
  const usable = (p: Person) => p.documents.filter((d) => !d.link && (!photoOnly || isPhotoDoc(d)));
  const family = immediateFamily(tree, person.id).flatMap((g) => g.people.map((x) => x.id));
  const others = Object.values(tree.people).filter((p) => p.id !== person.id && usable(p).length);
  const byName = (a: Person, b: Person) => displayName(a).localeCompare(displayName(b));
  const relatives = others.filter((p) => family.includes(p.id)).sort(byName);
  const rest = others.filter((p) => !family.includes(p.id)).sort(byName);
  const [ownerId, setOwnerId] = useState(relatives[0]?.id ?? rest[0]?.id ?? '');
  const owner = tree.people[ownerId];
  const docs = owner ? usable(owner) : [];
  const [docId, setDocId] = useState('');
  const chosen = docs.find((d) => d.id === docId) ? docId : (docs[0]?.id ?? '');
  const already = (id: string) => person.documents.some((d) => d.link?.personId === ownerId && d.link.docId === id);

  return (
    <div className="link-doc-picker" role="group" aria-label={`${photoOnly ? 'Photo' : 'Document'} from another person`}>
      <div className="link-doc-title">
        {photoOnly ? 'Photo' : 'Document'} from another person's card
      </div>
      {others.length === 0 ? (
        <p className="muted small">Nobody else has {photoOnly ? 'photos' : 'documents'} on their card yet.</p>
      ) : (
        <>
          <label className="small">
            Person
            <select value={ownerId} onChange={(e) => (setOwnerId(e.target.value), setDocId(''))}>
              {[['Family', relatives], ['Everyone else', rest]].map(([label, ps]) =>
                (ps as Person[]).length ? (
                  <optgroup key={label as string} label={label as string}>
                    {(ps as Person[]).map((p) => (
                      <option key={p.id} value={p.id}>
                        {displayName(p)}
                      </option>
                    ))}
                  </optgroup>
                ) : null,
              )}
            </select>
          </label>
          <label className="small">
            {photoOnly ? 'Photo' : 'Document'}
            <select value={chosen} onChange={(e) => setDocId(e.target.value)}>
              {docs.map((d) => (
                <option key={d.id} value={d.id}>
                  {(d.name || d.fileName || 'Untitled') + (d.fileId ? '' : ' (no file yet)') + (already(d.id) ? ' — already on this card' : '')}
                </option>
              ))}
            </select>
          </label>
          <p className="muted small">It stays on their card and shows on this one too. Changes to it show on both.</p>
        </>
      )}
      <div className="doc-actions">
        <span className="spacer" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!chosen} onClick={() => onPick(ownerId, chosen)}>
          Use this {photoOnly ? 'photo' : 'document'}
        </button>
      </div>
    </div>
  );
}
