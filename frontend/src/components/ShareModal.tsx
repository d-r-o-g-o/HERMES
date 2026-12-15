import React, { useEffect, useState } from 'react';
import {
  X,
  Users,
  Link2,
  Copy,
  Check,
  Trash2,
  Plus,
  Shield,
  UserPlus,
} from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { ShareEntry, ShareLinkEntry } from '../types';
import { copyToClipboard, formatDateTime } from '../utils/format';
import { PasswordInput } from './PasswordInput';
import { CustomSelect, type SelectOption } from './CustomSelect';

interface ShareModalProps {
  target: { id: string; name: string; nodeType: 'folder' | 'file' } | null;
  onClose: () => void;
  onUpdated: () => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({ target, onClose, onUpdated }) => {
  const [tab, setTab] = useState<'people' | 'links'>('people');
  const [canManage, setCanManage] = useState(false);
  const [shares, setShares] = useState<ShareEntry[]>([]);
  const [links, setLinks] = useState<ShareLinkEntry[]>([]);
  const [dirUsers, setDirUsers] = useState<Array<{ id: string; username: string; display_name: string }>>([]);
  const [dirGroups, setDirGroups] = useState<Array<{ id: string; name: string; member_count: number }>>([]);

  // Add ACL form
  const [targetChoice, setTargetChoice] = useState('');
  const [permission, setPermission] = useState<'viewer' | 'uploader' | 'editor' | 'manager'>('viewer');

  // Create Link form
  const [linkLabel, setLinkLabel] = useState('');
  const [linkPerm, setLinkPerm] = useState<'viewer' | 'uploader'>('viewer');
  const [requireAuth, setRequireAuth] = useState(false);
  const [linkPassword, setLinkPassword] = useState('');
  const [maxDownloads, setMaxDownloads] = useState('');
  const [expiresHours, setExpiresHours] = useState('');
  const [copiedToken, setCopiedToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadAll = async (nodeId: string) => {
    setError('');
    try {
      const [shareRes, dirRes] = await Promise.all([
        apiFetch<{ can_manage: boolean; shares: ShareEntry[]; links: ShareLinkEntry[] }>(
          `/api/v1/shares/nodes/${nodeId}`
        ),
        apiFetch<{ users: any[]; groups: any[] }>('/api/v1/directory/targets'),
      ]);
      setCanManage(shareRes.can_manage);
      setShares(shareRes.shares || []);
      setLinks(shareRes.links || []);
      setDirUsers(dirRes.users || []);
      setDirGroups(dirRes.groups || []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load sharing settings');
    }
  };

  useEffect(() => {
    if (target) {
      void loadAll(target.id);
    }
  }, [target]);

  if (!target) return null;

  const handleGrantShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetChoice) {
      setError('Please select a colleague or group to share with');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const [kind, id] = targetChoice.split(':');
      await apiFetch(`/api/v1/shares/nodes/${target.id}`, {
        method: 'POST',
        body: JSON.stringify({
          target_type: kind,
          target_user_id: kind === 'user' ? id : undefined,
          target_group_id: kind === 'group' ? id : undefined,
          permission,
        }),
      });
      setTargetChoice('');
      await loadAll(target.id);
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to share item');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeShare = async (shareId: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/v1/shares/${shareId}`, { method: 'DELETE' });
      await loadAll(target.id);
      onUpdated();
    } finally {
      setBusy(false);
    }
  };

  const handleCreateLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const created = await apiFetch<ShareLinkEntry>('/api/v1/share-links', {
        method: 'POST',
        body: JSON.stringify({
          node_id: target.id,
          label: linkLabel,
          permission: target.nodeType === 'folder' ? linkPerm : 'viewer',
          require_auth: requireAuth,
          password: linkPassword,
          max_downloads: maxDownloads ? Number(maxDownloads) : undefined,
          expires_in_hours: expiresHours ? Number(expiresHours) : undefined,
        }),
      });
      setLinkLabel('');
      setLinkPassword('');
      setMaxDownloads('');
      setExpiresHours('');
      await loadAll(target.id);
      onUpdated();
      const url = `${window.location.origin}/s/${created.token}`;
      await copyToClipboard(url);
      setCopiedToken(created.token);
      setTimeout(() => setCopiedToken(''), 2500);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create internal link');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeLink = async (linkId: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/v1/share-links/${linkId}`, { method: 'DELETE' });
      await loadAll(target.id);
      onUpdated();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-white">Share “{target.name}”</h3>
            <p className="text-xs text-slate-400">Accessible strictly inside your allowed internal network</p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex border-b border-slate-800 px-6 gap-6 text-xs font-medium">
          <button
            onClick={() => setTab('people')}
            className={`py-3 border-b-2 inline-flex items-center gap-2 ${
              tab === 'people'
                ? 'border-indigo-500 text-indigo-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Colleagues & Groups ({shares.length})</span>
          </button>
          <button
            onClick={() => setTab('links')}
            className={`py-3 border-b-2 inline-flex items-center gap-2 ${
              tab === 'links'
                ? 'border-indigo-500 text-indigo-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Internal LAN Links ({links.length})</span>
          </button>
        </div>

        <div className="p-6 max-h-[70vh] overflow-y-auto space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-200 text-xs">
              {error}
            </div>
          )}

          {tab === 'people' ? (
            <>
              {canManage && (
                <form onSubmit={handleGrantShare} className="flex flex-wrap gap-2 items-center">
                  <CustomSelect
                    value={targetChoice}
                    onChange={setTargetChoice}
                    searchable
                    placeholder="Select colleague or group..."
                    searchPlaceholder="Search users or groups..."
                    className="flex-1 min-w-[210px]"
                    minMenuWidth={270}
                    options={[
                      {
                        value: 'everyone:',
                        label: 'Everyone',
                        description: 'All internal users (current & future)',
                        badge: 'All',
                        group: 'Organization',
                      },
                      ...dirGroups.map(
                        (g): SelectOption => ({
                          value: `group:${g.id}`,
                          label: g.name,
                          description: `${g.member_count} member${g.member_count === 1 ? '' : 's'}`,
                          badge: 'Group',
                          group: 'Internal Groups',
                        })
                      ),
                      ...dirUsers.map(
                        (u): SelectOption => ({
                          value: `user:${u.id}`,
                          label: u.display_name,
                          description: `@${u.username}`,
                          group: 'Internal Users',
                        })
                      ),
                    ]}
                  />

                  <CustomSelect
                    value={permission}
                    onChange={(val) => setPermission(val as any)}
                    className="w-48"
                    minMenuWidth={250}
                    options={[
                      {
                        value: 'viewer',
                        label: 'Viewer',
                        description: 'Can browse & download only',
                      },
                      ...(target.nodeType === 'folder'
                        ? [
                            {
                              value: 'uploader',
                              label: 'Uploader',
                              description: 'Drop-only (upload without deleting)',
                            },
                          ]
                        : []),
                      {
                        value: 'editor',
                        label: 'Editor',
                        description: 'Upload, rename, create & trash items',
                      },
                      {
                        value: 'manager',
                        label: 'Manager',
                        description: 'Full editor + manage sharing access',
                      },
                    ]}
                  />

                  <button
                    type="submit"
                    disabled={busy || !targetChoice}
                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Grant</span>
                  </button>
                </form>
              )}

              <div className="space-y-2">
                {shares.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    Not shared directly with any individual users or groups yet.
                  </p>
                ) : (
                  shares.map((sh) => (
                    <div
                      key={sh.id}
                      className="px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between text-xs"
                    >
                      <div>
                        <div className="font-medium text-slate-100">{sh.target_name}</div>
                        <div className="text-[12px] text-slate-500">{sh.target_subtext}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="px-2.5 py-1 rounded-lg bg-slate-800 text-indigo-300 capitalize font-medium">
                          {sh.permission}
                        </span>
                        {canManage && (
                          <button
                            onClick={() => handleRevokeShare(sh.id)}
                            className="p-1.5 rounded-lg hover:bg-rose-950/60 text-slate-400 hover:text-rose-400"
                            title="Revoke access"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <>
              <form onSubmit={handleCreateLink} className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3 text-xs">
                <div className="font-medium text-slate-200 flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Create New Internal Network Link</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={linkLabel}
                    onChange={(e) => setLinkLabel(e.target.value)}
                    placeholder="Optional label (e.g. QA Build)"
                    className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-100"
                  />

                  {target.nodeType === 'folder' ? (
                    <CustomSelect
                      value={linkPerm}
                      onChange={(val) => setLinkPerm(val as any)}
                      buttonClassName="bg-slate-900 rounded-lg"
                      minMenuWidth={250}
                      options={[
                        {
                          value: 'viewer',
                          label: 'View & Download Only',
                          description: 'Recipients can browse & download files',
                        },
                        {
                          value: 'uploader',
                          label: 'Drop-Folder (Allow Uploads)',
                          description: 'Teammates on LAN can drop files here',
                        },
                      ]}
                    />
                  ) : (
                    <div className="px-3 py-2 rounded-lg bg-slate-900/50 border border-slate-800/60 text-slate-400">
                      Mode: Download Link
                    </div>
                  )}

                  <PasswordInput
                    value={linkPassword}
                    onChange={(e) => setLinkPassword(e.target.value)}
                    placeholder="Optional passcode"
                    className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-100"
                  />

                  <div className="flex gap-2">
                    <input
                      type="number"
                      min={1}
                      value={maxDownloads}
                      onChange={(e) => setMaxDownloads(e.target.value)}
                      placeholder="Max DLs"
                      className="w-1/2 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-100"
                    />
                    <input
                      type="number"
                      min={1}
                      value={expiresHours}
                      onChange={(e) => setExpiresHours(e.target.value)}
                      placeholder="Expiry (hrs)"
                      className="w-1/2 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-100"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={requireAuth}
                      onChange={(e) => setRequireAuth(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-900 text-indigo-600"
                    />
                    <span>Require recipient to sign in</span>
                  </label>

                  <button
                    type="submit"
                    disabled={busy}
                    className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Create & Copy Link</span>
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                {links.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3 text-center">No active internal links for this item.</p>
                ) : (
                  links.map((lk) => {
                    const fullUrl = `${window.location.origin}/s/${lk.token}`;
                    return (
                      <div
                        key={lk.id}
                        className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-indigo-300 truncate">{fullUrl}</div>
                          <div className="text-[12px] text-slate-500 mt-0.5">
                            {lk.label ? `${lk.label} • ` : ''}
                            {lk.permission === 'uploader' ? 'Drop-Folder' : 'View/Download'} • Downloads:{' '}
                            {lk.download_count}
                            {lk.max_downloads ? `/${lk.max_downloads}` : ''}
                            {lk.has_password ? ' • Password' : ''}
                            {lk.require_auth ? ' • Login req.' : ''}
                            {lk.expires_at ? ` • Exp ${formatDateTime(lk.expires_at)}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={async () => {
                              await copyToClipboard(fullUrl);
                              setCopiedToken(lk.token);
                              setTimeout(() => setCopiedToken(''), 2000);
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1"
                          >
                            {copiedToken === lk.token ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedToken === lk.token ? 'Copied' : 'Copy'}</span>
                          </button>
                          <button
                            onClick={() => handleRevokeLink(lk.id)}
                            className="p-1.5 rounded-lg hover:bg-rose-950/60 text-slate-400 hover:text-rose-400"
                            title="Deactivate link"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
