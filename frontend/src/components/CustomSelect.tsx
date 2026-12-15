import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  group?: string;
  badge?: string;
}

interface CustomSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  className?: string;
  buttonClassName?: string;
  minMenuWidth?: number;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
}

export const CustomSelect: React.FC<CustomSelectProps> = ({
  value,
  onChange,
  options,
  placeholder = 'Select an option...',
  searchable = false,
  searchPlaceholder = 'Filter options...',
  className = '',
  buttonClassName = '',
  minMenuWidth = 230,
  disabled = false,
  title,
  ariaLabel = title,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [coords, setCoords] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  }>({ top: 0, left: 0, width: 220 });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value]
  );

  const showSearch = searchable || options.length > 7;

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.description && o.description.toLowerCase().includes(q)) ||
        (o.group && o.group.toLowerCase().includes(q))
    );
  }, [options, query]);

  const groupedSections = useMemo(() => {
    const map = new Map<string, SelectOption[]>();
    for (const opt of filteredOptions) {
      const key = opt.group || '';
      const arr = map.get(key) || [];
      arr.push(opt);
      map.set(key, arr);
    }
    return Array.from(map.entries());
  }, [filteredOptions]);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.max(rect.width, minMenuWidth);
    const left = Math.min(rect.left, Math.max(8, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < 270 && rect.top > spaceBelow;

    if (openUpward) {
      setCoords({
        bottom: window.innerHeight - rect.top + 6,
        left,
        width,
      });
    } else {
      setCoords({
        top: rect.bottom + 6,
        left,
        width,
      });
    }
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const idx = filteredOptions.findIndex((o) => o.value === value);
    setHighlightIdx(idx >= 0 ? idx : 0);
  }, [open, value, filteredOptions.length]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (showSearch) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }

    const handleOutside = (ev: MouseEvent) => {
      const t = ev.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const handleViewport = () => updatePosition();

    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('resize', handleViewport);
    window.addEventListener('scroll', handleViewport, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('resize', handleViewport);
      window.removeEventListener('scroll', handleViewport, true);
    };
  }, [open, showSearch]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx((i) => (filteredOptions.length ? (i + 1) % filteredOptions.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx((i) =>
        filteredOptions.length ? (i - 1 + filteredOptions.length) % filteredOptions.length : 0
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = filteredOptions[highlightIdx];
      if (chosen) {
        onChange(chosen.value);
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
  };

  let flatCounter = -1;

  return (
    <div className={`relative ${className}`} title={title}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen((o) => !o)}
        onKeyDown={handleKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={`input !flex items-center justify-between gap-2 text-left ${open ? 'input-focus' : ''} ${
          disabled ? 'cursor-not-allowed' : 'cursor-pointer'
        } ${buttonClassName}`}
      >
        <span className={`truncate ${selectedOption ? 'text-ink' : 'text-ink-mute'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-ink-sub shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        ReactDOM.createPortal(
          <div
            ref={menuRef}
            onKeyDown={handleKeyDown}
            style={{
              position: 'fixed',
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              width: coords.width,
            }}
            className="z-[100] rounded-lg bg-elevated border border-line shadow-overlay overflow-hidden"
          >
            {showSearch && (
              <div className="p-2 border-b border-line">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-ink-mute absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setHighlightIdx(0);
                    }}
                    placeholder={searchPlaceholder}
                    className="input !h-8 !pl-8"
                  />
                </div>
              </div>
            )}

            <div className="max-h-64 overflow-y-auto p-1 space-y-1" role="listbox">
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-ink-mute">
                  No matching options
                </div>
              ) : (
                groupedSections.map(([groupName, groupOpts]) => (
                  <div key={groupName || '__default'} className="space-y-0.5">
                    {groupName && (
                      <div className="px-2.5 pt-1.5 pb-1 text-2xs font-semibold uppercase tracking-[0.06em] text-ink-mute">
                        {groupName}
                      </div>
                    )}
                    {groupOpts.map((opt) => {
                      flatCounter += 1;
                      const currentIdx = flatCounter;
                      const isSelected = opt.value === value;
                      const isHighlighted = currentIdx === highlightIdx;

                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onMouseEnter={() => setHighlightIdx(currentIdx)}
                          onClick={() => {
                            onChange(opt.value);
                            setOpen(false);
                            triggerRef.current?.focus();
                          }}
                          className={`w-full px-2.5 py-2 rounded-md text-left text-sm transition-colors flex items-center justify-between gap-2.5 ${
                            isSelected
                              ? isHighlighted
                                ? 'bg-brand/25 text-ink'
                                : 'bg-brand-tint text-ink'
                              : isHighlighted
                              ? 'bg-white/[0.06] text-ink'
                              : 'text-ink'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`truncate ${
                                  isSelected ? 'font-semibold' : 'font-medium'
                                }`}
                              >
                                {opt.label}
                              </span>
                              {opt.badge && (
                                <span className="px-1.5 py-0.5 rounded bg-surface text-2xs text-ink-sub shrink-0">
                                  {opt.badge}
                                </span>
                              )}
                            </div>
                            {opt.description && (
                              <div className="text-xs text-ink-sub mt-0.5">
                                {opt.description}
                              </div>
                            )}
                          </div>
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-brand-hover shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
