import React, { useEffect, useState } from 'react';
import { ChevronRight, Download, Eye, MoreHorizontal, RotateCcw, Search, Trash2 } from 'lucide-react';
import { ADMIN_REVIEW } from '../actions';
import { apiFetch, ApiError } from '../api/client';
import type { AdminUser, Breadcrumb, ReviewItem } from '../types';
import { formatDateTime } from '../utils/format';
import { AdminRemoveModal, type RemovalTarget } from './AdminRemoveModal';
import { CustomSelect } from './CustomSelect';
import { DataTable, type Column } from './DataTable';
import { useFeedback } from './Feedback';
import { FilePreviewModal } from './FilePreviewModal';
import { nameColumn, sizeColumn } from './itemCells';
import { Menu, type MenuItem } from './Menu';
import { Alert, Pill, Segmented, Spinner } from './ui';

const PAGE = 50;

interface Page {
  items: ReviewItem[];
  breadcrumbs: Breadcrumb[];
  browsing: boolean;
  has_more: boolean;
}

const ownerOf = (i: ReviewItem) => (i.team_drive_id ? `the Team Drive “${i.team_drive_name}”` : `@${i.owner_username}`);

export const AdminFiles: React.FC<{
  users: AdminUser[];
  userId: string | null;
  folderId: string | null;
  onNavigate: (userId: string | null, folderId: string | null) => void;
  revision: number;
  /** Removing an item closes the reports about it. */
  onReportsChanged: () => void;
}> = ({ users, userId, folderId, onNavigate, revision, onReportsChanged }) => {
  const { toast } = useFeedback();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [state, setState] = useState<'active' | 'trashed'>('active');
  const [page, setPage] = useState<Page | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<RemovalTarget | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  // Searching or looking through Trash covers everything the chosen user has, not just this folder.
  const browsing = !query && state === 'active';

  const fetchPage = (offset: number) => {
    const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset), state });
    if (userId) params.set('user_id', userId);
    if (browsing && folderId) {
      params.set('parent_id', folderId);
      params.delete('user_id');
    }
    if (query) params.set('q', query);
    return apiFetch<Page>(`/api/v1/admin/files?${params}`);
  };

  useEffect(() => {
    let live = true;
    setLoading(true);
    fetchPage(0)
      .then((res) => {
        if (!live) return;
        setPage(res);
        setError('');
      })
      .catch((err) => {
        if (!live) return;
        setPage(null);
        setError(err instanceof ApiError ? err.message : 'Failed to load files');
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, folderId, query, state, revision, reload]);

  const loadMore = async () => {
    if (!page) return;
    setLoadingMore(true);
    try {
      const next = await fetchPage(page.items.length);
      const seen = new Set(page.items.map((i) => i.id));
      setPage({ ...next, breadcrumbs: page.breadcrumbs, items: [...page.items, ...next.items.filter((i) => !seen.has(i.id))] });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to load more files');
    } finally {
      setLoadingMore(false);
    }
  };

  const open = (item: ReviewItem) => {
    if (item.node_type === 'file') return setPreviewId(item.id);
    setSearch('');
    setQuery('');
    setState('active');
    onNavigate(userId, item.id);
  };

  const restore = async (item: ReviewItem) => {
    try {
      const res = await apiFetch<{ name: string }>(`/api/v1/admin/files/${item.id}/restore`, { method: 'POST' });
      toast(`Restored “${res.name}”`);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'The item could not be restored');
    }
    setReload((r) => r + 1);
  };

  const remove = (item: ReviewItem, mode: RemovalTarget['mode']) =>
    setRemoving({ id: item.id, name: item.name, nodeType: item.node_type, owner: ownerOf(item), mode });

  const menuFor = (item: ReviewItem): MenuItem[] => {
    const icon = <Trash2 className="w-4 h-4" />;
    const toTrash: MenuItem = { label: 'Move to Trash', icon, onSelect: () => remove(item, 'trash'), danger: true };
    return [
      ...(item.is_trashed
        ? [
            { label: 'Restore', icon: <RotateCcw className="w-4 h-4" />, onSelect: () => void restore(item) },
            ...(item.removed_by_admin ? [] : [{ ...toTrash, label: 'Lock in Trash' }]),
          ]
        : [toTrash]),
      { label: 'Delete Forever', icon, onSelect: () => remove(item, 'purge'), danger: true },
    ];
  };

  const columns: Column<ReviewItem>[] = [
    nameColumn<ReviewItem>({ open: (i) => open(i as ReviewItem) }),
    {
      key: 'owner',
      header: 'Owner',
      width: 150,
      drop: 4,
      cell: (i) => (
        <span className="min-w-0" title={i.created_by_username ? `Added by @${i.created_by_username}` : undefined}>
          <span className="block truncate text-ink">{i.team_drive_name || `@${i.owner_username}`}</span>
          {i.team_drive_id && <span className="block text-2xs text-ink-mute">Team Drive</span>}
        </span>
      ),
    },
    {
      key: 'path',
      header: 'Location',
      minWidth: 150,
      drop: 1,
      cell: (i) => (
        <span className="name-cap" title={i.path || 'Top level'}>
          {i.path || '—'}
        </span>
      ),
    },
    sizeColumn as Column<ReviewItem>,
    {
      key: 'date',
      header: state === 'trashed' ? 'Deleted' : 'Last Modified',
      width: 180,
      drop: 2,
      cell: (i) => (
        <span className="whitespace-nowrap">{formatDateTime(state === 'trashed' ? i.trashed_at : i.updated_at)}</span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: 160,
      drop: 3,
      cell: (i) =>
        i.open_reports > 0 ? (
          <Pill tone="warn">{i.open_reports === 1 ? 'Reported' : `${i.open_reports} reports`}</Pill>
        ) : i.removed_by_admin ? (
          <Pill tone="danger">Removed by admin</Pill>
        ) : i.is_trashed ? (
          <Pill>In Trash</Pill>
        ) : i.link_count || i.share_count ? (
          <Pill tone="brand">Shared</Pill>
        ) : (
          <Pill>Active</Pill>
        ),
    },
    {
      key: 'actions',
      header: 'Actions',
      width: 140,
      cell: (i) => (
        <>
          {i.node_type === 'file' && (
            <>
              <button type="button" className="icon-btn" title="Preview" aria-label={`Preview ${i.name}`} onClick={() => open(i)}>
                <Eye className="w-4 h-4" />
              </button>
              <a href={ADMIN_REVIEW.download(i.id)} className="icon-btn" title="Download" aria-label={`Download ${i.name}`}>
                <Download className="w-4 h-4" />
              </a>
            </>
          )}
          <Menu label={`More actions for ${i.name}`} items={menuFor(i)}>
            <MoreHorizontal className="w-4 h-4" />
          </Menu>
        </>
      ),
    },
  ];

  const user = users.find((u) => u.id === userId);
  const crumbs = browsing ? page?.breadcrumbs || [] : [];

  return (
    <>
      <p className="mb-4 text-sm text-ink-sub">
        Files of every user and Team Drive. Opening, downloading, removing or restoring one here is recorded in the audit
        log under your name.
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <CustomSelect
          value={userId || ''}
          onChange={(id) => onNavigate(id || null, null)}
          searchable={users.length > 8}
          ariaLabel="Whose files"
          className="w-[240px]"
          options={[
            { value: '', label: 'All users and Team Drives' },
            ...users.map((u) => ({ value: u.id, label: u.display_name, description: `@${u.username}` })),
          ]}
        />
        <div className="relative w-full max-w-[320px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-mute" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="File name or full SHA-256"
            aria-label="Find files"
            className="input !pl-9"
          />
        </div>
        <Segmented
          label="Which files"
          value={state}
          onChange={setState}
          options={[
            { value: 'active', label: 'Active' },
            { value: 'trashed', label: 'In Trash' },
          ]}
        />
      </div>

      {crumbs.length > 0 && (
        <nav aria-label="Folder path" className="mb-3 flex flex-wrap items-center gap-1 text-sm text-ink-sub">
          <button type="button" className="rounded hover:text-ink" onClick={() => onNavigate(userId, null)}>
            {user ? user.display_name : 'All files'}
          </button>
          {crumbs.map((c, idx) => (
            <React.Fragment key={c.id}>
              <ChevronRight className="w-3.5 h-3.5 text-ink-mute" />
              {idx === crumbs.length - 1 ? (
                <span className="name-cap font-medium text-ink" title={c.name}>
                  {c.name}
                </span>
              ) : (
                <button
                  type="button"
                  title={c.name}
                  className="name-cap rounded hover:text-ink"
                  onClick={() => onNavigate(userId, c.id)}
                >
                  {c.name}
                </button>
              )}
            </React.Fragment>
          ))}
        </nav>
      )}

      {error && <Alert className="mb-4">{error}</Alert>}

      <DataTable
        label="Files of all users"
        loading={loading}
        rows={page?.items || []}
        rowKey={(i) => i.id}
        empty={
          query ? `No files match “${query}”.` : state === 'trashed' ? 'Nothing in Trash.' : folderId ? 'This folder is empty.' : 'No files yet.'
        }
        // Every row sits in the same folder while browsing; the path above already says which.
        columns={page?.browsing ? columns.filter((c) => c.key !== 'path') : columns}
      />
      {page?.has_more && !loading && (
        <div className="mt-4 flex justify-center">
          <button type="button" disabled={loadingMore} onClick={loadMore} className="btn-secondary">
            {loadingMore && <Spinner />}
            Load More
          </button>
        </div>
      )}

      {previewId && <FilePreviewModal nodeId={previewId} source={ADMIN_REVIEW} onClose={() => setPreviewId(null)} />}
      {removing && (
        <AdminRemoveModal
          target={removing}
          onClose={() => setRemoving(null)}
          onRemoved={() => {
            setReload((r) => r + 1);
            onReportsChanged();
          }}
        />
      )}
    </>
  );
};
