import React, { useEffect, useState } from 'react';
import {
  HardDrive,
  Download,
  Folder,
  FileText,
  Lock,
  Copy,
  Check,
  UploadCloud,
  ArrowLeft,
  ShieldAlert,
} from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import { copyToClipboard, formatBytes, formatDateTime } from '../utils/format';
import { PasswordInput } from './PasswordInput';

interface PublicLinkPageProps {
  token: string;
}

export const PublicLinkPage: React.FC<PublicLinkPageProps> = ({ token }) => {
  const [password, setPassword] = useState('');
  const [submittedPassword, setSubmittedPassword] = useState('');
  const [needPassword, setNeedPassword] = useState(false);
  const [needAuth, setNeedAuth] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<any>(null);
  const [folderStack, setFolderStack] = useState<Array<{ id: string; name: string }>>([]);
  const [copiedSha, setCopiedSha] = useState(false);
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
        if (err.code === 'LINK_PASSWORD_REQUIRED' || err.code === 'LINK_PASSWORD_INVALID') {
          setNeedPassword(true);
          if (err.code === 'LINK_PASSWORD_INVALID') setError('Incorrect link password');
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
    if (submittedPassword) params.set('pw', submittedPassword);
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
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-6 md:p-8">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-wide text-white">HERMES Share</h1>
              <p className="text-xs text-slate-400">Internal Network Link • Restricted Subnet Access</p>
            </div>
          </div>
          <a
            href="/"
            className="text-xs px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
          >
            Open My Drive
          </a>
        </div>

        {loading ? (
          <div className="py-12 text-center text-slate-400 text-sm">Loading shared item...</div>
        ) : needAuth ? (
          <div className="py-8 text-center space-y-4">
            <ShieldAlert className="w-10 h-10 text-amber-400 mx-auto" />
            <p className="text-sm text-slate-300">
              This internal link requires you to be signed in to a HERMES account.
            </p>
            <a
              href="/"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium"
            >
              Sign In First
            </a>
          </div>
        ) : needPassword ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSubmittedPassword(password);
            }}
            className="max-w-sm mx-auto py-4 space-y-4"
          >
            <div className="text-center space-y-1">
              <Lock className="w-8 h-8 text-indigo-400 mx-auto mb-2" />
              <h2 className="text-base font-medium text-white">Password Protected Link</h2>
              <p className="text-xs text-slate-400">Enter the passcode provided by your teammate.</p>
            </div>
            {error && (
              <div className="p-2.5 rounded-lg bg-rose-950/60 border border-rose-800 text-rose-200 text-xs text-center">
                {error}
              </div>
            )}
            <PasswordInput
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter link password"
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm focus:outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium"
            >
              Unlock Shared Item
            </button>
          </form>
        ) : error ? (
          <div className="py-8 text-center space-y-2">
            <p className="text-rose-400 font-medium">{error}</p>
            <p className="text-xs text-slate-500">Ask the sender for an active internal link.</p>
          </div>
        ) : data?.item?.node_type === 'file' ? (
          <div className="space-y-5">
            <div className="p-5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <FileText className="w-9 h-9 text-indigo-400 shrink-0" />
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-white truncate">{data.item.name}</h2>
                  <p className="text-xs text-slate-400">
                    {formatBytes(data.item.size_bytes)} • {data.item.mime_type}
                  </p>
                </div>
              </div>
              <a
                href={buildDownloadUrl()}
                className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium inline-flex items-center gap-2 shrink-0"
              >
                <Download className="w-4 h-4" />
                <span>Download</span>
              </a>
            </div>

            {data.item.sha256_hex && (
              <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800/80">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[12px] uppercase tracking-wider text-slate-500 font-medium">
                    SHA-256 Checksum
                  </span>
                  <button
                    onClick={async () => {
                      await copyToClipboard(data.item.sha256_hex);
                      setCopiedSha(true);
                      setTimeout(() => setCopiedSha(false), 1800);
                    }}
                    className="text-xs text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1"
                  >
                    {copiedSha ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedSha ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <code className="text-xs font-mono text-slate-300 break-all">{data.item.sha256_hex}</code>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {folderStack.length > 0 && (
                  <button
                    onClick={() => setFolderStack((s) => s.slice(0, -1))}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}
                <Folder className="w-5 h-5 text-amber-400" />
                <h2 className="text-base font-semibold text-white">{data?.item?.browse_name}</h2>
              </div>

              {data?.link?.permission === 'uploader' && (
                <label className="cursor-pointer px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-2">
                  <UploadCloud className="w-4 h-4" />
                  <span>{uploading ? 'Uploading...' : 'Drop / Upload Files Here'}</span>
                  <input type="file" multiple className="hidden" onChange={handleDropUpload} disabled={uploading} />
                </label>
              )}
            </div>

            {uploadMsg && (
              <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-200 text-xs">
                {uploadMsg}
              </div>
            )}

            <div className="border border-slate-800 rounded-xl divide-y divide-slate-800/80 bg-slate-950 max-h-96 overflow-y-auto">
              {(data?.children || []).length === 0 ? (
                <div className="py-10 text-center text-slate-500 text-sm">This shared folder is empty.</div>
              ) : (
                data.children.map((ch: any) => (
                  <div
                    key={ch.id}
                    className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-900/70"
                  >
                    {ch.node_type === 'folder' ? (
                      <button
                        onClick={() => setFolderStack((s) => [...s, { id: ch.id, name: ch.name }])}
                        className="flex items-center gap-3 text-left min-w-0 flex-1"
                      >
                        <Folder className="w-4 h-4 text-amber-400 shrink-0" />
                        <span className="text-sm text-slate-100 font-medium truncate">{ch.name}</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <FileText className="w-4 h-4 text-indigo-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm text-slate-200 truncate">{ch.name}</div>
                          <div className="text-[12px] text-slate-500">
                            {formatBytes(ch.size_bytes)} • {formatDateTime(ch.updated_at)}
                          </div>
                        </div>
                      </div>
                    )}

                    {ch.node_type === 'file' && (
                      <a
                        href={buildDownloadUrl(ch.id)}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs inline-flex items-center gap-1.5"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </a>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
