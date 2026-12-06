import type { CSSProperties, ReactNode } from 'react';
import { createContext, useContext } from 'react';
import { ViewportPortal, useViewport } from '@xyflow/react';
import { userInitials, type Peer } from '../collab';
import { useBoard } from '../context';

export function Avatar({
  name,
  color,
  initials,
  title,
  small,
}: {
  name: string;
  color: string;
  initials?: string;
  title?: string;
  small?: boolean;
}) {
  return (
    <span className={'avatar' + (small ? ' small' : '')} style={{ background: color }} title={title ?? name}>
      {userInitials({ name, initials })}
    </span>
  );
}

/**
 * Other users' mouse cursors, drawn in canvas coordinates.
 * Hidden while that user has a card open: their card outline + field highlight show where they are instead.
 */
export function PeerCursors() {
  const { peers } = useBoard();
  const { zoom } = useViewport();
  return (
    <ViewportPortal>
      {peers
        .filter((p) => p.cursor && !p.openPersonId)
        .map((p) => (
          <div
            key={p.id}
            className="peer-cursor"
            style={{ transform: `translate(${p.cursor!.x}px, ${p.cursor!.y}px) scale(${1 / zoom})`, color: p.color }}
          >
            <svg width="18" height="18" viewBox="0 0 18 18">
              <path d="M1 1 L1 15 L5 11 L8 17 L10.5 16 L7.5 10 L13 10 Z" fill="currentColor" stroke="white" strokeWidth="1.2" />
            </svg>
            <span className="peer-cursor-label" style={{ background: p.color }}>
              {p.name}
            </span>
          </div>
        ))}
    </ViewportPortal>
  );
}

/** Which person the surrounding detail panel is showing. */
export const PanelPersonContext = createContext<string | null>(null);

export function usePeersOnField(field: string): Peer[] {
  const { peers } = useBoard();
  const personId = useContext(PanelPersonContext);
  return peers.filter((p) => p.openPersonId === personId && p.field === field);
}

/**
 * Wraps an editable field. Tags it with data-field (so focus is broadcast as presence)
 * and highlights it in another user's colour + initials while they edit it.
 */
export function PField({
  k,
  label,
  children,
  className,
}: {
  k: string;
  label?: string;
  children: ReactNode;
  className?: string;
}) {
  const editors = usePeersOnField(k);
  const color = editors[0]?.color;
  return (
    <div
      className={'pfield' + (color ? ' peer-editing' : '') + (className ? ' ' + className : '')}
      data-field={k}
      style={color ? ({ '--peer': color } as CSSProperties) : undefined}
    >
      {label && <label className="pfield-label">{label}</label>}
      {children}
      {editors.length > 0 && (
        <span className="pfield-peers">
          {editors.map((p) => (
            <Avatar key={p.id} name={p.name} color={p.color} initials={p.initials} small title={`${p.name} is editing`} />
          ))}
        </span>
      )}
    </div>
  );
}
