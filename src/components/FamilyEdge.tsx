import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type MouseEvent as RMouseEvent } from 'react';
import { BaseEdge, useInternalNode, useReactFlow, type Edge, type EdgeProps } from '@xyflow/react';
import { useBoard } from '../context';

/**
 * Draggable line segments. A horizontal segment can be dragged up/down, a vertical
 * segment left/right. Offsets are saved on the relationship (relative to the automatic
 * route, so lines keep following their cards). Double-click a segment to reset it.
 */
type Axis = 'x' | 'y';
type Drag = { key: string; delta: number } | null;

/** How close (board units) a dragged line has to come to a sibling's line to snap level with it. */
const LINE_SNAP = 12;

/**
 * Where each parent → child line's horizontal part currently is, so a dragged one can snap level with its
 * siblings' (lines from the same parent). Kept up to date as the lines draw.
 */
const buses = new Map<string, { owner: string; parents: string[]; y: number }>();

function siblingBusNear(id: string, owner: string, parents: string[], y: number): number | null {
  let best: number | null = null;
  for (const [other, b] of buses) {
    if (other === id || b.owner === owner || !b.parents.some((p) => parents.includes(p))) continue;
    if (Math.abs(b.y - y) <= LINE_SNAP && (best === null || Math.abs(b.y - y) < Math.abs(best - y))) best = b.y;
  }
  return best;
}

function useSegmentDrag() {
  const rf = useReactFlow();
  const [drag, setDrag] = useState<Drag>(null);
  const suppressClick = useRef(false);

  /** `snap` can adjust the dragged distance (e.g. to line up with a sibling's line). */
  const handle = (key: string, axis: Axis, base: number, commit: (v: number | undefined) => void, snap?: (delta: number) => number) => ({
    className: `seg-handle nopan nodrag seg-${axis}`,
    onPointerDown: (e: RPointerEvent<SVGPathElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const zoom = rf.getZoom();
      const start = axis === 'x' ? e.clientX : e.clientY;
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      let delta = 0;
      let dragged = false;
      const move = (ev: PointerEvent) => {
        const raw = ((axis === 'x' ? ev.clientX : ev.clientY) - start) / zoom;
        if (Math.abs(raw) > 2) dragged = true;
        delta = snap ? snap(raw) : raw;
        setDrag({ key, delta });
      };
      const up = () => {
        el.removeEventListener('pointermove', move);
        setDrag(null);
        // any real drag (even one that ends where it started) must not count as a click
        if (dragged) suppressClick.current = true;
        if (dragged && Math.abs(delta) > 0.5) commit(Math.round(base + delta));
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up, { once: true });
    },
    onClick: (e: RMouseEvent) => {
      if (suppressClick.current) {
        suppressClick.current = false;
        e.stopPropagation(); // a drag shouldn't open the relationship dialog
      }
    },
    onDoubleClick: (e: RMouseEvent) => {
      e.stopPropagation();
      commit(undefined);
    },
  });

  const live = (key: string, base: number) => base + (drag?.key === key ? drag.delta : 0);
  return { handle, live };
}

// ---------------------------------------------------------------------------
// Couple line (spouses / partners)

export type CoupleEdgeType = Edge<{ dy?: number }, 'couple'>;

export function CoupleEdge(props: EdgeProps<CoupleEdgeType>) {
  const { id, sourceX: sx, sourceY: sy, targetX: tx, targetY: ty, data, label, style } = props;
  const { updateRoute } = useBoard();
  const { handle, live } = useSegmentDrag();
  const dy = live('dy', data?.dy ?? 0);
  const s = Math.sign(tx - sx) || 1;
  const midY = (sy + ty) / 2 + dy;
  const x1 = sx + s * 14;
  const x2 = tx - s * 14;
  const straight = Math.abs(sy - ty) < 0.5 && Math.abs(dy) < 0.5;
  const path = straight ? `M ${sx} ${sy} H ${tx}` : `M ${sx} ${sy} H ${x1} V ${midY} H ${x2} V ${ty} H ${tx}`;

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={style}
        label={label}
        labelX={(sx + tx) / 2}
        labelY={midY}
        labelBgPadding={props.labelBgPadding}
        labelBgBorderRadius={props.labelBgBorderRadius}
        labelBgStyle={props.labelBgStyle}
        labelStyle={props.labelStyle}
      />
      <path
        d={`M ${x1} ${midY} H ${x2}`}
        {...handle('dy', 'y', data?.dy ?? 0, (v) => updateRoute(id, { dy: v }))}
      >
        <title>Drag up or down · double-click to reset</title>
      </path>
    </>
  );
}

// ---------------------------------------------------------------------------
// Line from parent(s) down to a child

export type FamilyEdgeData = {
  /** If set, the line starts from the middle of this couple's line. */
  otherParentId?: string;
  coupleDy?: number;
  /** Relationship id holding the shared bus/drop offsets (the couple's union, or this link). */
  routeOwnerId: string;
  busDy?: number;
  dropDx?: number;
  endDx?: number;
};
export type FamilyEdgeType = Edge<FamilyEdgeData, 'family'>;

const STUB = 12;

export function FamilyEdge({ id, source, sourceX, sourceY, targetX, targetY, data, style, interactionWidth }: EdgeProps<FamilyEdgeType>) {
  const { updateRoute, snapOn } = useBoard();
  useEffect(() => () => void buses.delete(id), [id]);
  const { handle, live } = useSegmentDrag();
  const a = useInternalNode(source);
  const b = useInternalNode(data?.otherParentId ?? '');
  if (!data) return null;

  // Start: middle of the couple's line, or the bottom of a single parent's card
  let S = { x: sourceX, y: sourceY };
  if (data.otherParentId) {
    if (!a || !b) return null;
    const c = (n: NonNullable<typeof a>) => ({
      x: n.internals.positionAbsolute.x + (n.measured.width ?? 0) / 2,
      y: n.internals.positionAbsolute.y + (n.measured.height ?? 0) / 2,
    });
    const ca = c(a);
    const cb = c(b);
    S = { x: (ca.x + cb.x) / 2, y: (ca.y + cb.y) / 2 + (data.coupleDy ?? 0) };
  }
  const T = { x: targetX, y: targetY };

  const busDy = live('busDy', data.busDy ?? 0);
  const dropDx = live('dropDx', data.dropDx ?? 0);
  const endDx = live('endDx', data.endDx ?? 0);

  const lo = S.y + STUB + 4;
  const hi = T.y - STUB - 4;
  const autoBus = Math.max(S.y + 20, T.y - 34);
  const busY = hi > lo ? Math.min(hi, Math.max(lo, autoBus + busDy)) : autoBus + busDy;
  const dropX = S.x + dropDx;
  const riseX = T.x + endDx;
  const parents = data.otherParentId ? [source, data.otherParentId] : [source];
  buses.set(id, { owner: data.routeOwnerId, parents, y: busY });
  /** Snap the dragged bus level with a sibling's when it comes close. */
  const snapBus = (delta: number) => {
    if (!snapOn) return delta;
    const base = data.busDy ?? 0;
    const raw = autoBus + base + delta;
    const y = hi > lo ? Math.min(hi, Math.max(lo, raw)) : raw; // where it's drawn
    const near = siblingBusNear(id, data.routeOwnerId, parents, y);
    return near === null ? delta : near - autoBus - base;
  };

  const d: string[] = [`M ${S.x} ${S.y}`];
  if (dropDx) d.push(`V ${S.y + STUB}`, `H ${dropX}`);
  d.push(`V ${busY}`, `H ${riseX}`);
  if (endDx) d.push(`V ${T.y - STUB}`, `H ${T.x}`);
  d.push(`V ${T.y}`);

  const dropTop = dropDx ? S.y + STUB : S.y;
  const riseBottom = endDx ? T.y - STUB : T.y;
  const owner = data.routeOwnerId;

  return (
    <>
      <BaseEdge id={id} path={d.join(' ')} style={style} interactionWidth={interactionWidth ?? 0} />
      <path d={`M ${dropX} ${dropTop} V ${busY}`} {...handle('dropDx', 'x', data.dropDx ?? 0, (v) => updateRoute(owner, { dropDx: v }))}>
        <title>Drag left or right · double-click to reset</title>
      </path>
      <path d={`M ${dropX} ${busY} H ${riseX}`} {...handle('busDy', 'y', data.busDy ?? 0, (v) => updateRoute(owner, { busDy: v }), snapBus)}>
        <title>Drag up or down · double-click to reset</title>
      </path>
      <path d={`M ${riseX} ${busY} V ${riseBottom}`} {...handle('endDx', 'x', data.endDx ?? 0, (v) => updateRoute(id, { endDx: v }))}>
        <title>Drag left or right · double-click to reset</title>
      </path>
    </>
  );
}
