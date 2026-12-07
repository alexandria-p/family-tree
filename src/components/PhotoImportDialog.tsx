import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { LimitedInput } from './Limited';
import { LIMIT } from '../limits';
import { useBoard } from '../context';
import { allSectionTitles, displayName, formatDate } from '../model';
import { sanitizeUpload } from '../images';
import {
  TARGET_LABELS,
  autoAssign,
  buildRecord,
  emptyRecord,
  findDate,
  recognizeRows,
  type Assignment,
  type OcrRow,
  type ParsedRecord,
  relationOf,
  type Relative,
  type Target,
} from '../ocr';
import type { Gender } from '../types';
import { FuzzyDateInput } from './FuzzyDateInput';
import { loadHandwritingReader, READER_DOWNLOAD_MB, readerDownloadedHere, readerState } from '../handwriting';

/** "Don't show this again" on the download notice (this device only: the download is per device too). */
const WARNED_KEY = 'ft-handwriting-download-ok';
/** Phones and tablets (and computers that say they have little memory). */
const lowMemoryDevice = () =>
  matchMedia('(pointer: coarse)').matches || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) < 4;
/** Relatives a row can be made into from its dropdown (each becomes a section of that title, which becomes their card). */
const PEOPLE = ['Wife', 'Husband', 'Spouse', 'Partner', 'Mother', 'Father', 'Parents', 'Son', 'Daughter', 'Child', 'Children', 'Brother', 'Sister'];
const needsDownloadNotice = () => !readerDownloadedHere() && localStorage.getItem(WARNED_KEY) !== '1';

type Step = 'download' | 'pick' | 'match' | 'check';

/** One colour per kind of field, used for the row outlines on the photo. */
function targetColor(t: Target): string {
  if (t === 'ignore') return '#adb5bd';
  if (t.startsWith('section:')) return '#0c8599';
  return (
    {
      fullName: '#7048e8', firstName: '#7048e8', middleName: '#9775fa', knownAs: '#be4bdb', surname: '#5f3dc4',
      maidenName: '#d6336c', gender: '#e67700', birth: '#2f9e44', death: '#495057', job: '#845422',
    } as Record<string, string>
  )[t];
}

const targetLabel = (t: Target) =>
  t.startsWith('section:') ? t.slice(8) || 'Section' : t === 'fullName' ? 'Name' : TARGET_LABELS[t as keyof typeof TARGET_LABELS];

/**
 * Create an index card from a photo (e.g. a phone picture of a handwritten card).
 * Text is read on-device; the photo itself is never stored.
 */
export function PhotoImportDialog({
  onCreate,
  onClose,
}: {
  /** `photo`: the picture the card was read from (as chosen, untouched), to keep on the new card */
  onCreate: (r: ParsedRecord, photo: File | null) => Promise<void> | void;
  onClose: () => void;
}) {
  const { tree } = useBoard();
  const input = useRef<HTMLInputElement>(null);
  // The first time, explain the download (and suggest Wi-Fi) before anything is fetched
  const [step, setStep] = useState<Step>(() => (needsDownloadNotice() ? 'download' : 'pick'));
  const [dontShow, setDontShow] = useState(false);
  const reader = useSyncExternalStore(readerState.subscribe, readerState.get);
  // Start loading the reader while the photo is being chosen, unless the notice is still to be read. Not on
  // phones and tablets: they have far less memory, and with both readers loaded at once (this one and the
  // first reader, which runs as soon as a photo is chosen) Safari runs out and the page crashes. There the
  // reader loads after the first one has finished and been closed.
  useEffect(() => {
    if (step !== 'download' && !lowMemoryDevice()) loadHandwritingReader().catch(() => {});
  }, [step]);
  const acceptDownload = () => {
    if (dontShow) localStorage.setItem(WARNED_KEY, '1');
    setStep('pick');
  };
  const [image, setImage] = useState<{ url: string; w: number; h: number } | null>(null);
  /** the part of the photo shown: the card, once it's been found */
  const [view, setView] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [progress, setProgress] = useState<{ p: number; status: string } | null>(null);
  const [rows, setRows] = useState<OcrRow[]>([]);
  const [assign, setAssign] = useState<Record<string, Assignment>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [rec, setRec] = useState<ParsedRecord | null>(null);
  const [error, setError] = useState('');
  /** the photo as chosen: added to the new card's documents */
  const [photo, setPhoto] = useState<File | null>(null);
  const [creating, setCreating] = useState(false);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Release the photo from memory when the dialog closes (it is never saved)
  useEffect(() => () => void (image && URL.revokeObjectURL(image.url)), [image]);

  const sectionTitles = useMemo(() => {
    const fromRows = Object.values(assign)
      .map((a) => a.target)
      .filter((t) => t.startsWith('section:'))
      .map((t) => t.slice(8));
    return Array.from(new Set([...allSectionTitles(tree), ...fromRows])).filter(Boolean).sort();
  }, [tree, assign]);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setPhoto(file);
    setError('');
    // Apply the photo's rotation first so the row outlines line up with what you see
    const blob = await sanitizeUpload(file, 2000);
    const url = URL.createObjectURL(blob);
    const dims = await new Promise<{ w: number; h: number }>((res) => {
      const img = new Image();
      img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => res({ w: 1, h: 1 });
      img.src = url;
    });
    setImage({ url, ...dims });
    setView(null);
    setStep('match');
    setRows([]);
    setSelected(null);
    setProgress({ p: 0, status: 'starting' });
    try {
      const { rows, prepared } = await recognizeRows(blob, (p, status) => setProgress({ p, status }));
      if (prepared) setView(prepared.crop);
      setRows(rows);
      setAssign(autoAssign(rows));
      if (!rows.length) setError('No writing was found in this photo. Try a sharper, brighter photo, or type the details in.');
    } catch (e) {
      setError('Could not read text from this photo. You can still type the details in. ' + String(e));
    } finally {
      setProgress(null);
      if (input.current) input.current.value = '';
    }
  };

  const setTarget = (id: string, target: Target) => setAssign((a) => ({ ...a, [id]: { ...a[id], target } }));
  const setValue = (id: string, value: string) => setAssign((a) => ({ ...a, [id]: { ...a[id], value } }));
  /** Swap a row's two readings (handwriting reader ↔ first reading) and match the row again. */
  const swapReading = (id: string) => {
    const next = rows.map((r) => (r.id === id && r.firstReading ? { ...r, text: r.firstReading, firstReading: r.text } : r));
    setRows(next);
    const again = autoAssign(next)[id];
    if (again) setAssign((a) => ({ ...a, [id]: again }));
  };

  const selectRow = (id: string) => {
    setSelected(id);
    const el = rowRefs.current[id];
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    el?.querySelector('select')?.focus();
  };

  // cards already on the board with the same first name and surname (or maiden name)
  const matchesFor = (x: Relative) => {
    const f = x.firstName.trim().toLowerCase();
    const sur = [x.surname, x.maidenName].map((v) => v.trim().toLowerCase()).filter(Boolean);
    if (!f || !sur.length) return [];
    return Object.values(tree.people).filter(
      (p) => p.firstName.trim().toLowerCase() === f && [p.surname, p.maidenName].some((v) => sur.includes(v.trim().toLowerCase())),
    );
  };

  const goCheck = () => {
    const r = rows.length ? buildRecord(rows, assign) : emptyRecord();
    // someone already on the board? connect to them rather than making a second card
    r.relatives = r.relatives.map((x) => {
      const m = matchesFor(x);
      return m.length === 1 ? { ...x, action: 'existing', existingId: m[0].id } : x;
    });
    setRec(r);
    setStep('check');
  };

  const setRel = (i: number, patch: Partial<Relative>) =>
    setRec((r) => (r ? { ...r, relatives: r.relatives.map((x, n) => (n === i ? { ...x, ...patch } : x)) } : r));
  const thisName = rec ? [rec.firstName, rec.surname].filter(Boolean).join(' ') || 'this person' : '';
  const roleText = (x: Relative) =>
    x.role === 'spouse' ? `married to ${thisName}`
    : x.role === 'partner' ? `partner of ${thisName}`
    : x.role === 'parent' ? `parent of ${thisName}`
    : x.role === 'child' ? `child of ${thisName}`
    : `no line drawn (brothers and sisters are joined through a parent card); a note says they're ${thisName}'s ${x.label.toLowerCase().replace(/s$/, '')}`;

  const set = (patch: Partial<ParsedRecord>) => setRec((r) => (r ? { ...r, ...patch } : r));

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide photo-import">
        <h2>New card from a photo</h2>
        <ol className="steps" hidden={step === 'download'}>
          <li className={step === 'pick' ? 'on' : ''}>1. Choose photo</li>
          <li className={step === 'match' ? 'on' : ''}>2. Match rows to fields</li>
          <li className={step === 'check' ? 'on' : ''}>3. Check details</li>
        </ol>
        <input ref={input} type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} />

        {step === 'download' && (
          <div className="download-notice">
            <div className="download-icon" aria-hidden="true">
              📶
            </div>
            <div>
              <h3>Use Wi-Fi if you can</h3>
              <p>
                To read handwriting, this needs to download a text reader to your device first: about {READER_DOWNLOAD_MB} MB, the first
                time only. After that it's kept on this device and starts quickly.
              </p>
              <p className="muted small">
                Everything is read on your device: the photo and its text aren't sent anywhere. If you'd rather not download it now,
                click Cancel.
              </p>
              <label className="check">
                <input type="checkbox" checked={dontShow} onChange={(e) => setDontShow(e.target.checked)} /> Don't show this again
              </label>
            </div>
          </div>
        )}

        {step === 'pick' && (
          <div className="ocr-layout">
            <div>
              <ReaderStatus status={reader.status} p={reader.p} />
              <button className="dropzone" onClick={() => input.current?.click()}>
                📷 Choose photo
              </button>
              <p className="muted small">
                The text is read on this device, and the photo is <strong>not saved</strong>.
              </p>
              <p className="muted small">
                Tip: take the photo straight on, in good light, with the whole card in view. The background around the card is
                cropped away automatically. Neat capitals read best.
              </p>
            </div>
            <FormatGuide />
          </div>
        )}

        {step === 'match' && image && (
          <div className="ocr-layout">
            <div className="ocr-left">
              {(() => {
                // show just the card (zoomed in) once it's been found; the whole photo until then
                const v = view ?? { x: 0, y: 0, w: image.w, h: image.h };
                return (
                  <div
                    className="photo-wrap"
                    style={{ aspectRatio: `${v.w} / ${v.h}`, width: `min(100%, ${Math.round((460 * v.w) / v.h)}px)` }}
                  >
                    <img
                      src={image.url}
                      alt="Your photo"
                      className="ocr-photo"
                      style={{
                        width: `${(image.w / v.w) * 100}%`,
                        left: `${(-v.x / v.w) * 100}%`,
                        top: `${(-v.y / v.h) * 100}%`,
                      }}
                    />
                    {rows.map((r) => {
                      const a = assign[r.id];
                      const ignored = (a?.target ?? 'ignore') === 'ignore';
                      const style = {
                        left: `${((r.bbox.x0 - v.x) / v.w) * 100}%`,
                        top: `${((r.bbox.y0 - v.y) / v.h) * 100}%`,
                        width: `${((r.bbox.x1 - r.bbox.x0) / v.w) * 100}%`,
                        height: `${((r.bbox.y1 - r.bbox.y0) / v.h) * 100}%`,
                        '--c': targetColor(a?.target ?? 'ignore'),
                      } as CSSProperties;
                      return (
                        <button
                          key={r.id}
                          className={
                            'row-box' +
                            (selected === r.id ? ' on' : '') +
                            (ignored ? ' ignored' : '') +
                            // label beside the row (cards usually have room on the right); inside it when there isn't
                            ((r.bbox.x1 - v.x) / v.w > 0.78 ? ' label-in' : '')
                          }
                          style={style}
                          onClick={() => selectRow(r.id)}
                          title={`"${r.text}": tap to choose where it goes`}
                          aria-label={`Row: ${r.text}`}
                          data-label={ignored ? undefined : targetLabel(a!.target)}
                        />
                      );
                    })}
                  </div>
                );
              })()}
              {progress && (
                <div className="progress">
                  <div className="bar" style={{ width: `${Math.round(progress.p * 100)}%` }} />
                  <span className="progress-label">
                    <span className="spinner small-spinner" aria-hidden="true" />
                    {progressLabel(progress.status)}… {Math.round(progress.p * 100)}%
                  </span>
                </div>
              )}
              {progress?.status === 'loading handwriting reader' && (
                <p className="muted small">
                  The handwriting reader is loading. The first time takes a little longer (it downloads about {READER_DOWNLOAD_MB} MB);
                  after that it's quick.
                </p>
              )}
              {!progress && (
                <button className="link" onClick={() => input.current?.click()}>
                  Choose a different photo
                </button>
              )}
            </div>

            <div className="ocr-right">
              {error && <p className="warning">{error}</p>}
              {rows.length > 0 && (
                <p className="muted small">
                  Each row found in the photo is listed with where it will go. Tap a row on the photo, or use its dropdown,
                  to put it somewhere else. You can also fix any text that was misread.
                </p>
              )}
              <div className="row-list">
                {rows.map((r) => {
                  const a = assign[r.id] ?? { target: 'ignore' as Target, value: r.text };
                  const isSection = a.target.startsWith('section:');
                  // a relative chosen from the list ("Wife") rather than a typed section title
                  const person = isSection ? PEOPLE.find((w) => w.toLowerCase() === a.target.slice(8).trim().toLowerCase()) : undefined;
                  const isDate = a.target === 'birth' || a.target === 'death';
                  const date = isDate && a.value ? findDate(a.value) : null;
                  return (
                    <div
                      key={r.id}
                      ref={(el) => void (rowRefs.current[r.id] = el)}
                      className={'map-row' + (selected === r.id ? ' on' : '')}
                      style={{ '--c': targetColor(a.target) } as CSSProperties}
                      onFocus={() => setSelected(r.id)}
                    >
                      <div className="map-row-top">
                        <span className="swatch-dot" />
                        <select
                          value={person ? `section:${person}` : isSection ? 'section:' : a.target}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v === 'section:') setTarget(r.id, `section:${sectionTitles.find((t) => !relationOf(t)) ?? 'Notes'}`);
                            else setTarget(r.id, v as Target);
                          }}
                          aria-label="Put this row in"
                        >
                          {(Object.keys(TARGET_LABELS) as (keyof typeof TARGET_LABELS)[]).map((t) => (
                            <option key={t} value={t}>
                              {TARGET_LABELS[t]}
                            </option>
                          ))}
                          <optgroup label="Another person (gets their own card, connected)">
                            {PEOPLE.map((w) => (
                              <option key={w} value={`section:${w}`}>
                                {w}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Other">
                            <option value="section:">A section (choose or type a title)…</option>
                          </optgroup>
                        </select>
                      </div>
                      {isSection && !person && (
                        <LimitedInput max={LIMIT.title}
                          list="photo-section-titles"
                          className="section-title-input"
                          placeholder="Section title, e.g. Place of birth"
                          value={a.target.slice(8)}
                          onChange={(e) => setTarget(r.id, `section:${e.target.value}`)}
                          aria-label="Section title"
                        />
                      )}
                      {isSection && relationOf(a.target.slice(8)) && (
                        <div className="muted small">→ becomes a card of their own, connected to this person</div>
                      )}
                      <LimitedInput max={LIMIT.paragraph} value={a.value} onChange={(e) => setValue(r.id, e.target.value)} aria-label="Text" />
                      {r.firstReading && (
                        <div className="muted small other-reading">
                          Other reading: “{r.firstReading}”{' '}
                          <button type="button" className="link" onClick={() => swapReading(r.id)}>
                            Use this instead
                          </button>
                        </div>
                      )}
                      {date && <div className="muted small">→ {formatDate(date)}</div>}
                      {isDate && a.value && !date && (
                        <div className="warning small">Couldn't read a date here. Fix the text, e.g. 12 March 1891.</div>
                      )}
                    </div>
                  );
                })}
              </div>
              <datalist id="photo-section-titles">
                {sectionTitles.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>
          </div>
        )}

        {step === 'check' && rec && (
          <div className="check-step">
            <p className="muted small">Check the details and fix anything that's wrong. You can add more after the card is made.</p>
            {(() => {
              const same = matchesFor({ firstName: rec.firstName, surname: rec.surname, maidenName: rec.maidenName } as Relative);
              return same.length > 0 ? (
                <p className="warning small">
                  {same.map(displayName).join(', ')} {same.length === 1 ? 'is' : 'are'} already on the board. If this is the same
                  person, cancel and add the details to {same.length === 1 ? 'that card' : 'their card'} instead.
                </p>
              ) : null;
            })()}
            <div className="row2">
              <div className="field">
                <label>First name</label>
                <LimitedInput max={LIMIT.name} value={rec.firstName} onChange={(e) => set({ firstName: e.target.value })} />
              </div>
              <div className="field">
                <label>Middle name(s)</label>
                <LimitedInput max={LIMIT.name} value={rec.middleName} onChange={(e) => set({ middleName: e.target.value })} />
              </div>
            </div>
            <div className="row2">
              <div className="field">
                <label>Surname</label>
                <LimitedInput max={LIMIT.name} value={rec.surname} onChange={(e) => set({ surname: e.target.value })} />
              </div>
              <div className="field">
                <label>Maiden name</label>
                <LimitedInput max={LIMIT.name} value={rec.maidenName} onChange={(e) => set({ maidenName: e.target.value })} />
              </div>
            </div>
            <div className="row2">
              <div className="field">
                <label>Known as (nickname)</label>
                <LimitedInput max={LIMIT.name} value={rec.knownAs} onChange={(e) => set({ knownAs: e.target.value })} />
              </div>
              <div className="field">
                <label>Gender</label>
                <select value={rec.gender} onChange={(e) => set({ gender: e.target.value as Gender })}>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="other">Other</option>
                  <option value="unknown">Unknown</option>
                </select>
              </div>
            </div>
            <div className="row2">
              <div className="field">
                <label>Birth date</label>
                <FuzzyDateInput value={rec.birth} onChange={(birth) => set({ birth })} />
              </div>
              <div className="field">
                <label>Death date</label>
                <FuzzyDateInput value={rec.death} onChange={(death) => set({ death })} />
              </div>
            </div>
            {rec.relatives.length > 0 && (
              <div className="field relatives">
                <label>People named on this card</label>
                {rec.relatives.map((x, i) => {
                  const matches = matchesFor(x);
                  return (
                    <div key={i} className="relative-row">
                      <div className="relative-head">
                        <strong>{x.label}</strong>
                        <select
                          value={x.action === 'existing' ? `existing:${x.existingId}` : x.action}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v.startsWith('existing:')) setRel(i, { action: 'existing', existingId: v.slice(9) });
                            else setRel(i, { action: v as Relative['action'], existingId: undefined });
                          }}
                          aria-label={`What to do with ${x.label}`}
                        >
                          <option value="new">Make a new card</option>
                          {matches.map((m) => (
                            <option key={m.id} value={`existing:${m.id}`}>
                              Connect to {displayName(m)} (already on the board)
                            </option>
                          ))}
                          <option value="note">Just keep as a note on this card</option>
                        </select>
                      </div>
                      {x.action !== 'existing' && (
                        <div className="row3">
                          <LimitedInput max={LIMIT.name} value={x.firstName} placeholder="First name" aria-label="First name" onChange={(e) => setRel(i, { firstName: e.target.value })} />
                          <LimitedInput max={LIMIT.name} value={x.surname} placeholder="Surname" aria-label="Surname" onChange={(e) => setRel(i, { surname: e.target.value })} />
                          <LimitedInput max={LIMIT.name} value={x.maidenName} placeholder="Maiden name" aria-label="Maiden name" onChange={(e) => setRel(i, { maidenName: e.target.value })} />
                          <LimitedInput max={LIMIT.name} value={x.knownAs} placeholder="Known as (nickname)" aria-label="Known as (nickname)" onChange={(e) => setRel(i, { knownAs: e.target.value })} />
                        </div>
                      )}
                      {x.action !== 'note' && (
                        <p className="muted small">
                          {x.gender !== 'unknown' && `${x.gender === 'female' ? 'Female' : 'Male'} · `}
                          {roleText(x)}
                          {x.notes && ' · other details go in a Notes section'}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {(rec.jobs.length > 0 || rec.sections.length > 0) && (
              <div className="field">
                <label>Also adding</label>
                <ul className="also-list">
                  {rec.jobs.map((j, n) => (
                    <li key={'j' + n}>
                      <strong>Job:</strong> {j}
                    </li>
                  ))}
                  {rec.sections.map((s, n) => (
                    <li key={'s' + n}>
                      <strong>{s.title}:</strong> {s.text}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
          <span className="spacer" />
          {step === 'download' && (
            <button className="primary" onClick={acceptDownload}>
              Continue
            </button>
          )}
          {step === 'match' && <button onClick={() => setStep('pick')}>← Back</button>}
          {step === 'check' && rows.length > 0 && <button onClick={() => setStep('match')}>← Back to rows</button>}
          {step === 'pick' && (
            <button onClick={goCheck} title="Skip the photo and type the details">
              Type details instead
            </button>
          )}
          {step === 'match' && (
            <button className="primary" disabled={!!progress} onClick={goCheck}>
              Next: check details →
            </button>
          )}
          {step === 'check' && (
            <button
              className="primary"
              disabled={creating}
              onClick={async () => {
                if (!rec) return;
                setCreating(true);
                try {
                  await onCreate(rec, image ? photo : null);
                } finally {
                  setCreating(false);
                }
              }}
            >
              {creating ? 'Saving the photo…' : 'Create card'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Two ways to lay out a card so the text reader understands it. */
function FormatGuide() {
  return (
    <div className="format-guide">
      <h4>Two ways to write your card</h4>
      <div className="guide-two">
        <div>
          <div className="guide-label">A. With labels (matched automatically)</div>
          <div className="example-card" aria-label="Example card with labels">
            <div><b>Name:</b> MARGARET ELLEN DOYLE</div>
            <div><b>Née:</b> O'BRIEN</div>
            <div><b>Gender:</b> F</div>
            <div><b>Born:</b> 12 MARCH 1891</div>
            <div><b>Died:</b> ABT 1962</div>
            <div><b>Place of birth:</b> CORK</div>
          </div>
        </div>
        <div>
          <div className="guide-label">B. One item per row (you check the match)</div>
          <div className="example-card" aria-label="Example card with one item per row">
            <div>MARGARET ELLEN DOYLE</div>
            <div>NÉE O'BRIEN</div>
            <div>F</div>
            <div>12 MARCH 1891</div>
            <div>ABT 1962</div>
          </div>
        </div>
      </div>
      <ul className="small">
        <li>Clear <strong>block capitals</strong>, one item per line.</li>
        <li>
          Any other label becomes a section: <code>PLACE OF BIRTH: CORK</code> adds a "Place of birth" section.
        </li>
        <li>
          Dates like <code>12 MARCH 1891</code>, <code>12/03/1891</code> (day first), <code>MARCH 1891</code> or{' '}
          <code>1891</code>. Put <code>ABT</code> or <code>C.</code> in front of an estimated date.
        </li>
        <li>Photograph the card flat, in good light, filling the frame.</li>
      </ul>
      <a className="link-btn" href={`${import.meta.env.BASE_URL}card-template.html`} target="_blank" rel="noreferrer">
        🖨 Print blank cards
      </a>
    </div>
  );
}

/** What the photo step is doing, in words. */
function progressLabel(status: string): string {
  if (status === 'preparing photo') return 'Finding the card';
  if (status === 'recognizing text') return 'Finding the rows of writing';
  if (status === 'loading handwriting reader') return 'Loading the handwriting reader';
  if (status === 'reading handwriting') return 'Reading the handwriting';
  return 'Loading text reader';
}

/** While a photo is being chosen: whether the handwriting reader is still loading. */
function ReaderStatus({ status, p }: { status: string; p: number }) {
  if (status === 'loading')
    return (
      <div className="reader-status" role="status">
        <span className="spinner small-spinner" aria-hidden="true" />
        <span>
          Loading the handwriting reader… {Math.round(p * 100)}%
          <span className="muted small"> The first time takes a little longer. You can choose your photo meanwhile.</span>
        </span>
      </div>
    );
  if (status === 'ready') return <div className="reader-status ready muted small">✓ Handwriting reader ready</div>;
  if (status === 'failed')
    return <div className="reader-status muted small">The handwriting reader couldn't load; the basic text reader will be used.</div>;
  return null;
}
