import type { NodeItem } from './types';

/** What any view can ask the workspace to do with an item. */
export interface ItemActions {
  /** Folders navigate; files open the inspector. */
  open: (item: NodeItem) => void;
  inspect: (id: string) => void;
  preview: (id: string) => void;
  versions: (id: string) => void;
  /** Tells administrators about a sensitive or harmful item. */
  report: (item: ShareTarget) => void;
  share: (item: ShareTarget, tab?: 'people' | 'links') => void;
  star: (items: NodeItem[], starred: boolean) => void;
  rename: (item: NodeItem) => void;
  move: (items: NodeItem[]) => void;
  duplicate: (item: NodeItem) => void;
  trash: (items: NodeItem[]) => void;
  restore: (items: NodeItem[]) => void;
  purge: (items: NodeItem[]) => void;
}

export type ShareTarget = Pick<NodeItem, 'id' | 'name' | 'node_type'>;

export function downloadUrl(item: Pick<NodeItem, 'id' | 'node_type'>): string {
  return item.node_type === 'folder'
    ? `/api/v1/vfs/folders/${item.id}/archive.zip`
    : `/api/v1/files/${item.id}/download`;
}

/** Where a file's details and content are read from. */
export interface FileSource {
  details: (id: string) => string;
  preview: (id: string) => string;
  download: (id: string) => string;
  /** Items in Trash can be opened too. */
  includesTrash: boolean;
}

export const OWN_ACCESS: FileSource = {
  details: (id) => `/api/v1/vfs/nodes/${id}`,
  preview: (id) => `/api/v1/files/${id}/preview`,
  download: (id) => `/api/v1/files/${id}/download`,
  includesTrash: false,
};

/** Administrator access to anyone's files. The server records every open and download. */
export const ADMIN_REVIEW: FileSource = {
  details: (id) => `/api/v1/admin/files/${id}`,
  preview: (id) => `/api/v1/admin/files/${id}/preview`,
  download: (id) => `/api/v1/admin/files/${id}/download`,
  includesTrash: true,
};

/** Starts several downloads one after another; browsers drop simultaneous ones. */
export async function downloadAll(items: NodeItem[]) {
  for (const item of items) {
    const a = document.createElement('a');
    a.href = downloadUrl(item);
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    await new Promise((r) => setTimeout(r, 600));
  }
}
