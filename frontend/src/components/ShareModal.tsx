import React, { useCallback, useEffect, useState } from 'react';
import { Link2, Lock, Plus, Trash2, UserPlus, Users } from 'lucide-react';
import type { ShareTarget } from '../actions';
import { apiFetch, ApiError } from '../api/client';
import type { ShareEntry, ShareLinkEntry } from '../types';
import { copyToClipboard, formatCountdown } from '../utils/format';
import { DEFAULT_LINK_HOURS } from '../utils/prefs';
import { CustomSelect, type SelectOption } from './CustomSelect';
import { DataTable } from './DataTable';
import { useFeedback } from './Feedback';
import { LinkFields, type LinkSettings } from './LinkFields';
import { Alert, CopyButton, Modal, Pill } from './ui';

export interface Directory {
  users: Array<{ id: string; username: string; display_name: string }>;
  groups: Array<{ id: string; name: string; member_count: number }>;
}

export function directoryOptions(dir: Directory): SelectOption[] {
  return [
    ...dir.groups.map((g) => ({
      value: `group:${g.id}`,
      label: g.name,
      description: `${g.member_count} member${g.member_count === 1 ? '' : 's'}`,
      badge: 'Group',
      group: 'Internal Groups',
    })),
    ...dir.users.map((u) => ({
      value: `user:${u.id}`,
      label: u.display_name,
      description: `@${u.username}`,
      group: 'Internal Users',
    })),
  ];
}

export const PERMISSION_OPTIONS: SelectOption[] = [
  { value: 'viewer', label: 'Viewer', description: 'Browse and download only' },
  { value: 'uploader', label: 'Uploader', description: 'Add files, cannot change or delete' },
  { value: 'editor', label: 'Editor', description: 'Upload, rename, organise and trash' },
  { value: 'manager', label: 'Manager', description: 'Editor, plus manage access' },
];

interface ShareModalProps {
  target: ShareTarget;
  initialTab: 'people' | 'links';
  defaultExpiryHours?: number;
  onClose: () => void;
  onUpdated: () => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  target,
  initialTab,
  defaultExpiryHours = DEFAULT_LINK_HOURS,
  onClose,
  onUpdated,
}) => {
  const { confirm, toast } = useFeedback();
  const isFolder = target.node_type === 'folder';
  const emptyLink: LinkSettings = {
    label: '',
    password: '',
    maxDownloads: '',
    expiresHours: defaultExpiryHours ? String(defaultExpiryHours) : '',
    requireAuth: true,
  };

  const [tab, setTab] = useState(initialTab);
  const [loading, setLoading] = useState(true);
  const [canManage, setCanManage] = useState(false);
  const [shares, setShares] = useState<ShareEntry[]>([]);
  const [links, setLinks] = useState<ShareLinkEntry[]>([]);
  const [directory, setDirectory] = useState<Directory>({ users: [], groups: [] });
  const [grantee, setGrantee] = useState('');
  const [permission, setPermission] = useState('viewer');
  const [link, setLink] = useState<LinkSettings>(emptyLink);
  const [linkPerm, setLinkPerm] = useState('viewer');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [shareRes, dirRes] = await Promise.all([
      apiFetch<{ can_manage: boolean; shares: ShareEntry[]; links: ShareLinkEntry[] }>(`/api/v1/shares/nodes/${target.id}`),
      apiFetch<Directory>('/api/v1/directory/targets'),
    ]);
    setCanManage(shareRes.can_manage);
    setShares(shareRes.shares || []);
    setLinks(shareRes.links || []);
    setDirectory({ users: dirRes.users || [], groups: dirRes.groups || [] });
  }, [target.id]);

  const run = async (fallback: string, work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      await load();
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    load()
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Unable to load sharing settings'))
      .finally(() => setLoading(false));
  }, [load]);

  const grant = (e: React.FormEvent) => {
    e.preventDefault();
    const [kind, id] = grantee.split(':');
    void run('Failed to share item', async () => {
      await apiFetch(`/api/v1/shares/nodes/${target.id}`, {
        method: 'POST',
        body: JSON.stringify({
          target_type: kind,
          target_user_id: kind === 'user' ? id : undefined,
          target_group_id: kind === 'group' ? id : undefined,
          permission,
        }),
      });
      setGrantee('');
    });
  };

  const createLink = (e: React.FormEvent) => {
    e.preventDefault();
    void run('Failed to create internal link', async () => {
      const created = await apiFetch<ShareLinkEntry>('/api/v1/share-links', {
        method: 'POST',
        body: JSON.stringify({
          node_id: target.id,
          label: link.label,
          permission: isFolder ? linkPerm : 'viewer',
          require_auth: link.requireAuth,
          password: link.password,
          max_downloads: link.maxDownloads ? Number(link.maxDownloads) : undefined,
          expires_in_hours: link.expiresHours ? Number(link.expiresHours) : 0,
        }),
      });
      setLink(emptyLink);
      const copied = await copyToClipboard(`${window.location.origin}/s/${created.token}`);
      toast(copied ? 'Link created and copied' : 'Link created');
    });
  };

  const revokeShare = async (sh: ShareEntry) => {
    const ok = await confirm({
      title: 'Remove access?',
      body: (
        <>
          <strong className="text-ink">{sh.target_name}</strong> will no longer be able to open{' '}
          <strong className="text-ink">{target.name}</strong> through this grant.
        </>
      ),
      confirmLabel: 'Remove Access',
      danger: true,
    });
    if (ok) void run('Failed to remove access', () => apiFetch(`/api/v1/shares/${sh.id}`, { method: 'DELETE' }));
  };

  const revokeLink = async (lk: ShareLinkEntry) => {
    const ok = await confirm({
      title: 'Revoke this link?',
      body: (
        <>
          The link{lk.label ? ` “${lk.label}”` : ''} to <strong className="text-ink">{target.name}</strong> stops working
          immediately for everyone who has it.
        </>
      ),
      confirmLabel: 'Revoke Link',
      danger: true,
    });
    if (ok) void run('Failed to revoke link', () => apiFetch(`/api/v1/share-links/${lk.id}`, { method: 'DELETE' }));
  };

  const tabs = [
    { id: 'people' as const, label: 'User & Group Access', Icon: Users, count: shares.length },
    { id: 'links' as const, label: 'Internal Network Link', Icon: Link2, count: links.length },
  ];

  return (
    <Modal title={`Share “${target.name}”`} width={560} onClose={onClose}>
      <div role="tablist" className="-mt-5 -mx-5 mb-5 px-5 border-b border-line flex gap-6">
        {tabs.map(({ id, label, Icon, count }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`h-11 -mb-px border-b-2 inline-flex items-center gap-2 text-sm font-medium transition-colors ${
              tab === id ? 'border-brand text-ink' : 'border-transparent text-ink-sub hover:text-ink'
            }`}
          >
            <Icon className="w-4 h-4" />
            {label}
            {count > 0 && <span className="text-2xs text-ink-mute">{count}</span>}
          </button>
        ))}
      </div>

      {error && <Alert className="mb-4">{error}</Alert>}

      {tab === 'people' ? (
        <>
          {canManage && (
            <form onSubmit={grant} className="mb-4 flex flex-wrap gap-2">
              <CustomSelect
                value={grantee}
                onChange={setGrantee}
                searchable
                ariaLabel="User or group"
                placeholder="Select colleague or group…"
                searchPlaceholder="Search users or groups…"
                className="flex-1 min-w-[200px]"
                minMenuWidth={270}
                options={[
                  {
                    value: 'everyone:',
                    label: 'Everyone',
                    description: 'All internal users, current and future',
                    group: 'Organization',
                  },
                  ...directoryOptions(directory),
                ]}
              />
              <CustomSelect
                value={permission}
                onChange={setPermission}
                ariaLabel="Permission"
                className="w-[130px]"
                minMenuWidth={250}
                options={PERMISSION_OPTIONS.filter((o) => isFolder || o.value !== 'uploader')}
              />
              <button type="submit" disabled={busy || !grantee} className="btn-primary !h-[38px]">
                <UserPlus className="w-4 h-4" />
                Grant
              </button>
            </form>
          )}
          <DataTable
            bare
            label="People with access"
            loading={loading}
            rows={shares}
            rowKey={(s) => s.id}
            empty="Not shared directly with anyone yet."
            columns={[
              {
                key: 'who',
                header: 'Member',
                minWidth: 180,
                cell: (s) => (
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">{s.target_name}</span>
                    <span className="block truncate text-2xs text-ink-mute">{s.target_subtext}</span>
                  </span>
                ),
              },
              {
                key: 'perm',
                header: 'Role',
                width: 110,
                cell: (s) => (
                  <Pill tone="brand" className="capitalize">
                    {s.permission}
                  </Pill>
                ),
              },
              ...(canManage
                ? [
                    {
                      key: 'remove',
                      header: 'Action',
                      width: 90,
                      cell: (s: ShareEntry) => (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => revokeShare(s)}
                          className="icon-btn-danger"
                          title="Remove access"
                          aria-label={`Remove access for ${s.target_name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          {!loading && !canManage && !error && (
            <p className="mt-3 text-xs text-ink-mute">You need Manager access to change who can open this item.</p>
          )}
        </>
      ) : (
        <>
          {links.length > 0 && (
            <ul className="mb-5 space-y-2">
              {links.map((lk) => {
                const url = `${window.location.origin}/s/${lk.token}`;
                const left = lk.expires_at ? formatCountdown(lk.expires_at) : '';
                return (
                  <li key={lk.id} className="p-3 rounded-lg bg-canvas border border-line">
                    <div className="flex items-center gap-1">
                      <code className="flex-1 min-w-0 truncate text-xs text-ink" title={url}>
                        {url}
                      </code>
                      <CopyButton text={url} title="Copy link" />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => revokeLink(lk)}
                        className="icon-btn-danger"
                        title="Revoke link"
                        aria-label="Revoke link"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <p className="mt-1 text-2xs text-ink-mute">
                      {[
                        lk.label,
                        lk.permission === 'uploader' ? 'Drop folder' : 'View & download',
                        `${lk.download_count}${lk.max_downloads ? ` / ${lk.max_downloads}` : ''} downloads`,
                        lk.has_password && 'Password',
                        lk.require_auth && 'Sign-in required',
                        lk.expires_at && (left ? `Expires in ${left}` : 'Expired'),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}

          <form onSubmit={createLink} className="space-y-4">
            <h3 className="text-sm font-semibold text-ink">New internal link</h3>
            {isFolder && (
              <CustomSelect
                value={linkPerm}
                onChange={setLinkPerm}
                ariaLabel="What recipients can do"
                options={[
                  { value: 'viewer', label: 'View & download', description: 'Recipients browse and download files' },
                  { value: 'uploader', label: 'Drop folder', description: 'Recipients can also upload files here' },
                ]}
              />
            )}
            <LinkFields value={link} onChange={setLink} />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 text-xs text-ink-mute">
                <Lock className="w-3.5 h-3.5 text-ok" />
                Opens only from allowed subnets
              </span>
              <button type="submit" disabled={busy} className="btn-primary">
                <Plus className="w-4 h-4" />
                Create & Copy Link
              </button>
            </div>
          </form>
        </>
      )}
    </Modal>
  );
};
