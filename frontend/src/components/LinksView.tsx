import React, { useState } from 'react';
import { Clock, Link2, Plus, Settings } from 'lucide-react';
import type { ShareTarget } from '../actions';
import { apiFetch, ApiError } from '../api/client';
import type { ShareLinkEntry } from '../types';
import { formatCountdown, formatDateTime } from '../utils/format';
import { DataTable } from './DataTable';
import { useFeedback } from './Feedback';
import { LinkFields, type LinkSettings } from './LinkFields';
import { NodeBrowserModal } from './NodeBrowserModal';
import { PasswordInput } from './PasswordInput';
import { Alert, CopyButton, FileTile, Modal, PageHeader, Pill, Spinner } from './ui';

const LinkSettingsModal: React.FC<{
  link: ShareLinkEntry;
  onClose: () => void;
  onSaved: () => void;
}> = ({ link, onClose, onSaved }) => {
  const [form, setForm] = useState<LinkSettings>({
    label: link.label,
    password: '',
    maxDownloads: link.max_downloads ? String(link.max_downloads) : '',
    expiresHours: '',
    requireAuth: link.require_auth,
  });
  const [passwordMode, setPasswordMode] = useState<'keep' | 'remove'>('keep');
  const [expiryMode, setExpiryMode] = useState<'keep' | 'never'>('keep');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body: Record<string, unknown> = {
      label: form.label,
      require_auth: form.requireAuth,
      max_downloads: form.maxDownloads ? Number(form.maxDownloads) : 0,
    };
    if (form.password) body.password = form.password;
    else if (passwordMode === 'remove') body.password = '';
    if (form.expiresHours) body.expires_in_hours = Number(form.expiresHours);
    else if (expiryMode === 'never') body.expires_in_hours = 0;
    try {
      await apiFetch(`/api/v1/share-links/${link.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update link');
      setBusy(false);
    }
  };

  return (
    <Modal title="Edit Link Settings" subtitle={link.node_name} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <LinkFields
          value={form}
          onChange={setForm}
          expiryLabel="New expiry (hours from now)"
          passwordField={
            <label className="block">
              <span className="field-label">{link.has_password ? 'New password' : 'Password'} (min 8 characters)</span>
              <PasswordInput
                value={form.password}
                minLength={8}
                autoComplete="new-password"
                placeholder={link.has_password && passwordMode === 'keep' ? 'Unchanged' : 'None'}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
            </label>
          }
        />
        {link.has_password && !form.password && (
          <label className="flex items-center gap-2.5 text-sm text-ink cursor-pointer">
            <input
              type="checkbox"
              className="checkbox"
              checked={passwordMode === 'remove'}
              onChange={(e) => setPasswordMode(e.target.checked ? 'remove' : 'keep')}
            />
            Remove the current password
          </label>
        )}
        {link.expires_at && !form.expiresHours && (
          <label className="flex items-center gap-2.5 text-sm text-ink cursor-pointer">
            <input
              type="checkbox"
              className="checkbox"
              checked={expiryMode === 'never'}
              onChange={(e) => setExpiryMode(e.target.checked ? 'never' : 'keep')}
            />
            <span>
              Remove the expiry <span className="text-ink-mute">(now {formatDateTime(link.expires_at)})</span>
            </span>
          </label>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            Save Settings
          </button>
        </div>
      </form>
    </Modal>
  );
};

const LinkLimits: React.FC<{ link: ShareLinkEntry }> = ({ link }) => {
  const countdown = link.expires_at ? formatCountdown(link.expires_at) : '';
  const soon = link.expires_at ? new Date(link.expires_at).getTime() - Date.now() < 86400000 : false;
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="flex flex-wrap justify-center gap-1.5">
        <Pill tone={link.has_password ? 'brand' : 'neutral'}>{link.has_password ? 'Password Protected' : 'Subnet Gated'}</Pill>
        {link.require_auth && <Pill tone="brand">Sign-in</Pill>}
        {link.permission === 'uploader' && <Pill>Drop Folder</Pill>}
      </div>
      <span className="text-2xs text-ink-mute">
        {link.download_count}
        {link.max_downloads ? ` / ${link.max_downloads}` : ''} downloads
      </span>
      {link.expires_at && (
        <span className={`inline-flex items-center gap-1 text-2xs ${!countdown ? 'text-danger' : soon ? 'text-warn' : 'text-ink-mute'}`}>
          <Clock className="w-3 h-3" />
          {countdown ? `Expires in ${countdown}` : 'Expired'}
        </span>
      )}
    </div>
  );
};

export const LinksView: React.FC<{
  links: ShareLinkEntry[];
  loading: boolean;
  onChanged: () => void;
  onShare: (target: ShareTarget) => void;
}> = ({ links, loading, onChanged, onShare }) => {
  const { confirm, toast } = useFeedback();
  const [editing, setEditing] = useState<ShareLinkEntry | null>(null);
  const [picking, setPicking] = useState(false);

  const revoke = async (link: ShareLinkEntry) => {
    if (
      !(await confirm({
        title: 'Revoke this link?',
        body: (
          <>
            The internal link to <strong className="text-ink">{link.node_name}</strong> stops working immediately for
            everyone who has it. The {link.node_type} itself is not deleted.
          </>
        ),
        confirmLabel: 'Revoke Link',
        danger: true,
      }))
    )
      return;
    try {
      await apiFetch(`/api/v1/share-links/${link.id}`, { method: 'DELETE' });
      toast('Link revoked');
      onChanged();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to revoke link');
    }
  };

  return (
    <div className="p-4 md:p-6">
      <PageHeader title="Active Internal Network Share Links">
        <span className="text-sm text-ink-sub">
          {links.length} Active Link{links.length === 1 ? '' : 's'}
        </span>
        <button type="button" className="btn-primary" onClick={() => setPicking(true)}>
          <Plus className="w-4 h-4" />
          Create Share Link
        </button>
      </PageHeader>

      <DataTable
        label="Active internal share links"
        loading={loading}
        rows={links}
        rowKey={(l) => l.id}
        empty="No active internal share links. Click Share on any file or folder to create one."
        columns={[
          {
            key: 'item',
            header: 'Item',
            minWidth: 200,
            cell: (l) => (
              <span className="name-block">
                <FileTile name={l.node_name || ''} mime="" nodeType={l.node_type || 'file'} />
                <span className="min-w-0 text-left">
                  <span className="block name-cap font-medium text-ink" title={l.node_name}>
                    {l.node_name}
                  </span>
                  <span className="block text-2xs text-ink-mute">
                    {l.node_type === 'folder' ? 'Folder' : 'File'}
                    {l.label && ` · ${l.label}`}
                  </span>
                </span>
              </span>
            ),
          },
          {
            key: 'url',
            header: 'Internal URL',
            width: 300,
            drop: 3,
            cell: (l) => {
              const url = `${window.location.origin}/s/${l.token}`;
              return (
                <CopyButton
                  text={url}
                  title={`Copy ${url}`}
                  className="max-w-full h-7 px-2.5 rounded-full bg-canvas border border-line hover:border-line-strong inline-flex items-center gap-2 font-mono text-xs text-ink-sub"
                >
                  <span className="truncate">{url.replace(/^https?:\/\//, '')}</span>
                </CopyButton>
              );
            },
          },
          { key: 'limits', header: 'Mode & Limits', width: 240, drop: 2, cell: (l) => <LinkLimits link={l} /> },
          { key: 'created', header: 'Created', width: 190, drop: 1, cell: (l) => <span className="whitespace-nowrap">{formatDateTime(l.created_at)}</span> },
          {
            key: 'actions',
            header: 'Actions',
            width: 150,
            cell: (l) => (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  title="Edit settings"
                  aria-label={`Edit link settings for ${l.node_name}`}
                  onClick={() => setEditing(l)}
                >
                  <Settings className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => revoke(l)} className="btn btn-sm text-danger hover:bg-danger/[0.12]">
                  Revoke
                </button>
              </>
            ),
          },
        ]}
      />

      {editing && (
        <LinkSettingsModal
          link={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            toast('Link settings saved');
            onChanged();
          }}
        />
      )}
      {picking && (
        <NodeBrowserModal
          title="Choose an item to share"
          confirmLabel="Continue"
          mode="item"
          rootLabel="My Files"
          onClose={() => setPicking(false)}
          onConfirm={({ item }) => {
            setPicking(false);
            if (item) onShare(item);
          }}
        />
      )}
    </div>
  );
};
