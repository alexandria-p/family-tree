import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useBoard } from '../context';
import { allSectionTitles, formatDate } from '../model';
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
  type Target,
} from '../ocr';
import type { Gender } from '../types';
import { FuzzyDateInput } from './FuzzyDateInput';

type Step = 'pick' | 'match' | 'check';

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
export function PhotoImportDialog({ onCreate, onClose }: { onCreate: (r: ParsedRecord) => void; onClose: () => void }) {
  const { tree } = useBoard();
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>('pick');
  const [image, setImage] = useState<{ url: string; w: number; h: number } | null>(null);
  /** the part of the photo shown: the card, once it's been found */
  const [view, setView] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [progress, setProgress] = useState<{ p: number; status: string } | null>(null);
  const [rows, setRows] = useState<OcrRow[]>([]);
  const [assign, setAssign] = useState<Record<string, Assignment>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [rec, setRec] = useState<ParsedRecord | null>(null);
  const [error, setError] = useState('');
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

  const selectRow = (id: string) => {
    setSelected(id);
    const el = rowRefs.current[id];
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    el?.querySelector('select')?.focus();
  };

  const goCheck = () => {
    setRec(rows.length ? buildRecord(rows, assign) : emptyRecord());
    setStep('check');
  };

  const set = (patch: Partial<ParsedRecord>) => setRec((r) => (r ? { ...r, ...patch } : r));

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide photo-import">
        <h2>New card from a photo</h2>
        <ol className="steps">
          <li className={step === 'pick' ? 'on' : ''}>1. Choose photo</li>
          <li className={step === 'match' ? 'on' : ''}>2. Match rows to fields</li>
          <li className={step === 'check' ? 'on' : ''}>3. Check details</li>
        </ol>
        <input ref={input} type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} />

        {step === 'pick' && (
          <div className="ocr-layout">
            <div>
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
                  <span>
                    {progress.status === 'recognizing text' ? 'Reading text' : progress.status === 'preparing photo' ? 'Finding the card' : 'Loading text reader'}… {Math.round(progress.p * 100)}%
                  </span>
                </div>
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
                          value={isSection ? 'section:' : a.target}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v === 'section:') setTarget(r.id, `section:${sectionTitles[0] ?? 'Notes'}`);
                            else setTarget(r.id, v as Target);
                          }}
                          aria-label="Put this row in"
                        >
                          {(Object.keys(TARGET_LABELS) as (keyof typeof TARGET_LABELS)[]).map((t) => (
                            <option key={t} value={t}>
                              {TARGET_LABELS[t]}
                            </option>
                          ))}
                          <option value="section:">A section (choose or type a title)…</option>
                        </select>
                      </div>
                      {isSection && (
                        <input
                          list="photo-section-titles"
                          className="section-title-input"
                          placeholder="Section title, e.g. Place of birth"
                          value={a.target.slice(8)}
                          onChange={(e) => setTarget(r.id, `section:${e.target.value}`)}
                          aria-label="Section title"
                        />
                      )}
                      <input value={a.value} onChange={(e) => setValue(r.id, e.target.value)} aria-label="Text" />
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
            <div className="row2">
              <div className="field">
                <label>First name</label>
                <input value={rec.firstName} onChange={(e) => set({ firstName: e.target.value })} />
              </div>
              <div className="field">
                <label>Middle name(s)</label>
                <input value={rec.middleName} onChange={(e) => set({ middleName: e.target.value })} />
              </div>
            </div>
            <div className="row2">
              <div className="field">
                <label>Surname</label>
                <input value={rec.surname} onChange={(e) => set({ surname: e.target.value })} />
              </div>
              <div className="field">
                <label>Maiden name</label>
                <input value={rec.maidenName} onChange={(e) => set({ maidenName: e.target.value })} />
              </div>
            </div>
            <div className="row2">
              <div className="field">
                <label>Known as (nickname)</label>
                <input value={rec.knownAs} onChange={(e) => set({ knownAs: e.target.value })} />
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
            <button className="primary" onClick={() => rec && onCreate(rec)}>
              Create card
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
