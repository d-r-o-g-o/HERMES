import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { NodeItem } from '../types';
import { fileKind, SEARCH_FILTERS, type SearchFilter } from '../utils/fileKind';
import { formatBytes, formatDate } from '../utils/format';
import { FileTile, Spinner, useOverlay } from './ui';

interface SearchModalProps {
  initialFilter: SearchFilter;
  onClose: () => void;
  onLocate: (item: NodeItem) => void;
  onShowAll: (query: string) => void;
}

export function itemSpace(item: NodeItem): string {
  return item.team_drive_name || (item.owner_display_name ? `${item.owner_display_name}'s drive` : 'Personal drive');
}

export const SearchModal: React.FC<SearchModalProps> = ({ initialFilter, onClose, onLocate, onShowAll }) => {
  const ref = useOverlay(onClose);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(initialFilter);
  const [items, setItems] = useState<NodeItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [highlight, setHighlight] = useState(0);
  const q = query.trim();

  useEffect(() => {
    setError('');
    if (!q) {
      setItems([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch<{ items: NodeItem[] }>(`/api/v1/vfs/search?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        setItems(res.items || []);
        setHighlight(0);
        setSearching(false);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : 'Search failed');
        setSearching(false);
      }
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [q]);

  const visible = useMemo(() => {
    const kinds = SEARCH_FILTERS.find((f) => f.id === filter)?.kinds;
    return kinds ? items.filter((i) => kinds.includes(fileKind(i.name, i.mime_type, i.node_type))) : items;
  }, [items, filter]);

  useEffect(() => {
    listRef.current?.children[highlight]?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && visible.length) {
      e.preventDefault();
      setHighlight((h) => (h + (e.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length);
    } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement && visible[highlight]) {
      e.preventDefault();
      onLocate(visible[highlight]);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 px-4 pt-[12vh]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="mx-auto max-w-[600px] bg-modal border border-line rounded-xl shadow-overlay outline-none overflow-hidden"
      >
        <div className="h-[52px] px-4 flex items-center gap-3 border-b border-line">
          <Search className="w-4 h-4 text-ink-mute shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search filenames or SHA-256 prefix…"
            aria-label="Search query"
            className="flex-1 min-w-0 bg-transparent text-base text-ink outline-none"
          />
          {searching && <Spinner className="w-4 h-4 text-ink-mute" />}
        </div>

        <div className="px-4 py-2.5 flex flex-wrap gap-1.5 border-b border-line" role="group" aria-label="File type">
          {SEARCH_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => {
                setFilter(f.id);
                setHighlight(0);
              }}
              className={`h-6 px-2.5 rounded-full border text-2xs font-medium transition-colors ${
                filter === f.id
                  ? 'bg-brand-tint border-brand text-ink'
                  : 'border-line text-ink-sub hover:text-ink hover:border-line-strong'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {visible.length > 0 ? (
          <div ref={listRef} className="max-h-[46vh] overflow-y-auto p-1.5">
            {visible.map((item, i) => (
              <button
                key={item.id}
                type="button"
                onMouseMove={() => setHighlight(i)}
                onClick={() => onLocate(item)}
                className={`w-full px-2.5 py-2 rounded-md flex items-center gap-3 text-left ${
                  i === highlight ? 'bg-brand-tint' : ''
                }`}
              >
                <FileTile name={item.name} mime={item.mime_type} nodeType={item.node_type} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-ink truncate" title={item.name}>{item.name}</span>
                  <span className="block text-2xs text-ink-mute truncate">
                    {itemSpace(item)}
                    {item.sha256_hex && <span className="font-mono"> · {item.sha256_hex.slice(0, 12)}…</span>}
                  </span>
                </span>
                <span className="text-2xs text-ink-mute text-right shrink-0">
                  {item.node_type === 'file' ? formatBytes(item.size_bytes) : 'Folder'}
                  <br />
                  {formatDate(item.updated_at)}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className={`px-4 py-8 text-center text-sm ${error ? 'text-danger' : 'text-ink-mute'}`}>
            {error ||
              (!q
                ? 'Type part of a filename, or the start of a checksum.'
                : searching
                ? 'Searching…'
                : items.length
                ? 'Matches exist, but none of this type.'
                : `No files or folders match “${q}”.`)}
          </p>
        )}

        <div className="h-10 px-4 border-t border-line flex items-center justify-between text-2xs text-ink-mute">
          <span>↑ ↓ to move · Enter to locate · Esc to close</span>
          {items.length > 0 && (
            <button type="button" onClick={() => onShowAll(q)} className="text-brand-hover hover:underline">
              Show as list
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
