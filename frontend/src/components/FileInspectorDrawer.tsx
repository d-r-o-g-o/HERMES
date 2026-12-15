import React, { useEffect, useState } from 'react';
import { Download, Flag, History, Link2, Lock, Trash2, Users, X } from 'lucide-react';
import { downloadUrl, type ItemActions } from '../actions';
import { apiFetch } from '../api/client';
import { useFilePreview } from '../hooks/useFilePreview';
import { useNodeDetails } from '../hooks/useNodeDetails';
import type { NodeItem, ShareLinkEntry } from '../types';
import { fileExt } from '../utils/fileKind';
import { copyToClipboard, formatBytes, formatDateTime, permissionRank } from '../utils/format';
import { useFeedback } from './Feedback';
import { typeLabel } from './itemCells';
import { Alert, CopyButton, FileIcon } from './ui';

const Thumbnail: React.FC<{ node: NodeItem; onOpen: () => void }> = ({ node, onOpen }) => {
  const preview = useFilePreview(node);
  return (
    <button
      type="button"
      onClick={onOpen}
      title="Open preview"
      aria-label={`Open preview of ${node.name}`}
      className="relative block w-full h-[140px] rounded-md bg-canvas border border-line hover:border-line-strong overflow-hidden"
    >
      {preview.kind === 'image' ? (
        <img src={preview.url} alt="" className="w-full h-full object-contain" />
      ) : preview.kind === 'text' ? (
        <span className="absolute inset-0 p-3 block text-left font-mono text-[10px] leading-[15px] text-ink-sub whitespace-pre overflow-hidden">
          {preview.text.slice(0, 1200)}
        </span>
      ) : (
        <span className="h-full flex flex-col items-center justify-center gap-2">
          <FileIcon name={node.name} mime={node.mime_type} nodeType="file" className="w-9 h-9" />
          <span className="font-mono text-xs text-ink-mute">{fileExt(node.name) || 'file'}</span>
        </span>
      )}
    </button>
  );
};

const Property: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-start justify-between gap-4 py-1.5 text-xs">
    <dt className="text-ink-mute shrink-0">{label}</dt>
    <dd className="min-w-0 text-right text-ink break-words">{children}</dd>
  </div>
);

export const FileInspectorDrawer: React.FC<{
  nodeId: string;
  revision: number;
  onClose: () => void;
  actions: ItemActions;
}> = ({ nodeId, revision, onClose, actions }) => {
  const { details, error } = useNodeDetails(nodeId, revision);
  const { toast } = useFeedback();
  const [copying, setCopying] = useState(false);
  const node = details?.node;
  const canEdit = permissionRank(node?.effective_permission) >= 3;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role=dialog]')) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copyLink = async () => {
    if (!node) return;
    setCopying(true);
    try {
      const res = await apiFetch<{ links: ShareLinkEntry[] }>(`/api/v1/shares/nodes/${node.id}`);
      const link = (res.links || [])[0];
      if (link) {
        await copyToClipboard(`${window.location.origin}/s/${link.token}`);
        toast('Internal link copied');
      } else {
        actions.share(node, 'links');
      }
    } catch {
      actions.share(node, 'links');
    } finally {
      setCopying(false);
    }
  };

  return (
    <aside
      aria-label="Details"
      className="absolute inset-y-0 right-0 z-30 w-[320px] max-w-full xl:static bg-surface border-l border-line shadow-overlay xl:shadow-none flex flex-col shrink-0"
    >
      <div className="px-4 py-3 border-b border-line flex items-center gap-2">
        <h2 className="flex-1 min-w-0 text-base font-semibold text-ink break-words">
          {node?.name || 'Details'}
        </h2>
        <button type="button" onClick={onClose} className="icon-btn -mr-1.5" aria-label="Close details">
          <X className="w-4 h-4" />
        </button>
      </div>

      {error ? (
        <Alert className="m-4">{error}</Alert>
      ) : !details || !node ? (
        <div className="p-4 space-y-3" aria-busy="true" aria-label="Loading details">
          <div className="skeleton h-[140px]" />
          <div className="skeleton h-3 w-3/4" />
          <div className="skeleton h-3 w-1/2" />
          <div className="skeleton h-3 w-2/3" />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {node.node_type === 'file' && <Thumbnail node={node} onOpen={() => actions.preview(node.id)} />}

          <section>
            <h3 className="mb-1 text-sm font-semibold text-ink">Properties</h3>
            <dl>
              {node.node_type === 'file' && (
                <Property label="Size">
                  <span title={`${node.size_bytes.toLocaleString()} bytes`}>{formatBytes(node.size_bytes)}</span>
                </Property>
              )}
              <Property label="Type">{typeLabel(node)}</Property>
              <Property label="Owner">{node.team_drive_name || details.owner_name || '—'}</Property>
              <Property label="Your access">
                <span className="capitalize">{node.effective_permission}</span>
              </Property>
              {node.sha256_hex && (
                <Property label="SHA-256">
                  <CopyButton
                    text={node.sha256_hex}
                    title={`Copy full SHA-256: ${node.sha256_hex}`}
                    className="inline-flex items-center gap-1.5 font-mono hover:text-brand-hover rounded"
                  >
                    {node.sha256_hex.slice(0, 8)}…{node.sha256_hex.slice(-6)}
                  </CopyButton>
                </Property>
              )}
              <Property label="Created">{formatDateTime(node.created_at)}</Property>
              <Property label="Modified">{formatDateTime(node.updated_at)}</Property>
            </dl>
          </section>

          <section className="p-3 rounded-md bg-canvas border border-line flex items-start gap-2.5 text-xs text-ink-sub">
            <Lock className="w-4 h-4 text-ok shrink-0" />
            <span>
              <span className="block font-medium text-ink">Internal network access</span>
              Reachable only from the subnets your administrator allows.
            </span>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-ink">Quick Actions</h3>
            <a href={downloadUrl(node)} className="btn-primary w-full">
              <Download className="w-4 h-4" />
              {node.node_type === 'folder' ? 'Download as .zip' : 'Download'}
            </a>
            <button type="button" disabled={copying} onClick={copyLink} className="btn-secondary w-full">
              <Link2 className="w-4 h-4" />
              Copy Internal Link
            </button>
            <button type="button" onClick={() => actions.share(node)} className="btn-secondary w-full">
              <Users className="w-4 h-4" />
              Manage Access
            </button>
            {node.node_type === 'file' && (
              <button type="button" onClick={() => actions.versions(node.id)} className="btn-secondary w-full">
                <History className="w-4 h-4" />
                Version History (v{node.version_num})
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                onClick={() => actions.trash([node])}
                className="btn-secondary w-full hover:!text-danger hover:!border-danger/40"
              >
                <Trash2 className="w-4 h-4" />
                Delete
              </button>
            )}
            {node.effective_permission !== 'owner' && (
              <button type="button" onClick={() => actions.report(node)} className="btn-secondary w-full">
                <Flag className="w-4 h-4" />
                Report
              </button>
            )}
          </section>
        </div>
      )}
    </aside>
  );
};
