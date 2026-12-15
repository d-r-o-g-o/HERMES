import React, { useState } from 'react';
import { Download, RotateCcw, Trash2, X } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import { useNodeDetails } from '../hooks/useNodeDetails';
import { formatBytes, formatDateTime, permissionRank } from '../utils/format';
import { useFeedback } from './Feedback';
import { Alert, CopyButton, Pill, Spinner, useOverlay } from './ui';

export const VersionHistoryDrawer: React.FC<{
  nodeId: string;
  revision: number;
  keepVersions: number;
  onClose: () => void;
  onChanged: () => void;
}> = ({ nodeId, revision, keepVersions, onClose, onChanged }) => {
  const ref = useOverlay(onClose);
  const { details, error } = useNodeDetails(nodeId, revision);
  const { confirm, toast } = useFeedback();
  const [busyVersion, setBusyVersion] = useState(0);
  const node = details?.node;
  const canEdit = permissionRank(node?.effective_permission) >= 3;

  const entries = node
    ? [
        {
          version: node.version_num,
          size: node.size_bytes,
          sha: node.sha256_hex || '',
          at: node.updated_at,
          by: '',
          current: true,
        },
        ...details!.versions.map((v) => ({
          version: v.version_num,
          size: v.size_bytes,
          sha: v.sha256_hex,
          at: v.created_at,
          by: v.created_by_name,
          current: false,
        })),
      ]
    : [];

  const restore = async (version: number) => {
    if (
      !(await confirm({
        title: `Restore v${version} as latest?`,
        body: (
          <>
            <strong className="text-ink">{node!.name}</strong> will use the contents of v{version}. The current version
            stays in the history.
          </>
        ),
        confirmLabel: 'Restore as Latest',
      }))
    )
      return;
    setBusyVersion(version);
    try {
      await apiFetch(`/api/v1/files/${nodeId}/versions/${version}/restore`, { method: 'POST' });
      toast(`Restored v${version}`);
      onChanged();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to restore version');
    } finally {
      setBusyVersion(0);
    }
  };

  const remove = async (version: number, size: number) => {
    const ok = await confirm({
      title: `Delete v${version}?`,
      body: `This old version is permanently deleted and ${formatBytes(size)} of storage quota is freed. The current version is not affected.`,
      confirmLabel: 'Delete Version',
      danger: true,
    });
    if (!ok) return;
    setBusyVersion(version);
    try {
      await apiFetch(`/api/v1/files/${nodeId}/versions/${version}`, { method: 'DELETE' });
      toast(`Deleted v${version}`);
      onChanged();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to delete version');
    } finally {
      setBusyVersion(0);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Version history"
        tabIndex={-1}
        className="absolute inset-y-0 right-0 w-[380px] max-w-full flex flex-col bg-surface border-l border-line shadow-overlay outline-none"
      >
        <div className="px-4 py-3 border-b border-line flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-ink">Version History</h2>
            <p className="text-xs text-ink-sub break-words">{node?.name}</p>
          </div>
          <button type="button" onClick={onClose} className="icon-btn -mr-1.5" aria-label="Close version history">
            <X className="w-4 h-4" />
          </button>
        </div>
        {error ? (
          <Alert className="m-4">{error}</Alert>
        ) : !node ? (
          <div className="p-10 flex justify-center text-ink-mute">
            <Spinner className="w-5 h-5" />
          </div>
        ) : (
          <ol className="flex-1 overflow-y-auto divide-y divide-line">
            {entries.map((v) => (
              <li key={v.version} className="p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">v{v.version}</span>
                  {v.current ? <Pill tone="ok">Current</Pill> : <span className="text-xs text-ink-sub">{formatBytes(v.size)}</span>}
                </div>
                <p className="mt-0.5 text-xs text-ink-sub">
                  {formatDateTime(v.at)}
                  {v.by && ` · ${v.by}`}
                  {v.current && ` · ${formatBytes(v.size)}`}
                </p>
                <CopyButton
                  text={v.sha}
                  title="Copy SHA-256"
                  className="mt-2 flex items-start gap-2 text-left font-mono text-2xs text-ink-mute hover:text-ink-sub rounded"
                >
                  <span className="break-all">{v.sha}</span>
                </CopyButton>
                <div className="mt-3 flex gap-2">
                  <a href={`/api/v1/files/${nodeId}/download?version=${v.version}`} className="btn-secondary btn-sm">
                    <Download className="w-3.5 h-3.5" />
                    Download Version
                  </a>
                  {!v.current && canEdit && (
                    <>
                      <button type="button" disabled={busyVersion > 0} onClick={() => restore(v.version)} className="btn-secondary btn-sm">
                        {busyVersion === v.version ? <Spinner className="w-3.5 h-3.5" /> : <RotateCcw className="w-3.5 h-3.5" />}
                        Restore as Latest
                      </button>
                      <button
                        type="button"
                        disabled={busyVersion > 0}
                        onClick={() => remove(v.version, v.size)}
                        className="icon-btn-danger ml-auto"
                        title={`Delete v${v.version}`}
                        aria-label={`Delete v${v.version}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
            {entries.length === 1 && (
              <li className="p-4 text-xs text-ink-mute">
                No earlier versions. Upload the same filename with “Duplicates: New Version” to create one.
              </li>
            )}
            <li className="p-4 text-xs text-ink-mute">
              HERMES keeps the latest {keepVersions === 1 ? 'old version' : `${keepVersions} old versions`} of each file. They
              count towards storage quota.
            </li>
          </ol>
        )}
      </div>
    </div>
  );
};
