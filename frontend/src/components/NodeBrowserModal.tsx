import React, { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { Breadcrumb, NodeItem } from '../types';
import { Alert, FileIcon, Modal, Spinner } from './ui';

interface NodeBrowserModalProps {
  title: string;
  confirmLabel: string;
  /** 'folder' picks the folder being viewed; 'item' picks a highlighted file or folder. */
  mode: 'folder' | 'item';
  rootLabel: string;
  teamDriveId?: string | null;
  startFolderId?: string | null;
  /** False inside someone else's shared folder, where the drive root is off limits. */
  allowRoot?: boolean;
  excludeIds?: string[];
  onClose: () => void;
  onConfirm: (choice: { folderId: string | null; item: NodeItem | null }) => Promise<void> | void;
}

export const NodeBrowserModal: React.FC<NodeBrowserModalProps> = ({
  title,
  confirmLabel,
  mode,
  rootLabel,
  teamDriveId,
  startFolderId = null,
  allowRoot = true,
  excludeIds = [],
  onClose,
  onConfirm,
}) => {
  const [folderId, setFolderId] = useState<string | null>(startFolderId);
  const [items, setItems] = useState<NodeItem[]>([]);
  const [crumbs, setCrumbs] = useState<Breadcrumb[]>([]);
  const [chosen, setChosen] = useState<NodeItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    setChosen(null);
    const qs = folderId ? `?parent_id=${folderId}` : teamDriveId ? `?team_drive_id=${teamDriveId}` : '';
    apiFetch<{ items: NodeItem[]; breadcrumbs: Breadcrumb[] }>(`/api/v1/vfs/list${qs}`)
      .then((res) => {
        if (!live) return;
        setItems(res.items || []);
        setCrumbs(res.breadcrumbs || []);
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Could not open this folder'))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [folderId, teamDriveId]);

  const visible = items.filter((i) => (mode === 'item' || i.node_type === 'folder') && !excludeIds.includes(i.id));
  const ready = mode === 'item' ? chosen !== null : allowRoot || folderId !== null;

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!ready || loading || busy || !!error}
            onClick={async () => {
              setBusy(true);
              await onConfirm({ folderId, item: chosen });
              setBusy(false);
            }}
          >
            {busy && <Spinner />}
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-1 text-sm">
        <button
          type="button"
          disabled={!allowRoot || folderId === null}
          onClick={() => setFolderId(null)}
          className="font-medium text-ink enabled:hover:text-brand-hover"
        >
          {rootLabel}
        </button>
        {crumbs.map((c) => (
          <React.Fragment key={c.id}>
            <ChevronRight className="w-3.5 h-3.5 text-ink-mute" />
            <button type="button" onClick={() => setFolderId(c.id)} className="text-ink-sub hover:text-brand-hover">
              {c.name}
            </button>
          </React.Fragment>
        ))}
      </div>
      {error && <Alert className="mb-3">{error}</Alert>}
      <div className="h-[280px] overflow-y-auto rounded-lg border border-line bg-canvas p-1">
        {loading ? (
          <div className="h-full flex items-center justify-center text-ink-mute">
            <Spinner className="w-5 h-5" />
          </div>
        ) : visible.length === 0 ? (
          <p className="h-full flex items-center justify-center text-sm text-ink-mute">
            {mode === 'folder' ? 'No subfolders here.' : 'This folder is empty.'}
          </p>
        ) : (
          visible.map((item) => (
            <div
              key={item.id}
              className={`flex items-center rounded-md ${chosen?.id === item.id ? 'bg-brand-tint' : 'hover:bg-white/[0.04]'}`}
            >
              <button
                type="button"
                aria-pressed={mode === 'item' ? chosen?.id === item.id : undefined}
                onClick={() => (mode === 'item' ? setChosen(item) : setFolderId(item.id))}
                className="flex-1 min-w-0 h-9 px-2.5 flex items-center gap-2.5 text-left text-sm text-ink"
              >
                <FileIcon name={item.name} mime={item.mime_type} nodeType={item.node_type} className="w-4 h-4" />
                <span className="truncate" title={item.name}>{item.name}</span>
              </button>
              {item.node_type === 'folder' && (
                <button type="button" className="icon-btn mr-1" aria-label={`Open ${item.name}`} onClick={() => setFolderId(item.id)}>
                  <ChevronRight className="w-4 h-4" />
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </Modal>
  );
};
