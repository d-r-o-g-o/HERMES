import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

export interface MenuItem {
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
  separatorBefore?: boolean;
}

/** Button that opens a dropdown of actions. Arrow keys move, Escape closes. */
export const Menu: React.FC<{
  label: string;
  className?: string;
  children: React.ReactNode;
  items: MenuItem[];
  disabled?: boolean;
}> = ({ label, className = 'icon-btn', children, items, disabled }) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({ visibility: 'hidden' });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const t = trigger.current.getBoundingClientRect();
    const m = menu.current.getBoundingClientRect();
    const below = t.bottom + 4 + m.height <= window.innerHeight - 8;
    setPos({
      top: below ? t.bottom + 4 : Math.max(8, t.top - 4 - m.height),
      left: Math.max(8, Math.min(t.right - m.width, window.innerWidth - m.width - 8)),
    });
    menu.current.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const openedAt = trigger.current?.getBoundingClientRect().top ?? 0;
    // Trailing scroll events arrive after the click; only a trigger that moved detaches the menu.
    const onScroll = () => {
      if (Math.abs((trigger.current?.getBoundingClientRect().top ?? 0) - openedAt) > 2) close();
    };
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !trigger.current?.contains(t)) close();
    };
    document.addEventListener('mousedown', outside);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role=menuitem]') || []);
      const at = all.indexOf(document.activeElement as HTMLElement);
      all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
    }
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={className}
        onClick={(e) => {
          e.stopPropagation();
          setPos({ visibility: 'hidden' });
          setOpen((o) => !o);
        }}
      >
        {children}
      </button>
      {open &&
        ReactDOM.createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={label}
            style={pos}
            onKeyDown={onKeyDown}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-[90] min-w-[190px] p-1 rounded-lg bg-elevated border border-line shadow-overlay"
          >
            {items.map((item) => (
              <React.Fragment key={item.label}>
                {item.separatorBefore && <div className="my-1 border-t border-line" />}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    trigger.current?.focus();
                    item.onSelect();
                  }}
                  className={`w-full h-8 px-2.5 rounded-md flex items-center gap-2.5 text-sm text-left transition-colors outline-none ${
                    item.danger
                      ? 'text-danger hover:bg-danger/[0.12] focus:bg-danger/[0.12]'
                      : 'text-ink hover:bg-white/[0.06] focus:bg-white/[0.06]'
                  }`}
                >
                  <span className={item.danger ? '' : 'text-ink-sub'}>{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              </React.Fragment>
            ))}
          </div>,
          document.body
        )}
    </>
  );
};
