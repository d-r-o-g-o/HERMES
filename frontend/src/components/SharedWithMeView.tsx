import React, { useState } from 'react';
import { Users } from 'lucide-react';
import type { ItemActions } from '../actions';
import type { NodeItem } from '../types';
import { formatBytes, formatDate, formatDateTime, permissionRank } from '../utils/format';
import { DataTable } from './DataTable';
import { ViewSwitch, type ViewMode } from './DriveWorkspace';
import { actionsColumn, ItemCard, nameColumn, sizeColumn } from './itemCells';
import { EmptyState, PageHeader, Pill, Segmented } from './ui';

const PermissionPill: React.FC<{ item: NodeItem }> = ({ item }) => {
  const rank = permissionRank(item.effective_permission);
  return rank >= 3 ? <Pill tone="brand">Can Edit</Pill> : rank === 2 ? <Pill>Upload Only</Pill> : <Pill>View Only</Pill>;
};

export const SharedWithMeView: React.FC<{
  items: NodeItem[];
  loading: boolean;
  viewMode: ViewMode;
  onViewMode: (v: ViewMode) => void;
  inspectId: string | null;
  actions: ItemActions;
}> = ({ items, loading, viewMode, onViewMode, inspectId, actions }) => {
  const [filter, setFilter] = useState<'all' | 'folder' | 'file'>('all');
  const visible = filter === 'all' ? items : items.filter((i) => i.node_type === filter);

  return (
    <div className="p-4 md:p-6">
      <PageHeader title="Shared with Me">
        <Segmented
          label="Filter"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All Shared' },
            { value: 'folder', label: 'Folders' },
            { value: 'file', label: 'Files' },
          ]}
        />
        <ViewSwitch value={viewMode} onChange={onViewMode} />
      </PageHeader>

      {!loading && visible.length === 0 ? (
        <EmptyState
          icon={<Users className="w-6 h-6" />}
          title={items.length ? `No shared ${filter === 'folder' ? 'folders' : 'files'}` : 'Nothing shared with you yet'}
        >
          When a colleague shares a file or folder with you or one of your groups, it appears here.
        </EmptyState>
      ) : viewMode === 'grid' ? (
        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(280px,100%),1fr))]">
          {visible.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              actions={actions}
              selected={item.id === inspectId}
              footer={[
                item.node_type === 'file' && formatBytes(item.size_bytes),
                `Shared by ${item.shared_by_name || item.owner_display_name || 'a colleague'}`,
                formatDate(item.shared_at),
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          ))}
        </div>
      ) : (
        <DataTable
          label="Shared with me"
          loading={loading}
          rows={visible}
          rowKey={(i) => i.id}
          isSelected={(i) => i.id === inspectId}
          columns={[
            nameColumn(actions, { star: true }),
            { key: 'by', header: 'Shared By', width: 170, drop: 5, cell: (i) => i.shared_by_name || i.owner_display_name || '—' },
            { key: 'perm', header: 'Permission', width: 130, drop: 6, cell: (i) => <PermissionPill item={i} /> },
            sizeColumn,
            { key: 'date', header: 'Shared Date', width: 190, drop: 1, cell: (i) => <span className="whitespace-nowrap">{formatDateTime(i.shared_at)}</span> },
            actionsColumn(actions),
          ]}
        />
      )}
    </div>
  );
};
