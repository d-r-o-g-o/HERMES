import React, { useEffect, useState } from 'react';
import {
  X,
  Download,
  Copy,
  Check,
  Share2,
  RotateCcw,
  History,
  FileCode,
  Folder,
  Binary,
} from 'lucide-react';
import { apiFetch } from '../api/client';
import type { NodeDetailsResponse } from '../types';
import { copyToClipboard, formatBytes, formatDateTime, permissionRank } from '../utils/format';

interface InspectorDrawerProps {
  nodeId: string | null;
  onClose: () => void;
  onOpenShare: (nodeId: string, nodeName: string, nodeType: 'folder' | 'file') => void;
  onChanged: () => void;
}

export const InspectorDrawer: React.FC<InspectorDrawerProps> = ({
  nodeId,
  onClose,
  onOpenShare,
  onChanged,
}) => {
  const [details, setDetails] = useState<NodeDetailsResponse | null>(null);
  const [preview, setPreview] = useState<
    | { kind: 'loading' }
    | { kind: 'image'; url: string }
    | { kind: 'pdf'; url: string }
    | { kind: 'text'; text: string; truncated: boolean }
    | { kind: 'binary' }
    | null
  >(null);
  const [copiedSha, setCopiedSha] = useState(false);
  const [restoringVer, setRestoringVer] = useState<number | null>(null);

  const loadDetails = async (id: string) => {
    try {
      const res = await apiFetch<NodeDetailsResponse>(`/api/v1/vfs/nodes/${id}`);
      setDetails(res);

      if (res.node.node_type === 'file' && !res.node.is_trashed) {
        const mime = res.node.mime_type;
        if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime) && res.node.size_bytes <= 50 * 1024 * 1024) {
          setPreview({ kind: 'image', url: `/api/v1/files/${id}/preview?v=${res.node.version_num}` });
        } else if (mime === 'application/pdf' && res.node.size_bytes <= 50 * 1024 * 1024) {
          setPreview({ kind: 'pdf', url: `/api/v1/files/${id}/preview?v=${res.node.version_num}` });
        } else if (res.node.size_bytes <= 10 * 1024 * 1024) {
          setPreview({ kind: 'loading' });
          const pRes = await apiFetch<any>(`/api/v1/files/${id}/preview`);
          if (pRes.preview_kind === 'text') {
            setPreview({ kind: 'text', text: pRes.text, truncated: Boolean(pRes.truncated) });
          } else {
            setPreview({ kind: 'binary' });
          }
        } else {
          setPreview({ kind: 'binary' });
        }
      } else {
        setPreview(null);
      }
    } catch {
      setDetails(null);
    }
  };

  useEffect(() => {
    if (!nodeId) {
      setDetails(null);
      setPreview(null);
      return;
    }
    void loadDetails(nodeId);
  }, [nodeId]);

  if (!nodeId) return null;

  const node = details?.node;
  const canEdit = permissionRank(node?.effective_permission) >= 3;

  const handleRestoreVersion = async (ver: number) => {
    if (!node) return;
    setRestoringVer(ver);
    try {
      await apiFetch(`/api/v1/files/${node.id}/versions/${ver}/restore`, { method: 'POST' });
      await loadDetails(node.id);
      onChanged();
    } finally {
      setRestoringVer(null);
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-30 w-full max-w-md bg-slate-900 border-l border-slate-800 shadow-2xl flex flex-col">
      <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {node?.node_type === 'folder' ? (
            <Folder className="w-5 h-5 text-amber-400 shrink-0" />
          ) : (
            <FileCode className="w-5 h-5 text-indigo-400 shrink-0" />
          )}
          <h3 className="font-semibold text-white truncate">{node?.name || 'Loading...'}</h3>
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {!details || !node ? (
        <div className="p-8 text-center text-slate-400 text-sm">Loading inspector...</div>
      ) : (
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Quick Actions */}
          <div className="flex gap-2">
            {node.node_type === 'file' ? (
              <a
                href={`/api/v1/files/${node.id}/download`}
                className="flex-1 py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download File</span>
              </a>
            ) : (
              <a
                href={`/api/v1/vfs/folders/${node.id}/archive.zip`}
                className="flex-1 py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Folder (.zip)</span>
              </a>
            )}
            <button
              onClick={() => onOpenShare(node.id, node.name, node.node_type)}
              className="py-2 px-3.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share</span>
            </button>
          </div>

          {/* Safe Sandboxed Preview */}
          {node.node_type === 'file' && preview && (
            <div className="rounded-xl border border-slate-800 bg-slate-950 overflow-hidden">
              {preview.kind === 'loading' && (
                <div className="p-8 text-center text-xs text-slate-500">Loading safe preview...</div>
              )}
              {preview.kind === 'image' && (
                <div className="p-3 flex items-center justify-center bg-slate-950 max-h-64">
                  <img
                    src={preview.url}
                    alt={node.name}
                    className="max-h-56 object-contain rounded"
                  />
                </div>
              )}
              {preview.kind === 'pdf' && (
                <iframe
                  src={preview.url}
                  title={node.name}
                  className="w-full h-64 border-0"
                  sandbox=""
                />
              )}
              {preview.kind === 'text' && (
                <div>
                  <div className="px-3 py-1.5 bg-slate-900 border-b border-slate-800 text-[12px] text-slate-400 flex justify-between">
                    <span>Read-Only Text Preview (Sandboxed)</span>
                    {preview.truncated && <span className="text-amber-400">First 256 KiB shown</span>}
                  </div>
                  <pre className="p-3 text-xs font-mono text-slate-200 max-h-64 overflow-auto whitespace-pre-wrap break-words">
                    {preview.text}
                  </pre>
                </div>
              )}
              {preview.kind === 'binary' && (
                <div className="p-6 text-center space-y-1.5">
                  <Binary className="w-7 h-7 text-slate-500 mx-auto" />
                  <p className="text-xs text-slate-300 font-medium">Binary / Raw Artifact</p>
                  <p className="text-[12px] text-slate-500">
                    Sandboxed against inline browser execution ({node.mime_type})
                  </p>
                </div>
              )}
            </div>
          )}

          {/* SHA-256 Checksum Box */}
          {node.node_type === 'file' && node.sha256_hex && (
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium uppercase tracking-wider text-slate-400">
                  SHA-256 Integrity Hash
                </span>
                <button
                  onClick={async () => {
                    await copyToClipboard(node.sha256_hex || '');
                    setCopiedSha(true);
                    setTimeout(() => setCopiedSha(false), 1800);
                  }}
                  className="text-xs text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1"
                >
                  {copiedSha ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedSha ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <code className="block text-xs font-mono text-emerald-300/90 break-all">
                {node.sha256_hex}
              </code>
            </div>
          )}

          {/* Metadata Table */}
          <div className="space-y-2.5 text-xs">
            <h4 className="text-[12px] font-semibold uppercase tracking-wider text-slate-400">
              Properties
            </h4>
            <div className="grid grid-cols-3 gap-y-2 text-slate-300">
              <span className="text-slate-500">Type</span>
              <span className="col-span-2 font-mono text-[12px]">{node.mime_type}</span>

              {node.node_type === 'file' && (
                <>
                  <span className="text-slate-500">Size</span>
                  <span className="col-span-2">
                    {formatBytes(node.size_bytes)} ({node.size_bytes.toLocaleString()} bytes)
                  </span>

                  <span className="text-slate-500">Active Version</span>
                  <span className="col-span-2">v{node.version_num}</span>
                </>
              )}

              <span className="text-slate-500">Your Access</span>
              <span className="col-span-2 capitalize text-indigo-300 font-medium">
                {node.effective_permission}
              </span>

              {details.owner_name && (
                <>
                  <span className="text-slate-500">Owner</span>
                  <span className="col-span-2">{details.owner_name}</span>
                </>
              )}

              <span className="text-slate-500">Modified</span>
              <span className="col-span-2">{formatDateTime(node.updated_at)}</span>

              <span className="text-slate-500">Created</span>
              <span className="col-span-2">{formatDateTime(node.created_at)}</span>
            </div>
          </div>

          {/* Version History */}
          {node.node_type === 'file' && details.versions.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wider text-slate-400">
                <History className="w-3.5 h-3.5" />
                <span>Previous Versions ({details.versions.length})</span>
              </div>
              <div className="space-y-2">
                {details.versions.map((ver) => (
                  <div
                    key={ver.id}
                    className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-200">
                        v{ver.version_num} • {formatBytes(ver.size_bytes)}
                      </div>
                      <div className="text-[12px] text-slate-500 truncate">
                        {formatDateTime(ver.created_at)}
                        {ver.created_by_name ? ` by ${ver.created_by_name}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <a
                        href={`/api/v1/files/${node.id}/download?version=${ver.version_num}`}
                        title="Download this historical version"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </a>
                      {canEdit && (
                        <button
                          onClick={() => handleRestoreVersion(ver.version_num)}
                          disabled={restoringVer === ver.version_num}
                          title="Restore as latest version"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-indigo-600 text-slate-200"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
