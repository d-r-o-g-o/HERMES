import React, { useEffect, useState } from 'react';
import { ArrowLeft, Download, Lock, ShieldAlert, UploadCloud } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { NodeItem } from '../types';
import { formatBytes, formatDateTime } from '../utils/format';
import { DataTable } from './DataTable';
import { PasswordInput } from './PasswordInput';
import { Alert, BrandMark, CopyButton, FileTile, Spinner, Wordmark } from './ui';

interface PublicLinkPageProps {
  token: string;
  onSignIn: () => void;
}

export const PublicLinkPage: React.FC<PublicLinkPageProps> = ({ token, onSignIn }) => {
  const [password, setPassword] = useState('');
  const [submittedPassword, setSubmittedPassword] = useState('');
  const [needPassword, setNeedPassword] = useState(false);
  const [needAuth, setNeedAuth] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<any>(null);
  const [folderStack, setFolderStack] = useState<Array<{ id: string; name: string }>>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState('');

  const currentFolderId = folderStack.length > 0 ? folderStack[folderStack.length - 1].id : '';

  const loadLink = async (pw: string, folderId: string) => {
    setLoading(true);
    setError('');
    setNeedPassword(false);
    setNeedAuth(false);
    try {
      const qs = folderId ? `?folder_id=${encodeURIComponent(folderId)}` : '';
      const headers: Record<string, string> = {};
      if (pw) headers['X-Link-Password'] = pw;
      const res = await apiFetch<any>(`/api/v1/public/links/${encodeURIComponent(token)}${qs}`, {
        headers,
      });
      setData(res);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'LINK_PASSWORD_REQUIRED' || err.code === 'LINK_PASSWORD_INVALID' || err.code === 'LINK_RATE_LIMITED') {
          setNeedPassword(true);
          if (err.code !== 'LINK_PASSWORD_REQUIRED') setError(err.message);
        } else if (err.code === 'LINK_AUTH_REQUIRED') {
          setNeedAuth(true);
        } else {
          setError(err.message);
        }
      } else {
        setError('Unable to load internal share link');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadLink(submittedPassword, currentFolderId);
  }, [token, submittedPassword, currentFolderId]);

  const buildDownloadUrl = (fileId?: string) => {
    const params = new URLSearchParams();
    if (fileId) params.set('file_id', fileId);
    const q = params.toString();
    return `/api/v1/public/links/${encodeURIComponent(token)}/download${q ? `?${q}` : ''}`;
  };

  const handleDropUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setUploading(true);
    setUploadMsg('');
    setError('');
    try {
      for (const f of files) {
        const params = new URLSearchParams({ filename: f.name });
        if (currentFolderId) params.set('folder_id', currentFolderId);
        const headers: Record<string, string> = {
          'Content-Type': 'application/octet-stream',
        };
        if (submittedPassword) headers['X-Link-Password'] = submittedPassword;
        const res = await fetch(
          `/api/v1/public/links/${encodeURIComponent(token)}/upload?${params.toString()}`,
          {
            method: 'PUT',
            headers,
            body: f,
            credentials: 'same-origin',
          }
        );
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body?.error || `Upload failed (${res.status})`);
        }
      }
      setUploadMsg(`Uploaded ${files.length} file(s) to shared folder.`);
      await loadLink(submittedPassword, currentFolderId);
    } catch (err: any) {
      setError(err?.message || 'Upload failed');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <header className="h-16 shrink-0 px-4 md:px-6 bg-surface border-b border-line flex items-center gap-3">
        <BrandMark size={28} />
        <Wordmark />
        <a href="/" className="btn-secondary btn-sm ml-auto">
          Open My Drive
        </a>
      </header>

      <main className="flex-1 flex items-start justify-center px-4 py-10 md:py-16">
        <div className="card w-full max-w-[760px] p-5 md:p-6">
          {loading && !data ? (
            <div className="py-14 flex justify-center text-ink-mute">
              <Spinner className="w-6 h-6" />
            </div>
          ) : needAuth ? (
            <div className="py-8 text-center">
              <ShieldAlert className="w-9 h-9 mx-auto text-warn" />
              <h1 className="mt-4 text-lg font-semibold text-ink">Sign in to open this link</h1>
              <p className="mt-1.5 mb-5 text-sm text-ink-sub">The sender limited it to people with a HERMES account.</p>
              <button type="button" onClick={onSignIn} className="btn-primary">
                Sign In
              </button>
            </div>
          ) : needPassword ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                // Re-submitting the same value would not re-run the effect, so load directly.
                if (password === submittedPassword) void loadLink(password, currentFolderId);
                else setSubmittedPassword(password);
              }}
              className="max-w-sm mx-auto py-6 space-y-4"
            >
              <div className="text-center">
                <Lock className="w-8 h-8 mx-auto text-brand" />
                <h1 className="mt-4 text-lg font-semibold text-ink">This link needs a password</h1>
                <p className="mt-1.5 text-sm text-ink-sub">Ask the person who sent it to you.</p>
              </div>
              {error && <Alert>{error}</Alert>}
              <PasswordInput
                required
                autoFocus
                aria-label="Link password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button type="submit" disabled={loading} className="btn-primary w-full">
                {loading && <Spinner />}
                Unlock
              </button>
            </form>
          ) : error && !data ? (
            <div className="py-10 text-center">
              <h1 className="text-lg font-semibold text-ink">{error}</h1>
              <p className="mt-1.5 text-sm text-ink-sub">Ask the sender for a new internal link.</p>
            </div>
          ) : data?.item?.node_type === 'file' ? (
            <>
              <div className="flex flex-wrap items-center gap-4">
                <FileTile name={data.item.name} mime={data.item.mime_type} nodeType="file" />
                <div className="min-w-0 flex-1">
                  <h1 className="text-lg font-semibold text-ink break-words">{data.item.name}</h1>
                  <p className="text-xs text-ink-sub">{formatBytes(data.item.size_bytes)}</p>
                </div>
                <a href={buildDownloadUrl()} className="btn-primary">
                  <Download className="w-4 h-4" />
                  Download
                </a>
              </div>
              {data.item.sha256_hex && (
                <div className="mt-5 p-3 rounded-md bg-canvas border border-line flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-ink-sub">SHA-256 checksum</div>
                    <code className="text-xs text-ink break-all">{data.item.sha256_hex}</code>
                  </div>
                  <CopyButton text={data.item.sha256_hex} title="Copy SHA-256" />
                </div>
              )}
            </>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-3">
                {folderStack.length > 0 && (
                  <button type="button" onClick={() => setFolderStack((s) => s.slice(0, -1))} className="icon-btn" aria-label="Back to parent folder">
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}
                <h1 className="min-w-0 flex-1 text-lg font-semibold text-ink break-words">{data?.item?.browse_name}</h1>
                {data?.link?.permission === 'uploader' && (
                  <label className={`btn-primary cursor-pointer focus-within:ring-2 focus-within:ring-brand-hover ${uploading ? 'opacity-50' : ''}`}>
                    {uploading ? <Spinner /> : <UploadCloud className="w-4 h-4" />}
                    {uploading ? 'Uploading…' : 'Upload Files Here'}
                    <input type="file" multiple className="sr-only" onChange={handleDropUpload} disabled={uploading} />
                  </label>
                )}
              </div>
              {error && <Alert className="mb-4">{error}</Alert>}
              {uploadMsg && (
                <Alert tone="ok" className="mb-4">
                  {uploadMsg}
                </Alert>
              )}
              <DataTable<NodeItem>
                bare
                label="Shared folder contents"
                loading={loading}
                rows={data?.children || []}
                rowKey={(ch) => ch.id}
                empty="This shared folder is empty."
                columns={[
                  {
                    key: 'name',
                    header: 'Name',
                    minWidth: 200,
                    cell: (ch) => {
                      const body = (
                        <>
                          <FileTile name={ch.name} mime={ch.mime_type} nodeType={ch.node_type} />
                          <span className="name-cap font-medium text-ink" title={ch.name}>
                            {ch.name}
                          </span>
                        </>
                      );
                      return ch.node_type === 'folder' ? (
                        <button type="button" className="name-block" onClick={() => setFolderStack((s) => [...s, { id: ch.id, name: ch.name }])}>
                          {body}
                        </button>
                      ) : (
                        <span className="name-block">{body}</span>
                      );
                    },
                  },
                  { key: 'size', header: 'Size', width: 110, drop: 2, cell: (ch) => (ch.node_type === 'file' ? formatBytes(ch.size_bytes) : '—') },
                  { key: 'modified', header: 'Last Modified', width: 190, drop: 1, cell: (ch) => <span className="whitespace-nowrap">{formatDateTime(ch.updated_at)}</span> },
                  {
                    key: 'action',
                    header: 'Action',
                    width: 130,
                    cell: (ch) =>
                      ch.node_type === 'file' ? (
                        <a href={buildDownloadUrl(ch.id)} className="btn-secondary btn-sm">
                          <Download className="w-3.5 h-3.5" />
                          Download
                        </a>
                      ) : (
                        '—'
                      ),
                  },
                ]}
              />
            </>
          )}
          <p className="mt-6 pt-4 border-t border-line text-xs text-ink-mute">
            Internal network link. It opens only from subnets your administrator allows.
          </p>
        </div>
      </main>
    </div>
  );
};
