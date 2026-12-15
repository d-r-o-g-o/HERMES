import React from 'react';
import {
  Copy,
  Download,
  Eye,
  Flag,
  FolderInput,
  History,
  Info,
  MoreHorizontal,
  Pencil,
  Share2,
  Star,
  Trash2,
} from 'lucide-react';
import { downloadUrl, type ItemActions } from '../actions';
import type { NodeItem } from '../types';
import { fileExt, fileKind, KIND_LABEL } from '../utils/fileKind';
import { formatBytes, formatDateTime, permissionRank } from '../utils/format';
import type { Column } from './DataTable';
import { Menu, type MenuItem } from './Menu';
import { CopyButton, FileTile, Pill } from './ui';

export function typeLabel(item: Pick<NodeItem, 'name' | 'mime_type' | 'node_type'>): string {
  const kind = KIND_LABEL[fileKind(item.name, item.mime_type, item.node_type)];
  const ext = item.node_type === 'file' ? fileExt(item.name) : '';
  return ext && ext.length <= 6 && ext.toUpperCase() !== kind.toUpperCase() ? `${kind} · .${ext}` : kind;
}

export const AccessPill: React.FC<{ item: NodeItem }> = ({ item }) => {
  if ((item.link_count || 0) > 0) return <Pill tone="brand">Shared (Internal Link)</Pill>;
  if ((item.share_count || 0) > 0) return <Pill tone="brand">Shared</Pill>;
  if (item.space_type === 'team_drive') return <Pill>Team Drive</Pill>;
  return <Pill>Internal Only</Pill>;
};

export function nameColumn<T extends NodeItem>(actions: Pick<ItemActions, 'open'>, opts: { star?: boolean; inert?: boolean } = {}): Column<T> {
  return {
    key: 'name',
    header: 'Name & Type',
    minWidth: 200,
    cell: (item) => {
      const body = (
        <>
          <FileTile name={item.name} mime={item.mime_type} nodeType={item.node_type} />
          <span className="min-w-0 text-left">
            <span className="block name-cap text-sm font-medium text-ink" title={item.name}>
              {item.name}
            </span>
            <span className="block text-2xs text-ink-mute">
              {typeLabel(item)}
              {item.node_type === 'file' && item.version_num > 1 && ` · v${item.version_num}`}
              {opts.star && item.is_starred && (
                <Star className="inline w-3 h-3 ml-1.5 -mt-0.5 fill-warn text-warn" aria-label="Starred" />
              )}
            </span>
          </span>
        </>
      );
      return opts.inert ? (
        <span className="name-block">{body}</span>
      ) : (
        <button
          type="button"
          onClick={() => actions.open(item)}
          className="name-block rounded-md hover:[&_.text-ink]:text-brand-hover"
        >
          {body}
        </button>
      );
    },
  };
}

export const sizeColumn: Column<NodeItem> = {
  key: 'size',
  header: 'Size',
  width: 110,
  drop: 4,
  cell: (item) => (
    <span className="whitespace-nowrap">{item.node_type === 'file' ? formatBytes(item.size_bytes) : '—'}</span>
  ),
};

export const hashColumn: Column<NodeItem> = {
  key: 'sha',
  header: 'SHA-256 Checksum',
  width: 180,
  drop: 2,
  cell: (item) =>
    item.sha256_hex ? (
      <CopyButton
        text={item.sha256_hex}
        title={`Copy full SHA-256: ${item.sha256_hex}`}
        className="inline-flex items-center gap-1.5 font-mono text-xs text-ink-sub hover:text-ink rounded"
      >
        <span>
          {item.sha256_hex.slice(0, 6)}…{item.sha256_hex.slice(-4)}
        </span>
      </CopyButton>
    ) : (
      '—'
    ),
};

export const modifiedColumn: Column<NodeItem> = {
  key: 'modified',
  header: 'Last Modified',
  width: 190,
  drop: 1,
  cell: (item) => <span className="whitespace-nowrap">{formatDateTime(item.updated_at)}</span>,
};

export function itemMenu(item: NodeItem, actions: ItemActions): MenuItem[] {
  const canEdit = permissionRank(item.effective_permission) >= 3;
  const isFile = item.node_type === 'file';
  const i = 'w-4 h-4';
  return [
    { label: 'Details', icon: <Info className={i} />, onSelect: () => actions.inspect(item.id) },
    ...(isFile ? [{ label: 'Preview', icon: <Eye className={i} />, onSelect: () => actions.preview(item.id) }] : []),
    ...(isFile
      ? [{ label: 'Version History', icon: <History className={i} />, onSelect: () => actions.versions(item.id) }]
      : []),
    {
      label: item.is_starred ? 'Remove Star' : 'Star',
      icon: <Star className={i} />,
      onSelect: () => actions.star([item], !item.is_starred),
    },
    ...(canEdit
      ? [
          { label: 'Rename', icon: <Pencil className={i} />, onSelect: () => actions.rename(item), separatorBefore: true },
          { label: 'Move', icon: <FolderInput className={i} />, onSelect: () => actions.move([item]) },
          ...(isFile
            ? [{ label: 'Make a Copy', icon: <Copy className={i} />, onSelect: () => actions.duplicate(item) }]
            : []),
          {
            label: 'Move to Trash',
            icon: <Trash2 className={i} />,
            onSelect: () => actions.trash([item]),
            danger: true,
            separatorBefore: true,
          },
        ]
      : []),
    ...(item.effective_permission !== 'owner'
      ? [
          {
            label: 'Report',
            icon: <Flag className={i} />,
            onSelect: () => actions.report(item),
            separatorBefore: !canEdit,
          },
        ]
      : []),
  ];
}

export function actionsColumn(actions: ItemActions): Column<NodeItem> {
  return {
    key: 'actions',
    header: 'Actions',
    width: 150,
    cell: (item) => (
      <>
        <a
          href={downloadUrl(item)}
          className="icon-btn"
          title={item.node_type === 'folder' ? 'Download as .zip' : 'Download'}
          aria-label={`Download ${item.name}`}
        >
          <Download className="w-4 h-4" />
        </a>
        <button
          type="button"
          className="icon-btn"
          title="Share"
          aria-label={`Share ${item.name}`}
          onClick={() => actions.share(item)}
        >
          <Share2 className="w-4 h-4" />
        </button>
        <Menu label={`More actions for ${item.name}`} items={itemMenu(item, actions)}>
          <MoreHorizontal className="w-4 h-4" />
        </Menu>
      </>
    ),
  };
}

/** Card used by every grid view. `footer` is the metadata line. */
export const ItemCard: React.FC<{
  item: NodeItem;
  actions: ItemActions;
  footer: React.ReactNode;
  selected?: boolean;
}> = ({ item, actions, footer, selected }) => (
  <div
    className={`card relative p-4 flex flex-col gap-3 transition-colors hover:border-line-strong ${
      selected ? '!border-brand' : ''
    }`}
  >
    <div className="flex items-start justify-between">
      <FileTile name={item.name} mime={item.mime_type} nodeType={item.node_type} />
      <div className="relative z-10 flex -mr-1.5 -mt-1">
        <button
          type="button"
          className="icon-btn"
          title="Share"
          aria-label={`Share ${item.name}`}
          onClick={() => actions.share(item)}
        >
          <Share2 className="w-4 h-4" />
        </button>
        <Menu label={`More actions for ${item.name}`} items={itemMenu(item, actions)}>
          <MoreHorizontal className="w-4 h-4" />
        </Menu>
      </div>
    </div>
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => actions.open(item)}
        title={item.name}
        className="block w-full text-left text-base font-semibold text-ink truncate after:absolute after:inset-0 after:rounded-lg"
      >
        {item.name}
      </button>
      <div className="mt-1 text-xs text-ink-mute">{footer}</div>
    </div>
  </div>
);
