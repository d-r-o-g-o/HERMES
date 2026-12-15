import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  Download,
  Folder,
  FolderInput,
  LayoutGrid,
  List,
  MoreHorizontal,
  SearchX,
  Share2,
  Star,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { downloadAll, downloadUrl, type ItemActions } from '../actions';
import type { Breadcrumb, ConflictPolicy, NodeItem } from '../types';
import { formatBytes, formatDate, permissionRank } from '../utils/format';
import { CustomSelect } from './CustomSelect';
import { DataTable, type Column } from './DataTable';
import { Menu } from './Menu';
import { AccessPill, actionsColumn, hashColumn, ItemCard, itemMenu, modifiedColumn, nameColumn, sizeColumn } from './itemCells';
import { EmptyState, Pill, Segmented } from './ui';

export type ViewMode = 'table' | 'grid';

export const ViewSwitch: React.FC<{ value: ViewMode; onChange: (v: ViewMode) => void }> = ({ value, onChange }) => (
  <Segmented
    label="View"
    value={value}
    onChange={onChange}
    options={[
      { value: 'table', label: 'List View', icon: <List className="w-3.5 h-3.5" />, hideLabel: true },
      { value: 'grid', label: 'Grid View', icon: <LayoutGrid className="w-3.5 h-3.5" />, hideLabel: true },
    ]}
  />
);

interface DriveWorkspaceProps {
  rootLabel: string;
  isSearch?: boolean;
  folderId: string | null;
  breadcrumbs: Breadcrumb[];
  onNavigateFolder: (folderId: string | null) => void;
  items: NodeItem[];
  loading: boolean;
  viewMode: ViewMode;
  onViewMode: (v: ViewMode) => void;
  canUpload: boolean;
  conflictPolicy: ConflictPolicy;
  onConflictPolicy: (p: ConflictPolicy) => void;
  transferSummary: { active: number; failed: number };
  onUploadFiles: () => void;
  onManageMembers?: () => void;
  inspectId: string | null;
  actions: ItemActions;
}

export const DriveWorkspace: React.FC<DriveWorkspaceProps> = ({
  rootLabel,
  isSearch,
  folderId,
  breadcrumbs,
  onNavigateFolder,
  items,
  loading,
  viewMode,
  onViewMode,
  canUpload,
  conflictPolicy,
  onConflictPolicy,
  transferSummary,
  onUploadFiles,
  onManageMembers,
  inspectId,
  actions,
}) => {
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Keep only ids that are still listed, so a refresh or navigation never leaves hidden selections.
  useEffect(() => {
    setSelected((prev) => {
      const next = new Set(items.filter((i) => prev.has(i.id)).map((i) => i.id));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);

  const selectedItems = items.filter((i) => selected.has(i.id));
  const allEditable = selectedItems.every((i) => permissionRank(i.effective_permission) >= 3);
  const totalBytes = items.reduce((sum, i) => sum + (i.node_type === 'file' ? i.size_bytes : 0), 0);

  const quickFolders = useMemo(
    () =>
      items
        .filter((i) => i.node_type === 'folder')
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
        .slice(0, 4),
    [items]
  );

  const columns: Column<NodeItem>[] = [
    {
      key: 'select',
      width: 48,
      drop: 5,
      header: (
        <input
          type="checkbox"
          className="checkbox"
          aria-label="Select all"
          checked={items.length > 0 && selected.size === items.length}
          ref={(el) => {
            if (el) el.indeterminate = selected.size > 0 && selected.size < items.length;
          }}
          onChange={(e) => setSelected(new Set(e.target.checked ? items.map((i) => i.id) : []))}
        />
      ),
      cell: (item) => (
        <input
          type="checkbox"
          className="checkbox"
          aria-label={`Select ${item.name}`}
          checked={selected.has(item.id)}
          onChange={(e) =>
            setSelected((prev) => {
              const next = new Set(prev);
              if (e.target.checked) next.add(item.id);
              else next.delete(item.id);
              return next;
            })
          }
        />
      ),
    },
    nameColumn(actions, { star: true }),
    sizeColumn,
    hashColumn,
    modifiedColumn,
    { key: 'status', header: 'Status', width: 170, drop: 3, cell: (item) => <AccessPill item={item} /> },
    actionsColumn(actions),
  ];

  const crumbs = breadcrumbs.length ? breadcrumbs : [];

  return (
    <div className="p-4 md:p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-1.5 text-[18px] leading-7 font-semibold tracking-[-0.01em]">
            {isSearch || !folderId ? (
              <span className="text-ink">{rootLabel}</span>
            ) : (
              <button type="button" onClick={() => onNavigateFolder(null)} className="text-ink-sub hover:text-ink">
                {rootLabel}
              </button>
            )}
            {crumbs.map((bc, i) => (
              <React.Fragment key={bc.id}>
                <ChevronRight className="w-4 h-4 text-ink-mute" />
                {i === crumbs.length - 1 ? (
                  <span className="text-ink break-all">{bc.name}</span>
                ) : (
                  <button type="button" onClick={() => onNavigateFolder(bc.id)} className="text-ink-sub hover:text-ink">
                    {bc.name}
                  </button>
                )}
              </React.Fragment>
            ))}
          </h1>
          <p className="text-xs text-ink-mute">
            {items.length} item{items.length === 1 ? '' : 's'}
            {totalBytes > 0 && ` · ${formatBytes(totalBytes)} in files`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onManageMembers && (
            <button type="button" onClick={onManageMembers} className="btn-secondary !h-[34px]">
              <Users className="w-4 h-4" />
              Members
            </button>
          )}
          {folderId && !isSearch && (
            <a href={downloadUrl({ id: folderId, node_type: 'folder' })} className="btn-secondary !h-[34px]">
              <Download className="w-4 h-4" />
              Download .zip
            </a>
          )}
          <ViewSwitch value={viewMode} onChange={onViewMode} />
          {canUpload && (
            <>
              <CustomSelect
                value={conflictPolicy}
                onChange={(v) => onConflictPolicy(v as ConflictPolicy)}
                title="What happens when an uploaded filename already exists"
                className="w-[230px]"
                buttonClassName="!h-[34px] !bg-elevated"
                minMenuWidth={270}
                options={[
                  { value: 'auto_rename', label: 'Duplicates: Auto-Rename', description: 'Keeps both, adds (1), (2)…' },
                  { value: 'overwrite', label: 'Duplicates: New Version', description: 'Replaces, keeps the old one in history' },
                  { value: 'reject', label: 'Duplicates: Skip', description: 'Leaves the existing file untouched' },
                ]}
              />
              <Pill
                tone={transferSummary.failed ? 'danger' : transferSummary.active ? 'brand' : 'ok'}
                className="!h-[34px] !px-3 !rounded-md"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-current" />
                {transferSummary.active
                  ? `${transferSummary.active} uploading`
                  : transferSummary.failed
                  ? `${transferSummary.failed} failed`
                  : 'No pending transfers'}
              </Pill>
            </>
          )}
        </div>
      </div>

      {selectedItems.length > 0 && viewMode === 'table' && (
        <div className="sticky top-3 z-20 mb-5 min-h-[48px] pl-4 pr-2 py-1.5 rounded-lg bg-elevated border border-brand flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <span className="mr-auto text-sm font-medium text-ink">
            {selectedItems.length} item{selectedItems.length === 1 ? '' : 's'} selected
          </span>
          <button type="button" className="btn-secondary btn-sm" onClick={() => void downloadAll(selectedItems)}>
            <Download className="w-3.5 h-3.5" /> Download
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={!allEditable}
            title={allEditable ? undefined : 'You need Editor access to every selected item'}
            onClick={() => actions.move(selectedItems)}
          >
            <FolderInput className="w-3.5 h-3.5" /> Move
          </button>
          <button type="button" className="btn-secondary btn-sm" onClick={() => actions.star(selectedItems, true)}>
            <Star className="w-3.5 h-3.5" /> Star
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={selectedItems.length !== 1}
            title={selectedItems.length === 1 ? undefined : 'Select a single item to share it'}
            onClick={() => actions.share(selectedItems[0])}
          >
            <Share2 className="w-3.5 h-3.5" /> Share
          </button>
          <button
            type="button"
            className="btn-danger btn-sm"
            disabled={!allEditable}
            title={allEditable ? undefined : 'You need Editor access to every selected item'}
            onClick={() => actions.trash(selectedItems)}
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
          <button type="button" className="icon-btn" aria-label="Clear selection" onClick={() => setSelected(new Set())}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {!loading && items.length === 0 ? (
        isSearch ? (
          <EmptyState icon={<SearchX className="w-6 h-6" />} title="No matches">
            Try a shorter part of the filename, or the first characters of its SHA-256 checksum.
          </EmptyState>
        ) : (
          <EmptyState
            tall
            icon={<Folder className="w-6 h-6" />}
            title="Nothing here yet"
            action={
              canUpload && (
                <button type="button" onClick={onUploadFiles} className="btn-secondary">
                  <Upload className="w-4 h-4" />
                  Upload Files
                </button>
              )
            }
          >
            {canUpload
              ? 'Drag & drop files or entire directories anywhere on this window, or use the Upload buttons on the left.'
              : 'This folder is empty.'}
          </EmptyState>
        )
      ) : viewMode === 'table' ? (
        <>
          {!isSearch && quickFolders.length > 0 && (
            <section className="mb-6" aria-label="Folder quick access">
              <h2 className="mb-3 text-xs font-semibold text-ink-sub">Folder / Quick Access</h2>
              <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(220px,1fr))]">
                {quickFolders.map((f) => (
                  <div key={f.id} className="card relative hover:border-line-strong transition-colors">
                    <div className="p-4 pb-3">
                      <div className="mb-2.5 flex items-center justify-between">
                        <Folder className="w-5 h-5 text-brand" />
                        <span className="relative z-10 -mr-1.5 -my-1">
                          <Menu label={`More actions for ${f.name}`} items={itemMenu(f, actions)}>
                            <MoreHorizontal className="w-4 h-4" />
                          </Menu>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => actions.open(f)}
                        title={f.name}
                        className="block w-full text-left text-base font-semibold text-ink truncate after:absolute after:inset-0 after:rounded-lg"
                      >
                        {f.name}
                      </button>
                      <div className="mt-2">
                        <AccessPill item={f} />
                      </div>
                    </div>
                    <div className="px-4 py-2 border-t border-line text-2xs text-ink-mute">
                      Last Modified: {formatDate(f.updated_at)}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
          <DataTable
            label={rootLabel}
            columns={columns}
            rows={items}
            rowKey={(i) => i.id}
            loading={loading}
            isSelected={(i) => selected.has(i.id) || i.id === inspectId}
          />
        </>
      ) : (
        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(220px,1fr))]">
          {items.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              actions={actions}
              selected={item.id === inspectId}
              footer={`${item.node_type === 'file' ? `${formatBytes(item.size_bytes)} · ` : ''}${formatDate(item.updated_at)}`}
            />
          ))}
        </div>
      )}
    </div>
  );
};
