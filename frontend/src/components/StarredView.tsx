import React from 'react';
import { Star } from 'lucide-react';
import type { ItemActions } from '../actions';
import { useItemLocations } from '../hooks/useItemLocations';
import type { NodeItem } from '../types';
import { formatBytes, formatDate } from '../utils/format';
import { DataTable } from './DataTable';
import { ViewSwitch, type ViewMode } from './DriveWorkspace';
import { actionsColumn, ItemCard, modifiedColumn, nameColumn, sizeColumn } from './itemCells';
import { EmptyState, PageHeader } from './ui';

export const StarredView: React.FC<{
  items: NodeItem[];
  loading: boolean;
  viewMode: ViewMode;
  onViewMode: (v: ViewMode) => void;
  inspectId: string | null;
  actions: ItemActions;
  onOpenParent: (item: NodeItem) => void;
}> = ({ items, loading, viewMode, onViewMode, inspectId, actions, onOpenParent }) => {
  const locations = useItemLocations(items);

  return (
    <div className="p-4 md:p-6">
      <PageHeader title="Starred">
        <ViewSwitch value={viewMode} onChange={onViewMode} />
      </PageHeader>

      {!loading && items.length === 0 ? (
        <EmptyState icon={<Star className="w-6 h-6" />} title="No starred files or folders">
          Open the ••• menu on any file or folder and choose Star to keep it one click away here.
        </EmptyState>
      ) : viewMode === 'grid' ? (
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
      ) : (
        <DataTable
          label="Starred"
          loading={loading}
          rows={items}
          rowKey={(i) => i.id}
          isSelected={(i) => i.id === inspectId}
          columns={[
            {
              key: 'star',
              header: 'Star',
              width: 64,
              drop: 5,
              cell: (i) => (
                <button
                  type="button"
                  className="icon-btn"
                  title="Remove star"
                  aria-label={`Remove star from ${i.name}`}
                  onClick={() => actions.star([i], false)}
                >
                  <Star className="w-4 h-4 fill-warn text-warn" />
                </button>
              ),
            },
            nameColumn(actions),
            {
              key: 'loc',
              header: 'Original Location',
              minWidth: 180,
              drop: 4.5,
              cell: (i) => (
                <button
                  type="button"
                  onClick={() => onOpenParent(i)}
                  className="name-cap hover:text-brand-hover hover:underline"
                  title={locations[i.id]?.path}
                >
                  {locations[i.id]?.path || '…'}
                </button>
              ),
            },
            sizeColumn,
            modifiedColumn,
            actionsColumn(actions),
          ]}
        />
      )}
    </div>
  );
};
