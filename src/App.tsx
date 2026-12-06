import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  ConnectionMode,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type NodeChangeset,
  type OnNodeDrag,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './styles.css';

import { loadMe, useCollab, type Me, type Op } from './collab';
import { BoardContext, type BoardCtx, type RelDialogState } from './context';
import { allFieldLabels, allJobTitles, allSectionTitles, displayName, newPerson, uid, unionEdgeLabel } from './model';
import { exportTree, importTree, storage } from './storage';
import { sampleTree } from './sample';
import type { EdgeRoute, ParentLink, Person, Relationship, Tree, Union } from './types';
import type { ParsedRecord } from './ocr';
import { useIsTouch, useMediaQuery } from './useMedia';
import { PersonCard, type PersonNode } from './components/PersonCard';
import { DetailPanel } from './components/DetailPanel';
import { RelationshipDialog } from './components/RelationshipDialog';
import { PhotoImportDialog } from './components/PhotoImportDialog';
import { ProfileDialog } from './components/ProfileDialog';
import { TutorialDialog } from './components/TutorialDialog';
import { TemplatesDialog } from './components/TemplatesDialog';
import { ConfirmHost } from './components/ConfirmDialog';
import { AdvancedMenu } from './components/AdvancedMenu';
import { TUTORIAL_SEEN_KEY } from './tutorial';
import { Avatar, PeerCursors } from './components/Presence';
import { CoupleEdge, FamilyEdge } from './components/FamilyEdge';

const AUTOSAVE_MS = 15_000;
const CARD_W = 230;
const CARD_H = 92;
const nodeTypes = { person: PersonCard };
const edgeTypes = { family: FamilyEdge, couple: CoupleEdge };

type SaveState = { status: 'saved' | 'dirty' | 'saving' | 'error'; at?: Date };

export default function App() {
  return (
    <ReactFlowProvider>
      <Board />
    </ReactFlowProvider>
  );
}

function Board() {
  const rf = useReactFlow();
  const isTouch = useIsTouch();
  const isPhone = useMediaQuery('(max-width: 640px)');
  const [me, setMe] = useState<Me | null>(() => loadMe());
  const [editingProfile, setEditingProfile] = useState(false);
  const [tree, setTreeState] = useState<Tree | null>(null);
  const treeRef = useRef<Tree | null>(null);
  const dirty = useRef(false);
  const [save, setSave] = useState<SaveState>({ status: 'saved' });
  const [openPersonId, setOpenPersonId] = useState<string | null>(null);
  const [relDialog, setRelDialog] = useState<RelDialogState | null>(null);
  const [photoOpen, setPhotoOpen] = useState(false);
  // shown automatically the first time someone uses the app in this browser
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(() => !localStorage.getItem(TUTORIAL_SEEN_KEY));
  const [nodes, setNodes] = useState<PersonNode[]>([]);

  const commit = useCallback((next: Tree) => {
    treeRef.current = next;
    setTreeState(next);
    dirty.current = true;
    setSave((s) => (s.status === 'saving' ? s : { ...s, status: 'dirty' }));
  }, []);

  // ---------- remote changes from collaborators ----------
  const applyRemote = useCallback(
    (op: Op) => {
      const cur = treeRef.current;
      if (!cur && op.type !== 'tree') return;
      if (op.type === 'tree') return commit(op.tree);
      if (op.type === 'person') return commit({ ...cur!, people: { ...cur!.people, [op.person.id]: op.person } });
      if (op.type === 'person-delete') {
        const { [op.id]: _gone, ...people } = cur!.people;
        setOpenPersonId((o) => (o === op.id ? null : o));
        return commit({ ...cur!, people });
      }
      if (op.type === 'relationships') return commit({ ...cur!, relationships: op.relationships });
      if (op.type === 'bulk') {
        const people = { ...cur!.people };
        op.people.forEach((p) => people[p.id] && (people[p.id] = p));
        return commit({ ...cur!, people, templates: op.templates });
      }
    },
    [commit],
  );
  const { peers, updatePresence, sendOp } = useCollab(me, applyRemote, () => treeRef.current);

  // ---------- load + autosave ----------
  useEffect(() => {
    storage.loadTree().then((t) => {
      if (treeRef.current) return; // a collaborator already sent us the live tree
      const initial = t ?? sampleTree();
      treeRef.current = initial;
      setTreeState(initial);
      if (!t) {
        dirty.current = true;
        setSave({ status: 'dirty' });
      }
    });
  }, []);

  const saveNow = useCallback(async () => {
    if (!dirty.current || !treeRef.current) return;
    dirty.current = false;
    setSave({ status: 'saving' });
    try {
      await storage.saveTree(treeRef.current);
      setSave({ status: dirty.current ? 'dirty' : 'saved', at: new Date() });
    } catch (e) {
      console.error(e);
      dirty.current = true;
      setSave({ status: 'error' });
    }
  }, []);

  useEffect(() => {
    const id = window.setInterval(saveNow, AUTOSAVE_MS);
    const onHide = () => document.visibilityState === 'hidden' && saveNow();
    document.addEventListener('visibilitychange', onHide);
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current) {
        saveNow();
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', warn);
    };
  }, [saveNow]);

  // ---------- local mutations (also broadcast to collaborators) ----------
  const updatePerson = useCallback(
    (id: string, fn: (p: Person) => void) => {
      const cur = treeRef.current;
      if (!cur?.people[id]) return;
      const p = structuredClone(cur.people[id]);
      fn(p);
      commit({ ...cur, people: { ...cur.people, [id]: p } });
      sendOp({ type: 'person', person: p });
    },
    [commit, sendOp],
  );

  const addPerson = useCallback(
    (p: Person) => {
      const cur = treeRef.current!;
      commit({ ...cur, people: { ...cur.people, [p.id]: p } });
      sendOp({ type: 'person', person: p });
    },
    [commit, sendOp],
  );

  /** Change templates and/or several people at once (only changed people are sent to collaborators). */
  const updateBoard = useCallback(
    (fn: (t: Tree) => void) => {
      const cur = treeRef.current!;
      const draft: Tree = { ...cur, people: structuredClone(cur.people), templates: structuredClone(cur.templates ?? []) };
      fn(draft);
      const changed = Object.values(draft.people).filter((p) => cur.people[p.id] && JSON.stringify(p) !== JSON.stringify(cur.people[p.id]));
      const people = { ...cur.people };
      changed.forEach((p) => (people[p.id] = p));
      commit({ ...cur, people, templates: draft.templates });
      sendOp({ type: 'bulk', people: changed, templates: draft.templates ?? [] });
    },
    [commit, sendOp],
  );

  const updateRelationships = useCallback(
    (fn: (r: Relationship[]) => Relationship[]) => {
      const cur = treeRef.current!;
      const relationships = fn(cur.relationships);
      commit({ ...cur, relationships });
      sendOp({ type: 'relationships', relationships });
    },
    [commit, sendOp],
  );

  const updateRoute = useCallback(
    (relId: string, patch: Partial<EdgeRoute>) =>
      updateRelationships((rels) =>
        rels.map((r) => {
          if (r.id !== relId) return r;
          const route = { ...r.route, ...patch };
          (Object.keys(route) as (keyof EdgeRoute)[]).forEach((k) => route[k] === undefined && delete route[k]);
          return { ...r, route: Object.keys(route).length ? route : undefined };
        }),
      ),
    [updateRelationships],
  );

  const deletePerson = useCallback(
    (id: string) => {
      const cur = treeRef.current!;
      const victim = cur.people[id];
      const { [id]: _gone, ...people } = cur.people;
      const relationships = cur.relationships.filter((r) =>
        r.kind === 'parent' ? r.parentId !== id && r.childId !== id : r.aId !== id && r.bId !== id,
      );
      commit({ ...cur, people, relationships });
      sendOp({ type: 'person-delete', id });
      sendOp({ type: 'relationships', relationships });
      victim?.documents.forEach((d) => d.fileId && storage.deleteFile(d.fileId));
      setOpenPersonId(null);
      updatePresence({ openPersonId: null, field: null });
    },
    [commit, sendOp, updatePresence],
  );

  const leaveGuard = useRef<(() => boolean) | null>(null);
  const openIdRef = useRef<string | null>(null);
  useEffect(() => void (openIdRef.current = openPersonId), [openPersonId]);
  const setLeaveGuard = useCallback((g: (() => boolean) | null) => void (leaveGuard.current = g), []);
  const openPerson = useCallback(
    (id: string | null) => {
      if (id === openIdRef.current) return;
      if (openIdRef.current && leaveGuard.current && !leaveGuard.current()) return;
      openIdRef.current = id;
      setOpenPersonId(id);
      updatePresence({ openPersonId: id, field: null });
    },
    [updatePresence],
  );

  const focusPerson = useCallback(
    (id: string) => {
      const p = treeRef.current?.people[id];
      if (p) rf.setCenter(p.position.x + CARD_W / 2, p.position.y + CARD_H / 2, { zoom: Math.max(rf.getZoom(), 0.9), duration: 400 });
      setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
    },
    [rf],
  );

  /** A free spot near the middle of the screen, so new cards don't land on top of existing ones. */
  const viewportCenter = () => {
    const c = rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const pos = { x: c.x - CARD_W / 2, y: c.y - CARD_H / 2 };
    const others = Object.values(treeRef.current?.people ?? {}).map((p) => p.position);
    const clash = () => others.some((o) => Math.abs(o.x - pos.x) < CARD_W + 20 && Math.abs(o.y - pos.y) < CARD_H + 20);
    for (let i = 0; i < 40 && clash(); i++) pos.y += CARD_H + 30;
    return pos;
  };

  // ---------- canvas nodes & edges ----------
  useEffect(() => {
    if (!tree) return;
    setNodes((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n]));
      return Object.values(tree.people).map((p) => {
        const old = byId.get(p.id);
        return {
          ...(old ?? {}),
          id: p.id,
          type: 'person' as const,
          position: old?.dragging ? old.position : p.position,
          data: old?.data.personId === p.id ? old.data : { personId: p.id },
        };
      });
    });
  }, [tree]);

  const edges = useMemo<Edge[]>(() => {
    if (!tree) return [];
    const unionOf = new Map<string, Union>();
    for (const r of tree.relationships)
      if (r.kind === 'union') {
        unionOf.set(`${r.aId}|${r.bId}`, r);
        unionOf.set(`${r.bId}|${r.aId}`, r);
      }
    const out: Edge[] = [];

    // Lines to children. A child whose two parents are a couple gets one line from the
    // middle of the couple's line; siblings share the couple's bus (offsets stored on the union).
    const links = tree.relationships.filter(
      (r): r is ParentLink => r.kind === 'parent' && !!tree.people[r.parentId] && !!tree.people[r.childId],
    );
    const byChild = new Map<string, ParentLink[]>();
    for (const l of links) byChild.set(l.childId, [...(byChild.get(l.childId) ?? []), l]);
    for (const [childId, ls] of byChild) {
      const couple = ls.length === 2 ? unionOf.get(`${ls[0].parentId}|${ls[1].parentId}`) : undefined;
      const group = couple ? [ls[0]] : ls;
      for (const l of group) {
        const owner: Relationship = couple ?? l;
        out.push({
          id: l.id,
          source: l.parentId,
          target: childId,
          sourceHandle: 'bottom',
          targetHandle: 'top',
          type: 'family',
          className: 'edge-parent',
          data: {
            otherParentId: couple ? ls[1].parentId : undefined,
            coupleDy: couple?.route?.dy,
            routeOwnerId: owner.id,
            busDy: owner.route?.busDy,
            dropDx: owner.route?.dropDx,
            endDx: l.route?.endDx,
          },
        });
      }
    }

    // Couple lines
    for (const r of tree.relationships) {
      if (r.kind !== 'union') continue;
      const a = tree.people[r.aId];
      const b = tree.people[r.bId];
      if (!a || !b) continue;
      const aLeft = a.position.x <= b.position.x;
      out.push({
        id: r.id,
        source: r.aId,
        target: r.bId,
        sourceHandle: aLeft ? 'right' : 'left',
        targetHandle: aLeft ? 'left' : 'right',
        type: 'couple',
        data: { dy: r.route?.dy },
        label: unionEdgeLabel(r) || undefined,
        className: `edge-union edge-${r.unionKind}${r.partnerSubtype === 'outside-marriage' ? ' edge-outside' : ''}${
          r.endReason ? ' edge-ended' : ''
        }${r.endReason === 'widowed' ? ' edge-widowed' : ''}`,
        labelBgPadding: [6, 3],
        labelBgBorderRadius: 4,
        zIndex: 1,
      });
    }
    return out;
  }, [tree]);

  const onNodesChange = useCallback((changes: NodeChangeset<PersonNode>) => {
    setNodes((ns) => changes.applyTo(ns));
  }, []);

  // Live-share card positions while dragging (throttled), commit on drop
  const lastDragSend = useRef(0);
  const onNodeDrag: OnNodeDrag<PersonNode> = useCallback(
    (_e, _n, dragged) => {
      const now = Date.now();
      if (now - lastDragSend.current < 60) return;
      lastDragSend.current = now;
      dragged.forEach((n) => updatePerson(n.id, (p) => void (p.position = { ...n.position })));
    },
    [updatePerson],
  );
  const onNodeDragStop: OnNodeDrag<PersonNode> = useCallback(
    (_e, _n, dragged) => dragged.forEach((n) => updatePerson(n.id, (p) => void (p.position = { ...n.position }))),
    [updatePerson],
  );

  const onConnect = useCallback((c: Connection) => {
    if (c.source && c.target && c.source !== c.target) setRelDialog({ mode: 'create', aId: c.source, bId: c.target });
  }, []);

  // ---------- toolbar actions ----------
  const addBlank = () => {
    const p = newPerson(viewportCenter());
    addPerson(p);
    openPerson(p.id);
  };

  const createFromPhoto = (r: ParsedRecord) => {
    const { jobs, sections, ...fields } = r;
    const p = newPerson(viewportCenter(), {
      ...fields,
      jobs: jobs.map((title) => ({ id: uid(), title, start: {}, end: {} })),
      sections: sections.map((s) => ({ id: uid(), title: s.title, text: s.text })),
    });
    addPerson(p);
    setPhotoOpen(false);
    openPerson(p.id);
  };

  const doExport = async () => {
    if (!treeRef.current) return;
    const blob = await exportTree(treeRef.current);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `family-tree-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const importInput = useRef<HTMLInputElement>(null);
  const doImport = async (f: File | undefined) => {
    if (!f) return;
    if (!confirm('Replace the current tree with this file? (Export first if you want a backup.)')) return;
    try {
      const t = await importTree(f);
      commit(t);
      sendOp({ type: 'tree', tree: t });
      openPerson(null);
      setTimeout(() => rf.fitView({ duration: 400 }), 50);
    } catch (e) {
      alert(String(e));
    } finally {
      if (importInput.current) importInput.current.value = '';
    }
  };

  /** Replace the whole board (restore from a backup). */
  const replaceTree = useCallback(
    (t: Tree) => {
      commit(t);
      sendOp({ type: 'tree', tree: t });
      openPerson(null);
    },
    [commit, sendOp, openPerson],
  );

  const ctx: BoardCtx | null =
    tree && me
      ? {
          tree,
          me,
          peers,
          openPersonId,
          updatePerson,
          addPerson,
          deletePerson,
          updateRelationships,
          updateBoard,
          replaceTree,
          updateRoute,
          openPerson,
          setLeaveGuard,
          focusPerson,
          openRelDialog: setRelDialog,
          updatePresence,
        }
      : null;

  if (!me) return <ProfileDialog me={null} onSave={setMe} />;
  if (!ctx) return <div className="loading">Loading…</div>;

  const jobTitles = allJobTitles(ctx.tree);
  const sectionTitles = allSectionTitles(ctx.tree);

  return (
    <BoardContext.Provider value={ctx}>
      <div
        className={'board' + (isTouch ? ' touch' : '') + (openPersonId ? ' has-panel' : '')}
        onPointerMove={(e) => updatePresence({ cursor: rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }) })}
        onPointerLeave={() => updatePresence({ cursor: null })}
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onNodeClick={(_e, n) => openPerson(n.id)}
          onPaneClick={() => openPerson(null)}
          onEdgeClick={(_e, edge) => setRelDialog({ mode: 'edit', relId: edge.id })}
          onConnect={onConnect}
          connectionMode={ConnectionMode.Loose}
          deleteKeyCode={null}
          // a finger wobbles: small movements count as a tap (open card), not a drag
          nodeDragThreshold={isTouch ? 10 : 3}
          connectOnClick
          minZoom={0.1}
          maxZoom={2.5}
          fitView
          fitViewOptions={{ padding: 0.2, minZoom: isPhone ? 0.6 : 0.1 }} // keep cards readable on phones; pan to see the rest
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={24} color="#d9cfbf" />
          <Controls position="bottom-left" />
          {!openPersonId && <MiniMap position="bottom-right" pannable zoomable nodeColor="#e9dfc9" />}
          <PeerCursors />

          <Panel position="top-left" className="toolbar">
            <strong className="brand">🌳 <span className="brand-text">Family Tree</span></strong>
            <button onClick={addBlank}>
              + <span className="label">New card</span>
            </button>
            <button onClick={() => setPhotoOpen(true)}>
              📷 <span className="label">Card from photo</span>
            </button>
            <span className="sep" />
            <AdvancedMenu
              items={[
                { icon: '📋', label: 'Templates & backups', hint: 'Section templates; restore a backup', onClick: () => setTemplatesOpen(true) },
                { icon: '⬇', label: 'Export', hint: 'Download everything as one JSON file', onClick: doExport },
                { icon: '⬆', label: 'Import', hint: 'Replace the tree with an export / backup file', onClick: () => importInput.current?.click() },
              ]}
            />
            <input ref={importInput} type="file" accept="application/json,.json" hidden onChange={(e) => doImport(e.target.files?.[0])} />
            <span className="sep" />
            <button onClick={() => setTutorialOpen(true)} title="View tutorial">
              ❔ <span className="label">View tutorial</span>
            </button>
            <span className="sep" />
            <SaveIndicator save={save} onSave={saveNow} />
          </Panel>

          <Panel position="top-right" className="people-online" style={{ marginRight: openPersonId ? 440 : 15 }}>
            {peers.map((p) => (
              <Avatar
                key={p.id}
                name={p.name}
                color={p.color}
                initials={p.initials}
                title={`${p.name}${p.openPersonId ? ` — viewing ${displayName(ctx.tree.people[p.openPersonId])}` : ''}`}
              />
            ))}
            <button className="me-btn" onClick={() => setEditingProfile(true)} title="Your profile (colour, initials)">
              <Avatar name={me.name} color={me.color} initials={me.initials} />
              <span className="me-label">You</span>
            </button>
          </Panel>

          <Panel position="bottom-left" className="legend">
            <span><i className="l-parent" /> Parent → child</span>
            <span><i className="l-married" /> Married</span>
            <span><i className="l-unmarried" /> Unmarried couple</span>
            <span><i className="l-partner" /> Partner</span>
            <span><i className="l-ended" /> Ended</span>
            <span className="muted">
              {isTouch
                ? 'Tap a card to open it. To connect two people, tap a dot on a selected card, then a dot on the other card'
                : 'Drag between the dots on two cards to connect them'}
            </span>
          </Panel>
        </ReactFlow>

        {openPersonId && ctx.tree.people[openPersonId] && <DetailPanel key={openPersonId} personId={openPersonId} onClose={() => openPerson(null)} />}
      </div>

      <datalist id="job-titles">
        {jobTitles.map((j) => (
          <option key={j} value={j} />
        ))}
      </datalist>
      <datalist id="field-labels">
        {allFieldLabels(ctx.tree).map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <datalist id="section-titles">
        {sectionTitles.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>

      {relDialog && <RelationshipDialog key={JSON.stringify(relDialog)} state={relDialog} onClose={() => setRelDialog(null)} />}
      {photoOpen && <PhotoImportDialog onCreate={createFromPhoto} onClose={() => setPhotoOpen(false)} />}
      <ConfirmHost />
      {templatesOpen && <TemplatesDialog onClose={() => setTemplatesOpen(false)} />}
      {tutorialOpen && <TutorialDialog onClose={() => setTutorialOpen(false)} />}
      {editingProfile && (
        <ProfileDialog
          me={me}
          onSave={(m) => {
            setMe(m);
            setEditingProfile(false);
          }}
          onClose={() => setEditingProfile(false)}
        />
      )}
    </BoardContext.Provider>
  );
}

function SaveIndicator({ save, onSave }: { save: SaveState; onSave: () => void }) {
  const label =
    save.status === 'saving'
      ? 'Saving…'
      : save.status === 'dirty'
        ? 'Unsaved changes'
        : save.status === 'error'
          ? 'Save failed — retrying'
          : save.at
            ? `Saved ${save.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
            : 'All changes saved';
  return (
    <button className={`save save-${save.status}`} onClick={onSave} title="Autosaves every 15 seconds. Click to save now.">
      {label}
    </button>
  );
}
