import React from 'react';
import { ArrowUpDown, Menu as MenuIcon, RefreshCw, Search } from 'lucide-react';
import { SEARCH_FILTERS, type SearchFilter } from '../utils/fileKind';

const HEADER_FILTERS: SearchFilter[] = ['folders', 'audio', 'archives', 'pdfs'];
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

interface GlobalHeaderProps {
  onOpenSearch: (filter: SearchFilter) => void;
  onOpenNav: () => void;
  transfersActive: boolean;
  transfersOpen: boolean;
  onToggleTransfers: () => void;
  refreshing: boolean;
  onRefresh: () => void;
}

export const GlobalHeader: React.FC<GlobalHeaderProps> = ({
  onOpenSearch,
  onOpenNav,
  transfersActive,
  transfersOpen,
  onToggleTransfers,
  refreshing,
  onRefresh,
}) => (
  <header className="h-16 shrink-0 px-4 md:px-6 bg-surface border-b border-line flex items-center gap-2.5">
    <button type="button" onClick={onOpenNav} className="icon-btn !w-9 !h-9 lg:hidden" aria-label="Open navigation">
      <MenuIcon className="w-5 h-5" />
    </button>

    <div className="flex-1 min-w-0 max-w-[560px] h-[38px] pr-1.5 rounded-md bg-canvas border border-line hover:border-line-strong transition-colors flex items-center">
      <button
        type="button"
        onClick={() => onOpenSearch('all')}
        aria-label="Search filenames or SHA-256 prefix"
        className="flex-1 min-w-0 h-full pl-3 pr-2 flex items-center gap-2.5 text-sm text-ink-mute rounded-md"
      >
        <Search className="w-4 h-4 shrink-0" />
        <span className="truncate">Search filenames or SHA-256 prefix…</span>
      </button>
      <div className="hidden xl:flex items-center gap-1">
        {SEARCH_FILTERS.filter((f) => HEADER_FILTERS.includes(f.id)).map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => onOpenSearch(f.id)}
            className="h-6 px-2 rounded bg-elevated border border-line text-2xs text-ink-sub hover:text-ink hover:border-line-strong transition-colors"
          >
            {f.label}
          </button>
        ))}
      </div>
      <kbd className="hidden md:inline-flex ml-1.5 h-6 px-1.5 items-center rounded bg-elevated border border-line font-sans text-2xs text-ink-mute">
        {IS_MAC ? '⌘K' : 'Ctrl K'}
      </kbd>
    </div>

    <div className="ml-auto flex items-center gap-2.5">
      <button
        type="button"
        onClick={onToggleTransfers}
        aria-pressed={transfersOpen}
        title="Transfer queue"
        aria-label={transfersActive ? 'Transfer queue, uploads in progress' : 'Transfer queue'}
        className="relative icon-btn !w-9 !h-9 border border-line"
      >
        <ArrowUpDown className="w-4 h-4" />
        {transfersActive && <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-brand-hover" />}
      </button>
      <button
        type="button"
        onClick={onRefresh}
        title="Refresh"
        aria-label="Refresh"
        className="icon-btn !w-9 !h-9 border border-line"
      >
        <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
      </button>
    </div>
  </header>
);
