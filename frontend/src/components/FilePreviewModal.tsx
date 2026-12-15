import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, Flag, Share2, X, XCircle, ZoomIn, ZoomOut } from 'lucide-react';
import { OWN_ACCESS, type FileSource, type ItemActions } from '../actions';
import { useFilePreview } from '../hooks/useFilePreview';
import { useNodeDetails } from '../hooks/useNodeDetails';
import type { NodeItem } from '../types';
import { fileKind } from '../utils/fileKind';
import { formatBytes } from '../utils/format';
import { highlight } from '../utils/highlight';
import { Alert, CopyButton, FileIcon, Spinner, useOverlay } from './ui';

const ImageView: React.FC<{ url: string; name: string }> = ({ url, name }) => {
  const [zoom, setZoom] = useState(1);
  return (
    <div className="relative h-full">
      <div className="h-full overflow-auto flex">
        <img
          src={url}
          alt={name}
          style={zoom === 1 ? undefined : { width: `${zoom * 100}%`, maxWidth: 'none' }}
          className={`m-auto ${zoom === 1 ? 'max-w-full max-h-full' : ''}`}
        />
      </div>
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 p-1 rounded-lg bg-elevated border border-line flex items-center">
        <button type="button" className="icon-btn" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom((z) => z / 1.5)}>
          <ZoomOut className="w-4 h-4" />
        </button>
        <button type="button" className="px-2 text-xs text-ink-sub hover:text-ink" onClick={() => setZoom(1)}>
          {zoom === 1 ? 'Fit' : `${Math.round(zoom * 100)}%`}
        </button>
        <button type="button" className="icon-btn" aria-label="Zoom in" disabled={zoom >= 5} onClick={() => setZoom((z) => z * 1.5)}>
          <ZoomIn className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

const PreviewBody: React.FC<{ node: NodeItem; source: FileSource }> = ({ node, source }) => {
  const preview = useFilePreview(node, source);
  const isCode = fileKind(node.name, node.mime_type, 'file') === 'code';
  const text = preview.kind === 'text' ? preview.text : '';
  const rendered = useMemo(() => (isCode ? highlight(text) : text), [isCode, text]);
  const [mediaFailed, setMediaFailed] = useState(false);

  const fallback = (reason: string) => (
    <div className="h-full flex flex-col items-center justify-center gap-4 text-center p-6">
      <FileIcon name={node.name} mime={node.mime_type} nodeType="file" className="w-12 h-12" />
      <p className="text-sm text-ink-sub max-w-sm">{reason}</p>
      <a href={source.download(node.id)} className="btn-primary">
        <Download className="w-4 h-4" />
        Download
      </a>
    </div>
  );

  switch (preview.kind) {
    case 'loading':
      return (
        <div className="h-full flex items-center justify-center text-ink-mute">
          <Spinner className="w-6 h-6" />
        </div>
      );
    case 'image':
      return <ImageView url={preview.url} name={node.name} />;
    case 'pdf':
      return <iframe src={preview.url} title={node.name} className="w-full h-full border-0" />;
    case 'audio':
    case 'video': {
      if (mediaFailed) return fallback('This browser cannot play the file. Download it to open it.');
      const props = { src: preview.url, controls: true, preload: 'metadata', onError: () => setMediaFailed(true) };
      return (
        <div className="h-full p-6 flex flex-col items-center justify-center gap-6">
          {preview.kind === 'video' ? (
            <video {...props} className="max-w-full max-h-full" />
          ) : (
            <>
              <FileIcon name={node.name} mime={node.mime_type} nodeType="file" className="w-14 h-14" />
              <audio {...props} className="w-full max-w-lg" />
            </>
          )}
        </div>
      );
    }
    case 'text':
      return (
        <div className="h-full flex flex-col">
          {preview.truncated && (
            <p className="px-5 py-2 border-b border-line text-xs text-warn">Only the first 256 KiB is shown.</p>
          )}
          <pre tabIndex={0} className="flex-1 overflow-auto p-5 font-mono text-xs leading-5 text-ink whitespace-pre-wrap break-words">
            {rendered}
          </pre>
        </div>
      );
    case 'none':
      return fallback(preview.reason);
  }
};

const ChecksumVerifier: React.FC<{ sha: string }> = ({ sha }) => {
  const [expected, setExpected] = useState('');
  const value = expected.trim().toLowerCase().replace(/^sha256:\s*/, '');
  const match = value === sha.toLowerCase();
  return (
    <div className="px-4 py-2.5 border-t border-line bg-surface flex flex-wrap items-center gap-x-3 gap-y-2">
      <label className="flex-1 min-w-[240px] flex items-center gap-3">
        <span className="text-xs text-ink-sub whitespace-nowrap">Verify checksum</span>
        <input
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
          placeholder="Paste an expected SHA-256 to compare"
          spellCheck={false}
          className="input !h-8 font-mono !text-xs"
        />
      </label>
      <span role="status" className="text-xs">
        {value &&
          (match ? (
            <span className="inline-flex items-center gap-1.5 text-ok">
              <CheckCircle2 className="w-4 h-4" /> Matches the stored file
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-danger">
              <XCircle className="w-4 h-4" /> {value.length === 64 ? 'Does not match' : 'Not a full SHA-256 value'}
            </span>
          ))}
      </span>
    </div>
  );
};

export const FilePreviewModal: React.FC<{
  nodeId: string;
  onClose: () => void;
  /** Left out when an administrator reviews someone's file: nothing to share or report there. */
  actions?: Pick<ItemActions, 'share' | 'report'>;
  source?: FileSource;
}> = ({ nodeId, onClose, actions, source = OWN_ACCESS }) => {
  const ref = useOverlay(onClose);
  const { details, error } = useNodeDetails(nodeId, 0, source);
  const node = details?.node;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={node ? `Preview of ${node.name}` : 'Preview'}
        tabIndex={-1}
        className="w-full md:w-[88vw] max-w-[1120px] h-[84vh] flex flex-col bg-canvas border border-line rounded-xl shadow-overlay outline-none overflow-hidden"
      >
        <div className="h-14 shrink-0 px-4 bg-surface border-b border-line flex items-center gap-3">
          <h2 className="min-w-0 text-base font-semibold text-ink truncate" title={node?.name}>{node?.name || 'Preview'}</h2>
          {node && <span className="hidden sm:block text-xs text-ink-mute whitespace-nowrap">{formatBytes(node.size_bytes)}</span>}
          <div className="ml-auto flex items-center gap-2 shrink-0">
            {node?.sha256_hex && (
              <CopyButton
                text={node.sha256_hex}
                title={`Copy SHA-256: ${node.sha256_hex}`}
                className="hidden md:inline-flex pill border-ok/40 bg-ok/[0.12] text-ok font-mono"
              >
                SHA-256 {node.sha256_hex.slice(0, 8)}…
              </CopyButton>
            )}
            {node && (
              <>
                <a href={source.download(node.id)} className="btn-secondary btn-sm">
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Download</span>
                </a>
                {actions && (
                  <button type="button" onClick={() => actions.share(node)} className="btn-secondary btn-sm">
                    <Share2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Share</span>
                  </button>
                )}
                {actions && node.effective_permission !== 'owner' && (
                  <button
                    type="button"
                    onClick={() => actions.report(node)}
                    title="Report to administrators"
                    className="btn-secondary btn-sm"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Report</span>
                  </button>
                )}
              </>
            )}
            <button type="button" onClick={onClose} className="icon-btn" title="Close (Esc)" aria-label="Close preview">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 min-h-0">
          {error ? (
            <Alert className="m-5">{error}</Alert>
          ) : node ? (
            <PreviewBody node={node} source={source} />
          ) : (
            <div className="h-full flex items-center justify-center text-ink-mute">
              <Spinner className="w-6 h-6" />
            </div>
          )}
        </div>
        {node?.sha256_hex && <ChecksumVerifier sha={node.sha256_hex} />}
      </div>
    </div>
  );
};
