import { useEffect, useState } from 'react';
import { useBoard } from '../context';
import { displayName } from '../model';
import { sampleTree } from '../sample';
import { exportTree, localStorageAdapter, storage } from '../storage';
import type { Person, Relationship, SectionTemplate, Tree } from '../types';

const DONE_KEY = 'ft-local-cards-done';

/** People in the browser's old tree, minus the example cards everyone was given at first. */
function ownCards(t: Tree): Tree | null {
  const example = new Set(Object.values(sampleTree().people).map((p) => `${p.firstName}|${p.surname}`));
  const people = Object.values(t.people).filter((p) => !example.has(`${p.firstName}|${p.surname}`));
  if (!people.length) return null;
  const ids = new Set(people.map((p) => p.id));
  const relationships = t.relationships.filter((r) => (r.kind === 'parent' ? ids.has(r.parentId) && ids.has(r.childId) : ids.has(r.aId) && ids.has(r.bId)));
  const used = new Set(people.flatMap((p) => p.sections.map((s) => s.templateId).filter(Boolean)));
  const templates = (t.templates ?? []).filter((x) => used.has(x.id));
  return { version: 1, people: Object.fromEntries(people.map((p) => [p.id, p])), relationships, templates };
}

/**
 * Before the tree was shared, cards were saved in each person's own browser. If this browser still has some
 * (other than the example cards), offer to add them to the shared tree, or to download them.
 */
export function LocalCardsOffer() {
  const { tree, addPerson, updateRelationships, updateBoard } = useBoard();
  const [found, setFound] = useState<Tree | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (localStorage.getItem(DONE_KEY)) return;
    localStorageAdapter
      .loadTree()
      .then((t) => t && setFound(ownCards(t)))
      .catch(() => {});
  }, []);

  if (!found) return null;
  const people = Object.values(found.people);
  const finish = () => {
    localStorage.setItem(DONE_KEY, new Date().toISOString());
    setFound(null);
  };

  const download = async () => {
    const blob = await exportTree(found, localStorageAdapter);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `family-tree-cards-from-this-browser-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const add = async () => {
    setBusy(true);
    setError('');
    try {
      // files first, so the cards never point at a file that isn't uploaded
      for (const p of people)
        for (const d of p.documents) {
          for (const id of [d.fileId, d.thumbId]) {
            if (!id) continue;
            const blob = await localStorageAdapter.getFile(id);
            if (blob) await storage.putFile(id, blob);
          }
        }
      // place them to the right of the cards already on the board
      const xs = Object.values(tree.people).map((p) => p.position.x);
      const dx = xs.length ? Math.max(...xs) + 450 - Math.min(...people.map((p) => p.position.x)) : 0;
      const taken = new Set(Object.keys(tree.people));
      for (const p of people) if (!taken.has(p.id)) addPerson({ ...p, position: { x: p.position.x + dx, y: p.position.y } } as Person);
      const haveRels = new Set(tree.relationships.map((r) => r.id));
      const rels: Relationship[] = found.relationships.filter((r) => !haveRels.has(r.id));
      if (rels.length) updateRelationships((rs) => [...rs, ...rels], { place: false });
      const haveTpl = new Set((tree.templates ?? []).map((t) => t.id));
      const tpls: SectionTemplate[] = (found.templates ?? []).filter((t) => !haveTpl.has(t.id));
      if (tpls.length) updateBoard((t) => void (t.templates = [...(t.templates ?? []), ...tpls]));
      finish();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const names = people.slice(0, 4).map(displayName).join(', ') + (people.length > 4 ? ` and ${people.length - 4} more` : '');
  return (
    <div className="local-offer" role="dialog" aria-label="Cards saved in this browser">
      <p>
        <b>
          {people.length} card{people.length === 1 ? ' was' : 's were'} saved only in this browser
        </b>{' '}
        before the family tree was shared: {names}. Add {people.length === 1 ? 'it' : 'them'} to the shared tree so everyone can see{' '}
        {people.length === 1 ? 'it' : 'them'}?
      </p>
      {error && <p className="auth-error">{error}</p>}
      <div className="actions">
        <button className="primary" onClick={add} disabled={busy}>
          {busy ? 'Adding…' : 'Add to the shared tree'}
        </button>
        <button onClick={download} disabled={busy}>
          Download a copy
        </button>
        <button onClick={finish} disabled={busy} title="Don't ask again in this browser (the cards stay saved in this browser)">
          No thanks
        </button>
      </div>
    </div>
  );
}
