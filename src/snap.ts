import type { Node } from '@xyflow/react';
import type { Relationship } from './types';

/** How close (in board units) a dragged card has to come to a family member's row before it snaps into line. */
export const SNAP_DISTANCE = 28;
export const SNAP_KEY = 'ft-snap';

/** Who a card lines up with: spouses / partners, and siblings (anyone sharing a parent). */
export function rowMates(relationships: Relationship[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (a === b) return;
    (out.get(a) ?? out.set(a, new Set()).get(a)!).add(b);
    (out.get(b) ?? out.set(b, new Set()).get(b)!).add(a);
  };
  const children = new Map<string, string[]>();
  for (const r of relationships) {
    if (r.kind === 'union') link(r.aId, r.bId);
    else children.set(r.parentId, [...(children.get(r.parentId) ?? []), r.childId]);
  }
  for (const kids of children.values()) for (const a of kids) for (const b of kids) link(a, b);
  return out;
}

const centreY = (n: Node) => n.position.y + (n.measured?.height ?? 0) / 2;

export interface SnapGuide {
  y: number;
  x1: number;
  x2: number;
}

/**
 * Move the cards being dragged (`moving`) up or down so a dragged card's middle lines up with the nearest
 * row-mate's (when within SNAP_DISTANCE). Several cards dragged together move by the same amount.
 */
export function snapDragged<N extends Node>(
  nodes: N[],
  mates: Map<string, Set<string>>,
  moving: Set<string>,
): { nodes: N[]; guide: SnapGuide | null } {
  const dragged = nodes.filter((n) => moving.has(n.id));
  if (!dragged.length) return { nodes, guide: null };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let best: { dy: number; card: N; mate: N } | null = null;
  for (const card of dragged) {
    for (const id of mates.get(card.id) ?? []) {
      const mate = byId.get(id);
      if (!mate || moving.has(id)) continue;
      const dy = centreY(mate) - centreY(card);
      if (Math.abs(dy) <= SNAP_DISTANCE && (!best || Math.abs(dy) < Math.abs(best.dy))) best = { dy, card, mate };
    }
  }
  if (!best) return { nodes, guide: null };
  const { dy, card, mate } = best;
  const out = dy === 0 ? nodes : nodes.map((n) => (moving.has(n.id) ? { ...n, position: { x: n.position.x, y: n.position.y + dy } } : n));
  const w = (n: Node) => n.measured?.width ?? 0;
  const x1 = Math.min(card.position.x, mate.position.x) - 16;
  const x2 = Math.max(card.position.x + w(card), mate.position.x + w(mate)) + 16;
  return { nodes: out, guide: { y: centreY(mate), x1, x2 } };
}
