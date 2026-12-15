import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import type { Breadcrumb, NodeDetailsResponse, NodeItem } from '../types';

export interface ItemLocation {
  path: string;
  parentId: string | null;
}

/**
 * Resolves each item's parent folder path. List endpoints do not return it, so this reads
 * item details, six at a time, and fills rows in as answers arrive.
 */
export function useItemLocations(items: NodeItem[]): Record<string, ItemLocation> {
  const [locations, setLocations] = useState<Record<string, ItemLocation>>({});

  useEffect(() => {
    let live = true;
    const queue = [...items];
    const worker = async () => {
      for (let item = queue.shift(); item && live; item = queue.shift()) {
        const { id, parent_id } = item;
        const root = item.team_drive_name || 'My Files';
        let parents: Breadcrumb[] = [];
        try {
          if (parent_id) {
            const res = await apiFetch<NodeDetailsResponse>(`/api/v1/vfs/nodes/${id}`);
            parents = (res.breadcrumbs || []).filter((b) => b.id !== id);
          }
        } catch {
          // Not readable any more; fall back to the drive name.
        }
        if (live) {
          setLocations((prev) => ({
            ...prev,
            [id]: { path: [root, ...parents.map((b) => b.name)].join(' / '), parentId: parent_id },
          }));
        }
      }
    };
    for (let i = 0; i < 6; i++) void worker();
    return () => {
      live = false;
    };
  }, [items]);

  return locations;
}
