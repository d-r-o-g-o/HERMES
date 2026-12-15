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
        className={`w-full px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-900/90 border text-left text-xs transition-all flex items-center justify-between gap-2 focus:outline-none ${
          open
            ? 'border-indigo-500 ring-2 ring-indigo-500/20 text-white'
            : 'border-slate-800 hover:border-slate-700 text-slate-100'
        } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${buttonClassName}`}
      >
        <span className={`truncate ${selectedOption ? 'text-slate-100 font-medium' : 'text-slate-400'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-indigo-400' : ''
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
            className="z-[100] rounded-xl bg-slate-900/95 backdrop-blur-xl border border-slate-700/80 shadow-2xl ring-1 ring-black/50 overflow-hidden"
          >
            {showSearch && (
              <div className="p-2 border-b border-slate-800 bg-slate-950/60">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setHighlightIdx(0);
                    }}
                    placeholder={searchPlaceholder}
                    className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
            )}

            <div className="max-h-64 overflow-y-auto p-1.5 space-y-1">
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-slate-500">
                  No matching options
                </div>
              ) : (
                groupedSections.map(([groupName, groupOpts]) => (
                  <div key={groupName || '__default'} className="space-y-0.5">
                    {groupName && (
                      <div className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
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
                          onMouseEnter={() => setHighlightIdx(currentIdx)}
                          onClick={() => {
                            onChange(opt.value);
                            setOpen(false);
                            triggerRef.current?.focus();
                          }}
                          className={`w-full px-2.5 py-2 rounded-lg text-left text-xs transition-colors flex items-center justify-between gap-2.5 ${
                            isSelected
                              ? 'bg-indigo-600/20 text-white border border-indigo-500/30'
                              : isHighlighted
                              ? 'bg-slate-800/90 text-slate-100 border border-transparent'
                              : 'text-slate-300 hover:bg-slate-800/60 border border-transparent'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`truncate ${
                                  isSelected ? 'font-semibold text-indigo-200' : 'font-medium'
                                }`}
                              >
                                {opt.label}
                              </span>
                              {opt.badge && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[11px] text-slate-400 shrink-0">
                                  {opt.badge}
                                </span>
                              )}
                            </div>
                            {opt.description && (
                              <div className="text-[12px] text-slate-400 truncate mt-0.5">
                                {opt.description}
                              </div>
                            )}
                          </div>
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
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
