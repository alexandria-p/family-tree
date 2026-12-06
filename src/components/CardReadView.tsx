import { useState, type ReactNode } from 'react';
import { useBoard } from '../context';
import {
  dateKey,
  displayName,
  docIcon,
  docSections,
  endReasonLabel,
  formatDate,
  immediateFamily,
  isImage,
  otherSide,
  personDocs,
  unionsOf,
  unionTitle,
  viewFileId,
  type ShownDoc,
} from '../model';
import { useFileUrl } from '../storage';
import type { Person, SectionField } from '../types';
import { DocPreview } from './DocPreview';

/**
 * A card to read rather than edit: everything filled in, laid out as text, with nothing to type into or click
 * by mistake. Names of relatives open their cards; pictures and documents open a preview.
 */
export function CardReadView({ person }: { person: Person }) {
  const { tree, focusPerson, openPerson } = useBoard();
  const [preview, setPreview] = useState<ShownDoc | null>(null);
  const docs = personDocs(tree, person);
  const go = (id: string) => {
    focusPerson(id);
    openPerson(id);
  };
  const nameLink = (id: string) => (
    <button className="link read-person" onClick={() => go(id)}>
      {displayName(tree.people[id])}
    </button>
  );

  const gender = { female: 'Female', male: 'Male', other: 'Other', unknown: '' }[person.gender];
  const details: [string, ReactNode][] = [
    ['Name', [person.firstName, person.middleName, person.surname].filter(Boolean).join(' ')],
    ['Known as', person.knownAs],
    ['Maiden name', person.maidenName],
    ['Gender', gender],
    ['Born', formatDate(person.birth)],
    ['Died', formatDate(person.death)],
  ];
  const family = immediateFamily(tree, person.id);
  const unions = unionsOf(tree, person.id).sort((a, b) => dateKey(a.start) - dateKey(b.start));
  const jobs = person.jobs.filter((j) => j.title.trim());
  const sections = person.sections.filter((s) => s.title.trim() || s.text.trim() || (s.fields ?? []).some(filled));

  // documents grouped as in the Documents section (one in several sections is listed under each)
  const groups = new Map<string, ShownDoc[]>();
  for (const d of docs) for (const k of docSections(d).length ? docSections(d) : ['']) groups.set(k, [...(groups.get(k) ?? []), d]);
  const ordered = [...groups.entries()].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));

  return (
    <div className="read-view">
      <section className="read-section">
        <h3>Details</h3>
        <dl className="read-facts">
          {details
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>
      </section>

      {family.length > 0 && (
        <section className="read-section">
          <h3>Immediate family</h3>
          <dl className="read-facts">
            {family.map((g) => (
              <div key={g.label}>
                <dt>{g.label}</dt>
                <dd className="read-people">
                  {g.people.map(({ id, role }) => (
                    <div key={id + role}>
                      {nameLink(id)} <span className="muted small">· {role}</span>
                    </div>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {unions.length > 0 && (
        <section className="read-section">
          <h3>Marriages & relationships</h3>
          <ul className="read-list">
            {unions.map((u) => (
              <li key={u.id}>
                <strong>{unionTitle(u)}</strong> — {nameLink(otherSide(u, person.id))}
                <div className="muted small">
                  {[
                    formatDate(u.start) && `${u.unionKind === 'married' ? 'Married' : 'From'} ${formatDate(u.start)}`,
                    u.endReason && `${endReasonLabel[u.endReason]}${formatDate(u.end) ? ` ${formatDate(u.end)}` : ''}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {jobs.length > 0 && (
        <section className="read-section">
          <h3>Jobs</h3>
          <ul className="read-list">
            {jobs.map((j) => (
              <li key={j.id}>
                {j.title}
                {(formatDate(j.start) || formatDate(j.end)) && (
                  <span className="muted small">
                    {' '}
                    · {formatDate(j.start) || '?'} – {formatDate(j.end) || ''}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {sections.map((s) => (
        <section key={s.id} className="read-section">
          <h3>{s.title || 'Untitled section'}</h3>
          {s.text.trim() && <p className="read-text">{s.text}</p>}
          {(s.fields ?? []).some(filled) && (
            <dl className="read-facts">
              {(s.fields ?? []).filter(filled).map((f) => (
                <div key={f.id}>
                  <dt>{f.label || 'Untitled field'}</dt>
                  <dd>
                    <FieldValue field={f} docs={docs} onPreview={setPreview} />
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      ))}

      {docs.length > 0 && (
        <section className="read-section">
          <h3>Documents</h3>
          {ordered.map(([group, ds]) => (
            <div key={group || '__none'} className="read-doc-group">
              {groups.size > 1 && <h4>{group || 'Not in a section'}</h4>}
              {ds.map((d) => (
                <ReadDoc key={d.id} doc={d} onPreview={setPreview} />
              ))}
            </div>
          ))}
        </section>
      )}

      {preview && <DocPreview doc={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

const filled = (f: SectionField) => !!(f.text?.trim() || formatDate(f.date) || f.docId);

function FieldValue({ field: f, docs, onPreview }: { field: SectionField; docs: ShownDoc[]; onPreview: (d: ShownDoc) => void }) {
  if (f.type === 'date') return <>{formatDate(f.date)}</>;
  if (f.type === 'photo' || f.type === 'attachment') {
    const d = docs.find((x) => x.id === f.docId);
    return d ? <ReadDoc doc={d} onPreview={onPreview} compact /> : null;
  }
  return <span className="read-text">{f.text}</span>;
}

function ReadDoc({ doc, onPreview, compact = false }: { doc: ShownDoc; onPreview: (d: ShownDoc) => void; compact?: boolean }) {
  const url = useFileUrl(viewFileId(doc));
  return (
    <div className={'read-doc' + (compact ? ' compact' : '')}>
      <button
        type="button"
        className="doc-thumb"
        disabled={!doc.fileId}
        onClick={() => onPreview(doc)}
        title={doc.fileId ? 'Preview' : 'No file uploaded yet'}
      >
        {isImage(doc.mime) && url ? <img src={url} alt="" /> : <span>{docIcon(doc)}</span>}
        {!doc.fileId && (
          <span className="doc-missing" aria-hidden="true">
            !
          </span>
        )}
      </button>
      <div>
        <div className="doc-name">{doc.name || doc.fileName || 'Untitled document'}</div>
        <div className="muted small">
          {[formatDate(doc.date), !doc.fileId && 'No file uploaded yet', doc.from && `from ${doc.from.name}'s card`].filter(Boolean).join(' · ')}
        </div>
        {!compact && doc.note && <p className="doc-note small">{doc.note}</p>}
      </div>
    </div>
  );
}

