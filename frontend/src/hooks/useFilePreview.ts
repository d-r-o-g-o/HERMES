import { useEffect, useState } from 'react';
import { OWN_ACCESS, type FileSource } from '../actions';
import { apiFetch } from '../api/client';
import type { NodeItem } from '../types';
import { fileKind } from '../utils/fileKind';

export type FilePreview =
  | { kind: 'loading' }
  | { kind: 'image' | 'pdf' | 'audio' | 'video'; url: string }
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'none'; reason: string };

const INLINE_LIMIT = 50 * 1024 * 1024;
const TEXT_LIMIT = 10 * 1024 * 1024;
const SAFE_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Works out how a file can be shown without ever rendering untrusted HTML or SVG. */
export function useFilePreview(node: NodeItem | undefined, source: FileSource = OWN_ACCESS): FilePreview {
  const [preview, setPreview] = useState<FilePreview>({ kind: 'loading' });
  const id = node?.id;
  const version = node?.version_num;

  useEffect(() => {
    if (!node || node.node_type !== 'file') return;
    const url = `${source.preview(node.id)}?v=${node.version_num}`;
    const kind = fileKind(node.name, node.mime_type, 'file');

    if (node.is_trashed && !source.includesTrash) return setPreview({ kind: 'none', reason: 'Restore this file to preview it.' });
    if (SAFE_IMAGES.includes(node.mime_type) || node.mime_type === 'application/pdf') {
      if (node.size_bytes > INLINE_LIMIT) {
        return setPreview({ kind: 'none', reason: 'Too large to preview (over 50 MiB). Download it to view.' });
      }
      return setPreview({ kind: node.mime_type === 'application/pdf' ? 'pdf' : 'image', url });
    }
    if (kind === 'audio' || kind === 'video') {
      return setPreview({ kind, url: source.download(node.id) });
    }
    if (node.size_bytes > TEXT_LIMIT) {
      return setPreview({ kind: 'none', reason: 'No inline preview for this file. Download it to open it.' });
    }

    let live = true;
    setPreview({ kind: 'loading' });
    apiFetch<{ preview_kind: string; text?: string; truncated?: boolean }>(url)
      .then((res) => {
        if (!live) return;
        setPreview(
          res.preview_kind === 'text'
            ? { kind: 'text', text: res.text || '', truncated: Boolean(res.truncated) }
            : { kind: 'none', reason: 'Binary file, no inline preview. Download it to open it.' }
        );
      })
      .catch(() => live && setPreview({ kind: 'none', reason: 'The preview could not be loaded.' }));
    return () => {
      live = false;
    };
    // Re-run only when the file or its version changes, not on every details refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version, source]);

  return preview;
}
