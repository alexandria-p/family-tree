import { useEffect, useRef, useState } from 'react';

export interface MenuItem {
  icon: string;
  label: string;
  hint?: string;
  onClick: () => void;
}

/** Toolbar "Advanced ▾" dropdown for less-used actions (templates, export, import). */
export function AdvancedMenu({ items }: { items: MenuItem[] }) {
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
    <div className="adv-menu" ref={ref}>
      <button aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Templates, export and import">
        ⚙ <span className="label">Advanced</span> ▾
      </button>
      {open && (
        <div className="adv-menu-list" role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              <span className="adv-icon">{it.icon}</span>
              <span>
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
