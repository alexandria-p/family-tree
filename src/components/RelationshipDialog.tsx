import { useMemo, useState } from 'react';
import { useBoard, type RelDialogState } from '../context';
import {
  displayName,
  endReasonLabel,
  partnerSubtypeLabel,
  parentsOf,
  uid,
} from '../model';
import type { EndReason, FuzzyDate, PartnerSubtype, Relationship, UnionKind } from '../types';
import { FuzzyDateInput } from './FuzzyDateInput';
import { confirmAction } from './ConfirmDialog';

type Choice = 'parent-ab' | 'parent-ba' | UnionKind;

interface Draft {
  aId: string;
  bId: string;
  choice: Choice;
  partnerSubtype: PartnerSubtype;
  start: FuzzyDate;
  end: FuzzyDate;
  endReason: EndReason;
}

export function RelationshipDialog({ state, onClose }: { state: RelDialogState; onClose: () => void }) {
  const { tree, updateRelationships } = useBoard();

  const existing = state.mode === 'edit' ? tree.relationships.find((r) => r.id === state.relId) : undefined;

  const [d, setD] = useState<Draft>(() => {
    if (existing?.kind === 'parent')
      return { aId: existing.parentId, bId: existing.childId, choice: 'parent-ab', partnerSubtype: '', start: {}, end: {}, endReason: '' };
    if (existing?.kind === 'union')
      return {
        aId: existing.aId,
        bId: existing.bId,
        choice: existing.unionKind,
        partnerSubtype: existing.partnerSubtype,
        start: existing.start,
        end: existing.end,
        endReason: existing.endReason,
      };
    const s = state as Extract<RelDialogState, { mode: 'create' }>;
    return { aId: s.aId, bId: s.bId ?? '', choice: 'married', partnerSubtype: '', start: {}, end: {}, endReason: '' };
  });
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));

  const people = useMemo(
    () => Object.values(tree.people).sort((x, y) => displayName(x).localeCompare(displayName(y))),
    [tree.people],
  );
  const a = tree.people[d.aId];
  const b = tree.people[d.bId];
  const isUnion = d.choice === 'married' || d.choice === 'unmarried' || d.choice === 'partner';
  const nameA = displayName(a);
  const nameB = b ? displayName(b) : 'the other person';

  let warning = '';
  if (d.aId && d.aId === d.bId) warning = 'A person cannot be related to themselves.';
  else if (!isUnion && b && a) {
    const [parent, child] = d.choice === 'parent-ab' ? [d.aId, d.bId] : [d.bId, d.aId];
    const ps = parentsOf(tree, child).filter((x) => x !== parent);
    if (!existing && parentsOf(tree, child).includes(parent)) warning = 'This parent link already exists.';
    else if (ps.length >= 2) warning = `${displayName(tree.people[child])} already has two parents recorded.`;
  }

  const save = () => {
    if (!d.bId || d.aId === d.bId) return;
    const id = existing?.id ?? uid();
    let rel: Relationship;
    if (isUnion) {
      rel = {
        id,
        kind: 'union',
        aId: d.aId,
        bId: d.bId,
        unionKind: d.choice as UnionKind,
        partnerSubtype: d.choice === 'partner' ? d.partnerSubtype : '',
        start: d.start,
        end: d.endReason ? d.end : {},
        endReason: d.endReason,
        route: existing?.kind === 'union' ? existing.route : undefined,
      };
    } else {
      const [parentId, childId] = d.choice === 'parent-ab' ? [d.aId, d.bId] : [d.bId, d.aId];
      rel = { id, kind: 'parent', parentId, childId, route: existing?.kind === 'parent' ? existing.route : undefined };
    }
    updateRelationships((rels) => (existing ? rels.map((r) => (r.id === id ? rel : r)) : [...rels, rel]));
    onClose();
  };

  const remove = async () => {
    if (!existing) return;
    if (!(await confirmAction({ title: 'Are you sure you want to delete this relationship?', message: 'The line between these cards will be removed. You can put it back from Advanced → Recycle bin for 30 days.', confirmLabel: 'Delete relationship' })))
      return;
    updateRelationships((rels) => rels.filter((r) => r.id !== existing.id));
    onClose();
  };

  // A parent link can't be turned into a union (or vice versa) while editing — delete and re-add instead.
  const choices: { value: Choice; label: string }[] = [
    ...(!existing || existing.kind === 'parent'
      ? [
          { value: 'parent-ab' as Choice, label: `${nameA} is a parent of ${nameB}` },
          { value: 'parent-ba' as Choice, label: `${nameB} is a parent of ${nameA}` },
        ]
      : []),
    ...(!existing || existing.kind === 'union'
      ? [
          { value: 'married' as Choice, label: 'Married' },
          { value: 'unmarried' as Choice, label: 'Unmarried couple / de facto' },
          { value: 'partner' as Choice, label: 'Partner (not married)' },
        ]
      : []),
  ];

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Relationship">
        <h2>{existing ? 'Edit relationship' : 'New relationship'}</h2>

        <div className="row2">
          <div className="field">
            <label>Person</label>
            <div className="static">{nameA}</div>
          </div>
          <div className="field">
            <label>Related to</label>
            {existing || (state.mode === 'create' && state.bId) ? (
              <div className="static">{nameB}</div>
            ) : (
              <select value={d.bId} onChange={(e) => set({ bId: e.target.value })}>
                <option value="">Choose a person…</option>
                {people
                  .filter((p) => p.id !== d.aId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {displayName(p)}
                    </option>
                  ))}
              </select>
            )}
          </div>
        </div>

        <div className="field">
          <label>Relationship</label>
          <div className="radio-list">
            {choices.map((c) => (
              <label key={c.value} className={d.choice === c.value ? 'on' : ''}>
                <input type="radio" name="rel" checked={d.choice === c.value} onChange={() => set({ choice: c.value })} />
                {c.label}
              </label>
            ))}
          </div>
        </div>

        {d.choice === 'partner' && (
          <div className="field">
            <label>Kind of partnership (optional)</label>
            <select value={d.partnerSubtype} onChange={(e) => set({ partnerSubtype: e.target.value as PartnerSubtype })}>
              {(Object.keys(partnerSubtypeLabel) as PartnerSubtype[]).map((k) => (
                <option key={k} value={k}>
                  {partnerSubtypeLabel[k]}
                </option>
              ))}
            </select>
          </div>
        )}

        {isUnion && (
          <>
            <div className="field">
              <label>{d.choice === 'married' ? 'Marriage date' : 'Relationship start'}</label>
              <FuzzyDateInput value={d.start} onChange={(start) => set({ start })} />
            </div>
            <div className="field">
              <label>How it ended</label>
              <select value={d.endReason} onChange={(e) => set({ endReason: e.target.value as EndReason })}>
                {(Object.keys(endReasonLabel) as EndReason[]).map((k) => (
                  <option key={k} value={k}>
                    {endReasonLabel[k]}
                  </option>
                ))}
              </select>
            </div>
            {d.endReason && (
              <div className="field">
                <label>
                  {d.endReason === 'divorced' ? 'Divorce date' : d.endReason === 'widowed' ? 'Date of death' : 'End date'}
                </label>
                <FuzzyDateInput value={d.end} onChange={(end) => set({ end })} />
              </div>
            )}
          </>
        )}

        {warning && <p className="warning">{warning}</p>}

        <div className="modal-actions">
          {existing && (
            <button className="danger" onClick={remove}>
              Delete relationship
            </button>
          )}
          <span className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={save} disabled={!d.bId || d.aId === d.bId}>
            {existing ? 'Save' : 'Add relationship'}
          </button>
        </div>
      </div>
    </div>
  );
}
