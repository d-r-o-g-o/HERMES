import React, { useEffect, useState } from 'react';
import { Clock, RotateCcw, Trash2 } from 'lucide-react';
import type { ItemActions } from '../actions';
import { useItemLocations } from '../hooks/useItemLocations';
import type { NodeItem } from '../types';
import { formatDateTime } from '../utils/format';
import { DataTable } from './DataTable';
import { nameColumn, sizeColumn } from './itemCells';
import { Alert, EmptyState, PageHeader, Pill } from './ui';

export const TrashView: React.FC<{
  items: NodeItem[];
  loading: boolean;
  retentionDays: number;
  isAdmin: boolean;
  canPurge: (item: NodeItem) => boolean;
  actions: ItemActions;
  onEmptyTrash: () => void;
}> = ({ items, loading, retentionDays, isAdmin, canPurge, actions, onEmptyTrash }) => {
  const locations = useItemLocations(items);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const chosen = items.filter((i) => selected.has(i.id));
  // Items an administrator removed can only be restored or deleted by an administrator.
  const selectable = items.filter((i) => !i.removed_by_admin || isAdmin);
  const hasPersonal = selectable.some((i) => i.space_type === 'personal');

  useEffect(() => setSelected(new Set()), [items]);

  const daysLeft = (item: NodeItem) =>
    item.trashed_at
      ? Math.max(0, Math.ceil(retentionDays - (Date.now() - new Date(item.trashed_at).getTime()) / 86400000))
      : retentionDays;

  return (
    <div className="p-4 md:p-6">
      <PageHeader title="Trash">
        {chosen.length > 0 && (
          <>
            <span className="text-sm text-ink-sub">{chosen.length} selected</span>
            <button type="button" className="btn-secondary" onClick={() => actions.restore(chosen)}>
              <RotateCcw className="w-4 h-4" />
              Restore
            </button>
            {chosen.every(canPurge) && (
              <button type="button" className="btn-danger" onClick={() => actions.purge(chosen)}>
                Delete Forever
              </button>
            )}
          </>
        )}
        <button
          type="button"
          className="btn-danger"
          disabled={!hasPersonal}
          title="Permanently deletes everything in your personal Trash. Team Drive items are not affected."
          onClick={onEmptyTrash}
        >
          <Trash2 className="w-4 h-4" />
          Empty Trash
        </button>
      </PageHeader>

      <Alert tone="neutral" className="mb-5">
        <span className="flex items-start gap-2.5">
          <Clock className="w-4 h-4 mt-0.5 shrink-0" />
          Items in Trash are retained for {retentionDays} days before automatic permanent deletion and still count toward
          your personal storage quota.
        </span>
      </Alert>

      {!loading && items.length === 0 ? (
        <EmptyState icon={<Trash2 className="w-6 h-6" />} title="Trash is empty" />
      ) : (
        <DataTable
          label="Trash"
          loading={loading}
          rows={items}
          rowKey={(i) => i.id}
          isSelected={(i) => selected.has(i.id)}
          columns={[
            {
              key: 'select',
              width: 48,
              drop: 5,
              header: (
                <input
                  type="checkbox"
                  className="checkbox"
                  aria-label="Select all"
                  checked={selectable.length > 0 && selected.size === selectable.length}
                  disabled={selectable.length === 0}
                  onChange={(e) => setSelected(new Set(e.target.checked ? selectable.map((i) => i.id) : []))}
                />
              ),
              cell: (i) => (
                <input
                  type="checkbox"
                  className="checkbox"
                  aria-label={`Select ${i.name}`}
                  checked={selected.has(i.id)}
                  disabled={!selectable.includes(i)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(i.id);
                    else next.delete(i.id);
                    setSelected(next);
                  }}
                />
              ),
            },
            nameColumn(actions, { inert: true }),
            {
              key: 'path',
              drop: 2,
              header: 'Original Path',
              minWidth: 170,
              cell: (i) => (
                <span className="name-cap" title={locations[i.id]?.path}>
                  {locations[i.id]?.path || '…'}
                </span>
              ),
            },
            sizeColumn,
            { key: 'deleted', header: 'Deleted Date', width: 190, drop: 1, cell: (i) => <span className="whitespace-nowrap">{formatDateTime(i.trashed_at)}</span> },
            {
              key: 'purge',
              header: 'Auto-Purge In',
              width: 130,
              drop: 3,
              cell: (i) => {
                const d = daysLeft(i);
                return <Pill tone={d <= 3 ? 'danger' : d <= 7 ? 'warn' : 'neutral'}>{d === 1 ? '1 day' : `${d} days`}</Pill>;
              },
            },
            {
              key: 'actions',
              header: 'Actions',
              width: 230,
              cell: (i) => !selectable.includes(i) ? (
                <Pill tone="danger" title="An administrator removed this item. Only an administrator can restore or delete it.">
                  Removed by admin
                </Pill>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => actions.restore([i])}
                    className="btn btn-sm text-brand-hover hover:bg-brand-tint"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Restore
                  </button>
                  {canPurge(i) && (
                    <button
                      type="button"
                      onClick={() => actions.purge([i])}
                      className="btn btn-sm text-danger hover:bg-danger/[0.12]"
                    >
                      Delete Forever
                    </button>
                  )}
                </>
              ),
            },
          ]}
        />
      )}
    </div>
  );
};
