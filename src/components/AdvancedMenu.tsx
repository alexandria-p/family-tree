import { GearIcon } from './Icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface MenuItem {
  icon: string;
  label: string;
  hint?: string;
  danger?: boolean;
  onClick: () => void;
}

/**
 * A dropdown of less-used actions: the toolbar's "Advanced ▾" (default), or any other trigger (e.g. a section's ⋯).
 */
export function AdvancedMenu({
  items,
  trigger,
  title = 'Templates, export and import',
  align = 'left',
  className = '',
}: {
  items: MenuItem[];
  trigger?: ReactNode;
  title?: string;
  align?: 'left' | 'right';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className={`adv-menu ${className}`} ref={ref}>
      <button aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title={title} aria-label={title}>
        {trigger ?? (
          <>
            <GearIcon /> <span className="label">Advanced</span>
            <span className="adv-caret"> ▾</span>
          </>
        )}
      </button>
      {open && (
        <div className={`adv-menu-list${align === 'right' ? ' align-right' : ''}`} role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className={it.danger ? 'danger' : undefined}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              <span className="adv-icon">{it.icon}</span>
              <span className="adv-text">
                <span className="adv-label">{it.label}</span>
                {it.hint && <span className="muted small adv-hint">{it.hint}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
