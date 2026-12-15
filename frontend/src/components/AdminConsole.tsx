import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, KeyRound, Plus, Search, Trash2, UserPlus } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { AdminTab, Route } from '../router';
import type { AdminGroup, AdminOverview, AdminUser, ConflictPolicy, RuntimeSettings, TeamDrive } from '../types';
import { formatBytes, formatDateTime, plural } from '../utils/format';
import { AdminFiles } from './AdminFiles';
import { AdminReports } from './AdminReports';
import { AuditLog } from './AuditLog';
import { CustomSelect } from './CustomSelect';
import { DataTable } from './DataTable';
import { useFeedback } from './Feedback';
import { PasswordInput } from './PasswordInput';
import { StorageHealth } from './StorageHealth';
import { UserAnalyticsPanel } from './UserAnalyticsPanel';
import { Alert, Modal, PageHeader, Pill, ProgressBar, quotaTone, Spinner } from './ui';

const GIB = 1073741824;

interface AdminConsoleProps {
  route: Extract<Route, { name: 'admin' }>;
  navigate: (route: Route) => void;
  openReports: number;
  onReportsChanged: () => void;
  currentUserId: string;
  clientIp: string;
  revision: number;
  onTeamDrivesChanged: () => void;
}

interface AdminData {
  overview: AdminOverview;
  users: AdminUser[];
  groups: AdminGroup[];
  teamDrives: TeamDrive[];
  settings: RuntimeSettings;
  baselineCidrs: string;
  defaultPasswordSet: boolean;
}

const TABS: Array<{ id: AdminTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'users', label: 'Users & Quotas' },
  { id: 'files', label: 'All Files' },
  { id: 'reports', label: 'Reports' },
  { id: 'groups', label: 'Groups & Team Drives' },
  { id: 'network', label: 'Subnet CIDR Allowlist' },
  { id: 'audit', label: 'System Audit Log' },
];

/** Runs a mutation, then reports success or the server's own error text. */
type Mutate = (success: string, work: () => Promise<unknown>) => Promise<boolean>;

export const AdminConsole: React.FC<AdminConsoleProps> = ({
  route,
  navigate,
  openReports,
  onReportsChanged,
  currentUserId,
  clientIp,
  revision,
  onTeamDrivesChanged,
}) => {
  const { tab } = route;
  const { toast } = useFeedback();
  const [data, setData] = useState<AdminData | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [overview, users, groups, drives, settings] = await Promise.all([
        apiFetch<AdminOverview>('/api/v1/admin/overview'),
        apiFetch<{ users: AdminUser[] }>('/api/v1/admin/users'),
        apiFetch<{ groups: AdminGroup[] }>('/api/v1/admin/groups'),
        apiFetch<{ team_drives: TeamDrive[] }>('/api/v1/team-drives'),
        apiFetch<{ baseline_allowed_cidrs: string; settings: RuntimeSettings; default_password_set: boolean }>(
          '/api/v1/admin/settings'
        ),
      ]);
      setData({
        overview,
        users: users.users || [],
        groups: groups.groups || [],
        teamDrives: drives.team_drives || [],
        settings: settings.settings,
        baselineCidrs: settings.baseline_allowed_cidrs,
        defaultPasswordSet: settings.default_password_set,
      });
      setError('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load administration data');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const mutate: Mutate = async (success, work) => {
    try {
      await work();
      toast(success);
      await load();
      return true;
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'The change could not be saved');
      return false;
    }
  };

  return (
    <div className="p-4 md:p-6">
      <PageHeader title="System & User Administration" />
      <div role="tablist" className="mb-5 border-b border-line flex gap-6 overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => navigate({ name: 'admin', tab: t.id })}
            className={`h-10 shrink-0 border-b-2 text-sm font-medium transition-colors ${
              tab === t.id ? 'border-brand text-ink' : 'border-transparent text-ink-sub hover:text-ink'
            }`}
          >
            {t.label}
            {t.id === 'reports' && openReports > 0 && (
              <span className="ml-1.5 inline-block min-w-[18px] px-1.5 rounded-full bg-danger/[0.16] text-2xs leading-[18px] text-danger">
                {openReports}
              </span>
            )}
          </button>
        ))}
      </div>

      {error && <Alert className="mb-5">{error}</Alert>}
      {data && data.overview.counts.damaged_files > 0 && tab !== 'overview' && (
        <Alert className="mb-5">
          {plural(data.overview.counts.damaged_files, 'stored file')} failed the integrity check.{' '}
          <button type="button" className="underline" onClick={() => navigate({ name: 'admin', tab: 'overview' })}>
            See File health
          </button>
        </Alert>
      )}

      {tab === 'audit' ? (
        <AuditLog revision={revision} />
      ) : tab === 'reports' ? (
        <AdminReports
          revision={revision}
          onOpenFolder={(userId, folderId) => navigate({ name: 'admin', tab: 'files', userId, folderId })}
          onReportsChanged={onReportsChanged}
        />
      ) : !data ? (
        !error && (
          <div className="py-20 flex justify-center text-ink-mute">
            <Spinner className="w-6 h-6" />
          </div>
        )
      ) : tab === 'overview' ? (
        <Overview data={data.overview} onReload={load} />
      ) : tab === 'users' ? (
        <UsersTab
          users={data.users}
          defaultQuotaGiB={Math.max(1, Math.round(data.settings.default_user_quota_bytes / GIB))}
          defaultPasswordSet={data.defaultPasswordSet}
          currentUserId={currentUserId}
          mutate={mutate}
          reload={load}
          revision={revision}
          onReviewFiles={(userId) => navigate({ name: 'admin', tab: 'files', userId })}
        />
      ) : tab === 'files' ? (
        <AdminFiles
          users={data.users}
          userId={route.userId || null}
          folderId={route.folderId || null}
          onNavigate={(userId, folderId) => navigate({ name: 'admin', tab: 'files', userId, folderId })}
          revision={revision}
          onReportsChanged={onReportsChanged}
        />
      ) : tab === 'groups' ? (
        <GroupsTab data={data} mutate={mutate} onTeamDrivesChanged={onTeamDrivesChanged} />
      ) : (
        <NetworkTab data={data} clientIp={clientIp} mutate={mutate} />
      )}
    </div>
  );
};

// --- Overview ----------------------------------------------------------------

const Stat: React.FC<{ label: string; value: string | number; note: string }> = ({ label, value, note }) => (
  <div className="card p-4">
    <div className="text-xs text-ink-sub">{label}</div>
    <div className="mt-1 text-xl font-semibold text-ink">{value}</div>
    <div className="mt-0.5 text-2xs text-ink-mute">{note}</div>
  </div>
);

const Overview: React.FC<{ data: AdminOverview; onReload: () => Promise<void> }> = ({ data, onReload }) => {
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);

  const runGC = async () => {
    setBusy(true);
    try {
      const { stats } = await apiFetch<{
        stats: { expired_uploads_cleaned: number; orphan_blobs_deleted: number; bytes_reclaimed: number };
      }>('/api/v1/admin/maintenance/gc', { method: 'POST' });
      toast(
        `Cleanup done: ${stats.expired_uploads_cleaned} stale uploads, ${stats.orphan_blobs_deleted} unused blobs, ${formatBytes(stats.bytes_reclaimed)} freed`
      );
      await onReload();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Cleanup failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Stat
          label="Free disk space"
          value={formatBytes(data.storage.disk_available_bytes)}
          note={`of ${formatBytes(data.storage.disk_total_bytes)} on the storage volume`}
        />
        <Stat
          label="Stored after deduplication"
          value={formatBytes(data.storage.physical_blob_bytes)}
          note={`${formatBytes(data.storage.logical_used_bytes)} counted against user quotas`}
        />
        <Stat
          label="Active accounts"
          value={`${data.users.active} of ${data.users.total}`}
          note={`${data.counts.groups} groups · ${data.counts.team_drives} Team Drives`}
        />
        <Stat
          label="Active files"
          value={data.counts.active_files.toLocaleString()}
          note={`${data.counts.active_uploads} uploads in progress · ${data.counts.trashed_items} items in Trash`}
        />
      </div>
      <div className="card p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-xl">
          <h2 className="text-base font-semibold text-ink">Storage cleanup</h2>
          <p className="mt-0.5 text-sm text-ink-sub">
            Removes abandoned uploads, Trash items past their retention period, old versions over the limit, and file data nothing refers to any more.
            Runs on its own every 15 minutes.
          </p>
        </div>
        <button type="button" disabled={busy} onClick={runGC} className="btn-secondary">
          {busy && <Spinner />}
          Run Cleanup Now
        </button>
      </div>
      <StorageHealth />
    </div>
  );
};

// --- Users -------------------------------------------------------------------

const UsersTab: React.FC<{
  users: AdminUser[];
  defaultQuotaGiB: number;
  defaultPasswordSet: boolean;
  currentUserId: string;
  mutate: Mutate;
  reload: () => Promise<void>;
  revision: number;
  onReviewFiles: (userId: string) => void;
}> = ({ users, defaultQuotaGiB, defaultPasswordSet, currentUserId, mutate, reload, revision, onReviewFiles }) => {
  const { confirm, prompt } = useFeedback();
  const [query, setQuery] = useState('');
  const [provisioning, setProvisioning] = useState(false);
  const [settingDefault, setSettingDefault] = useState(false);
  const [resetting, setResetting] = useState<AdminUser | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const visible = q
    ? users.filter((u) => [u.username, u.display_name, u.email].some((v) => v.toLowerCase().includes(q)))
    : users;

  const patchUser = (u: AdminUser, success: string, body: object) =>
    mutate(success, () => apiFetch(`/api/v1/admin/users/${u.id}`, { method: 'PATCH', body: JSON.stringify(body) }));

  const editQuota = async (u: AdminUser) => {
    const raw = await prompt({
      title: `Storage quota for @${u.username}`,
      label: 'Quota (GiB)',
      type: 'number',
      min: 0,
      initial: String(Math.round(u.quota_bytes / GIB)),
      confirmLabel: 'Save Quota',
    });
    if (raw === null) return;
    const gib = Number(raw);
    if (Number.isFinite(gib) && gib >= 0) {
      await patchUser(u, `Quota updated for @${u.username}`, { quota_bytes: Math.round(gib * GIB) });
    }
  };

  const toggleActive = async (u: AdminUser) => {
    if (
      u.is_active &&
      !(await confirm({
        title: `Suspend @${u.username}?`,
        body: 'They are signed out everywhere and cannot sign in or use their tokens until you reactivate the account. Their files are kept.',
        confirmLabel: 'Suspend User',
        danger: true,
      }))
    )
      return;
    await patchUser(u, `@${u.username} ${u.is_active ? 'suspended' : 'reactivated'}`, { is_active: !u.is_active });
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-[320px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-mute" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find by name, username or email"
            aria-label="Find users"
            className="input !pl-9"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setSettingDefault(true)} className="btn-secondary">
            <KeyRound className="w-4 h-4" />
            {defaultPasswordSet ? 'Change Default Password' : 'Set Default Password'}
          </button>
          <button type="button" onClick={() => setProvisioning(true)} className="btn-primary">
            <UserPlus className="w-4 h-4" />
            Provision User
          </button>
        </div>
      </div>

      <DataTable
        label="Users and quotas"
        rows={visible}
        rowKey={(u) => u.id}
        empty={`No users match “${query}”.`}
        renderExpanded={(u) =>
          u.id === expandedId && (
            <UserAnalyticsPanel user={u} revision={revision} onReviewFiles={() => onReviewFiles(u.id)} />
          )
        }
        columns={[
          {
            key: 'user',
            header: 'User & Handle',
            minWidth: 210,
            cell: (u) => (
              <button
                type="button"
                aria-expanded={u.id === expandedId}
                title={`${u.display_name} · @${u.username} · ${u.email}`}
                onClick={() => setExpandedId(u.id === expandedId ? null : u.id)}
                className="name-block rounded-md text-left hover:[&_.text-ink]:text-brand-hover"
              >
                <ChevronDown
                  className={`w-4 h-4 shrink-0 text-ink-sub transition-transform ${u.id === expandedId ? '' : '-rotate-90'}`}
                />
                <span className="min-w-0">
                  <span className="block truncate font-medium text-ink">{u.display_name}</span>
                  <span className="block truncate text-2xs text-ink-mute">
                    @{u.username} · {u.email}
                  </span>
                </span>
              </button>
            ),
          },
          {
            key: 'role',
            header: 'Role',
            width: 110,
            drop: 2,
            cell: (u) => <Pill tone={u.role === 'admin' ? 'brand' : 'neutral'}>{u.role === 'admin' ? 'Admin' : 'Member'}</Pill>,
          },
          {
            key: 'quota',
            header: 'Storage Used / Quota',
            width: 190,
            drop: 4,
            cell: (u) => {
              const pct = u.quota_bytes > 0 ? (u.used_bytes / u.quota_bytes) * 100 : 0;
              return (
                <div className="w-[150px]">
                  <div className="mb-1.5 text-xs whitespace-nowrap">
                    {formatBytes(u.used_bytes)} / {formatBytes(u.quota_bytes)}
                  </div>
                  <ProgressBar value={pct} tone={quotaTone(pct)} label={`Storage used by ${u.username}`} />
                </div>
              );
            },
          },
          {
            key: 'status',
            header: 'Status',
            width: 120,
            drop: 3,
            cell: (u) => (u.is_active ? <Pill tone="ok">Active</Pill> : <Pill tone="danger">Suspended</Pill>),
          },
          {
            key: 'login',
            header: 'Last Login',
            width: 190,
            drop: 1,
            cell: (u) =>
              u.last_login_at ? (
                <span>
                  <span className="whitespace-nowrap">{formatDateTime(u.last_login_at)}</span>
                  <span className="block font-mono text-2xs text-ink-mute">{u.last_login_ip}</span>
                </span>
              ) : (
                'Never'
              ),
          },
          {
            key: 'actions',
            header: 'Actions',
            width: 320,
            cell: (u) => (
              <>
                <button type="button" className="btn-secondary btn-sm" onClick={() => editQuota(u)}>
                  Edit Quota
                </button>
                <button type="button" className="btn-secondary btn-sm" onClick={() => setResetting(u)}>
                  Reset Password
                </button>
                <button
                  type="button"
                  disabled={u.id === currentUserId}
                  title={u.id === currentUserId ? 'You cannot suspend your own account' : undefined}
                  className={`${u.is_active ? 'btn-danger' : 'btn-secondary'} btn-sm`}
                  onClick={() => toggleActive(u)}
                >
                  {u.is_active ? 'Suspend' : 'Activate'}
                </button>
              </>
            ),
          },
        ]}
      />

      {provisioning && (
        <ProvisionUserModal
          defaultQuotaGiB={defaultQuotaGiB}
          defaultPasswordSet={defaultPasswordSet}
          onClose={() => setProvisioning(false)}
          onCreated={() => {
            setProvisioning(false);
            void reload();
          }}
        />
      )}
      {settingDefault && (
        <DefaultPasswordModal
          isSet={defaultPasswordSet}
          onClose={() => setSettingDefault(false)}
          onSaved={() => {
            setSettingDefault(false);
            void reload();
          }}
        />
      )}
      {resetting && <ResetPasswordModal user={resetting} onClose={() => setResetting(null)} />}
    </>
  );
};

const ProvisionUserModal: React.FC<{
  defaultQuotaGiB: number;
  defaultPasswordSet: boolean;
  onClose: () => void;
  onCreated: () => void;
}> = ({
  defaultQuotaGiB,
  defaultPasswordSet,
  onClose,
  onCreated,
}) => {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ username: '', email: '', display: '', password: '', quota: String(defaultQuotaGiB), role: 'member' });
  const [useDefault, setUseDefault] = useState(defaultPasswordSet);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/v1/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: form.username,
          email: form.email,
          display_name: form.display || form.username,
          ...(useDefault ? { use_default_password: true } : { temporary_password: form.password }),
          role: form.role,
          quota_bytes: Number(form.quota) * GIB,
          must_change_password: true,
        }),
      });
      toast(`Account @${form.username} created`);
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create user');
      setBusy(false);
    }
  };

  return (
    <Modal title="Provision User" subtitle="They choose their own password at first sign-in." onClose={onClose}>
      <form onSubmit={submit} className="grid sm:grid-cols-2 gap-4">
        {error && <Alert className="sm:col-span-2">{error}</Alert>}
        <label className="block">
          <span className="field-label">Username</span>
          <input autoFocus required value={form.username} onChange={(e) => set({ username: e.target.value })} className="input" />
        </label>
        <label className="block">
          <span className="field-label">Display Name</span>
          <input value={form.display} onChange={(e) => set({ display: e.target.value })} placeholder="Same as username" className="input" />
        </label>
        <label className="block sm:col-span-2">
          <span className="field-label">Email</span>
          <input type="email" required value={form.email} onChange={(e) => set({ email: e.target.value })} className="input" />
        </label>
        <label className="sm:col-span-2 flex items-start justify-between gap-4">
          <span>
            <span className="block text-sm font-medium text-ink">Use default password</span>
            <span className="mt-0.5 block text-xs text-ink-sub">
              {defaultPasswordSet
                ? 'Turn off to give this user a custom password.'
                : 'None set yet. Close this window and choose Set Default Password.'}
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            aria-label="Use default password"
            checked={useDefault}
            disabled={!defaultPasswordSet}
            onChange={(e) => setUseDefault(e.target.checked)}
          />
        </label>
        {!useDefault && (
          <label className="block sm:col-span-2">
            <span className="field-label">Custom Password (min 8 characters)</span>
            <PasswordInput
              required
              minLength={8}
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => set({ password: e.target.value })}
            />
          </label>
        )}
        <label className="block">
          <span className="field-label">Quota (GiB)</span>
          <input type="number" min={1} required value={form.quota} onChange={(e) => set({ quota: e.target.value })} className="input" />
        </label>
        <div>
          <span className="field-label">Role</span>
          <CustomSelect
            value={form.role}
            onChange={(role) => set({ role })}
            ariaLabel="Role"
            options={[
              { value: 'member', label: 'Member', description: 'Uses the drive, no administration' },
              { value: 'admin', label: 'Admin', description: 'Controls users, quotas and network policy' },
            ]}
          />
        </div>
        <div className="sm:col-span-2 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn-primary">
            {busy && <Spinner />}
            Create User
          </button>
        </div>
      </form>
    </Modal>
  );
};

const DefaultPasswordModal: React.FC<{ isSet: boolean; onClose: () => void; onSaved: () => void }> = ({
  isSet,
  onClose,
  onSaved,
}) => {
  const { toast } = useFeedback();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/v1/admin/default-password', { method: 'PUT', body: JSON.stringify({ password }) });
      toast('Default password saved');
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save the default password');
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isSet ? 'Change Default Password' : 'Set Default Password'}
      subtitle="New users can start with it and must replace it at first sign-in. Existing users are not affected."
      width={420}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <label className="block">
          <span className="field-label">Default Password (min 8 characters)</span>
          <PasswordInput
            autoFocus
            required
            minLength={8}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <p className="text-xs text-ink-sub">Keep a note of it: HERMES cannot show it again after you save.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn-primary">
            {busy && <Spinner />}
            Save Default Password
          </button>
        </div>
      </form>
    </Modal>
  );
};

const ResetPasswordModal: React.FC<{ user: AdminUser; onClose: () => void }> = ({ user, onClose }) => {
  const { toast } = useFeedback();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/v1/admin/users/${user.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ temporary_password: password, must_change_password: true }),
      });
      toast(`Password reset for @${user.username}`);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reset password');
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Reset Password for @${user.username}`}
      subtitle="Signs them out everywhere. They set a new password at next sign-in."
      width={420}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <label className="block">
          <span className="field-label">New Temporary Password (min 8 characters)</span>
          <PasswordInput
            autoFocus
            required
            minLength={8}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn-danger">
            {busy && <Spinner />}
            Reset Password
          </button>
        </div>
      </form>
    </Modal>
  );
};

// --- Groups & Team Drives ----------------------------------------------------

const GroupsTab: React.FC<{ data: AdminData; mutate: Mutate; onTeamDrivesChanged: () => void }> = ({
  data,
  mutate,
  onTeamDrivesChanged,
}) => {
  const { confirm } = useFeedback();
  const [group, setGroup] = useState({ name: '', description: '' });
  const [drive, setDrive] = useState({ name: '', description: '', quota: '100' });

  const createGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await mutate('Group created', () =>
      apiFetch('/api/v1/admin/groups', { method: 'POST', body: JSON.stringify(group) })
    );
    if (ok) setGroup({ name: '', description: '' });
  };

  const deleteGroup = async (g: AdminGroup) => {
    const ok = await confirm({
      title: 'Delete this group?',
      body: (
        <>
          Members of <strong className="text-ink">{g.name}</strong> lose any access they had only through it. User accounts
          are not affected.
        </>
      ),
      confirmLabel: 'Delete Group',
      danger: true,
    });
    if (ok) await mutate('Group deleted', () => apiFetch(`/api/v1/admin/groups/${g.id}`, { method: 'DELETE' }));
  };

  const toggleMember = (g: AdminGroup, u: AdminUser) => {
    const ids = new Set(g.members.map((m) => m.user_id));
    const removing = ids.delete(u.id);
    if (!removing) ids.add(u.id);
    void mutate(`@${u.username} ${removing ? 'removed from' : 'added to'} ${g.name}`, () =>
      apiFetch(`/api/v1/admin/groups/${g.id}/members`, { method: 'PUT', body: JSON.stringify({ user_ids: [...ids] }) })
    );
  };

  const createDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await mutate('Team Drive created', () =>
      apiFetch('/api/v1/team-drives', {
        method: 'POST',
        body: JSON.stringify({ name: drive.name, description: drive.description, quota_bytes: Number(drive.quota) * GIB }),
      })
    );
    if (ok) {
      setDrive({ name: '', description: '', quota: '100' });
      onTeamDrivesChanged();
    }
  };

  const deleteDrive = async (td: TeamDrive) => {
    const ok = await confirm({
      title: 'Delete this Team Drive?',
      body: (
        <>
          <strong className="text-ink">{td.name}</strong> and all {formatBytes(td.used_bytes)} of files inside it are
          permanently deleted. They do not go to Trash and cannot be recovered.
        </>
      ),
      confirmLabel: 'Delete Team Drive',
      danger: true,
    });
    if (ok && (await mutate('Team Drive deleted', () => apiFetch(`/api/v1/team-drives/${td.id}`, { method: 'DELETE' })))) {
      onTeamDrivesChanged();
    }
  };

  return (
    <div className="grid xl:grid-cols-2 gap-6 items-start">
      <section className="space-y-4 min-w-0">
        <h2 className="text-base font-semibold text-ink">Internal Groups</h2>
        <form onSubmit={createGroup} className="flex flex-wrap gap-2">
          <input
            required
            aria-label="Group name"
            placeholder="Group name"
            value={group.name}
            onChange={(e) => setGroup({ ...group, name: e.target.value })}
            className="input flex-1 !w-auto min-w-[140px]"
          />
          <input
            aria-label="Group description"
            placeholder="Description (optional)"
            value={group.description}
            onChange={(e) => setGroup({ ...group, description: e.target.value })}
            className="input flex-1 !w-auto min-w-[140px]"
          />
          <button type="submit" className="btn-primary !h-[38px]">
            <Plus className="w-4 h-4" />
            Add Group
          </button>
        </form>
        {data.groups.length === 0 && <p className="text-sm text-ink-mute">No groups yet.</p>}
        {data.groups.map((g) => {
          const members = new Set(g.members.map((m) => m.user_id));
          return (
            <div key={g.id} className="card p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-ink">{g.name}</h3>
                  {g.description && <p className="text-xs text-ink-sub">{g.description}</p>}
                </div>
                <button type="button" onClick={() => deleteGroup(g)} className="icon-btn-danger -mt-1 -mr-1" title="Delete group" aria-label={`Delete group ${g.name}`}>
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
                {data.users.map((u) => (
                  <label key={u.id} className="inline-flex items-center gap-2 text-xs text-ink-sub cursor-pointer">
                    <input type="checkbox" className="checkbox" checked={members.has(u.id)} onChange={() => toggleMember(g, u)} />@
                    {u.username}
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </section>

      <section className="space-y-4 min-w-0">
        <h2 className="text-base font-semibold text-ink">Team Drives</h2>
        <form onSubmit={createDrive} className="flex flex-wrap gap-2">
          <input
            required
            aria-label="Drive name"
            placeholder="Drive name"
            value={drive.name}
            onChange={(e) => setDrive({ ...drive, name: e.target.value })}
            className="input flex-1 !w-auto min-w-[140px]"
          />
          <input
            aria-label="Drive description"
            placeholder="Description (optional)"
            value={drive.description}
            onChange={(e) => setDrive({ ...drive, description: e.target.value })}
            className="input flex-1 !w-auto min-w-[140px]"
          />
          <label className="flex items-center gap-2 text-xs text-ink-sub">
            <input
              type="number"
              min={1}
              required
              aria-label="Quota in GiB"
              value={drive.quota}
              onChange={(e) => setDrive({ ...drive, quota: e.target.value })}
              className="input !w-20"
            />
            GiB
          </label>
          <button type="submit" className="btn-primary !h-[38px]">
            <Plus className="w-4 h-4" />
            Create Drive
          </button>
        </form>
        <DataTable
          label="Team Drives"
          rows={data.teamDrives}
          rowKey={(td) => td.id}
          empty="No Team Drives yet."
          columns={[
            { key: 'name', header: 'Name', minWidth: 120, cell: (td) => <span className="name-cap font-medium text-ink" title={td.name}>{td.name}</span> },
            {
              key: 'usage',
              header: 'Used / Quota',
              width: 160,
              cell: (td) => `${formatBytes(td.used_bytes)} / ${formatBytes(td.quota_bytes)}`,
            },
            { key: 'members', header: 'Members', width: 100, drop: 1, cell: (td) => td.member_count },
            {
              key: 'action',
              header: 'Action',
              width: 80,
              cell: (td) => (
                <button type="button" onClick={() => deleteDrive(td)} className="icon-btn-danger" title="Delete Team Drive" aria-label={`Delete Team Drive ${td.name}`}>
                  <Trash2 className="w-4 h-4" />
                </button>
              ),
            },
          ]}
        />
      </section>
    </div>
  );
};

// --- Network policy ----------------------------------------------------------

const splitCidrs = (raw: string) =>
  raw
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return parts.reduce((acc, p) => acc * 256 + p, 0);
}

/** null when either side is not IPv4; the server remains the authority. */
function cidrContains(cidr: string, ip: string): boolean | null {
  const [base, bitsRaw = '32'] = cidr.split('/');
  const a = ipv4ToInt(base);
  const b = ipv4ToInt(ip);
  if (a === null || b === null) return null;
  const size = 2 ** (32 - Number(bitsRaw));
  return Math.floor(a / size) === Math.floor(b / size);
}

function cidrSize(cidr: string): string {
  const [base, bits = '32'] = cidr.split('/');
  return ipv4ToInt(base) === null ? 'IPv6 range' : (2 ** (32 - Number(bits))).toLocaleString();
}

const NetworkTab: React.FC<{ data: AdminData; clientIp: string; mutate: Mutate }> = ({ data, clientIp, mutate }) => {
  const { confirm } = useFeedback();
  const { settings, baselineCidrs } = data;
  const cidrs = useMemo(() => splitCidrs(settings.allowed_cidrs), [settings.allowed_cidrs]);
  const baseline = splitCidrs(baselineCidrs);
  const suggestions = baseline.filter((c) => !cidrs.includes(c));
  const [newCidr, setNewCidr] = useState('');
  const [policy, setPolicy] = useState({ maxUpload: '', quota: '', trash: '', versions: '', conflict: 'auto_rename' as ConflictPolicy });

  useEffect(() => {
    setPolicy({
      maxUpload: String(Math.max(1, Math.round(settings.max_upload_size_bytes / GIB))),
      quota: String(Math.max(1, Math.round(settings.default_user_quota_bytes / GIB))),
      trash: String(settings.trash_retention_days),
      versions: String(settings.max_file_versions),
      conflict: settings.default_conflict_policy,
    });
  }, [settings]);

  const save = (success: string, patch: Partial<RuntimeSettings>) =>
    mutate(success, () =>
      apiFetch('/api/v1/admin/settings', { method: 'PUT', body: JSON.stringify({ ...settings, ...patch }) })
    );

  const add = async (cidr: string) => {
    if (await save(`${cidr} is now allowed`, { allowed_cidrs: [...cidrs, cidr].join(',') })) setNewCidr('');
  };

  const remove = async (cidr: string) => {
    const ok = await confirm({
      title: 'Remove this subnet?',
      body: (
        <>
          Everyone connecting from <code className="text-xs text-ink">{cidr}</code> is blocked immediately, including open
          sessions and running transfers, unless another allowed range covers them.
        </>
      ),
      confirmLabel: 'Remove Subnet',
      danger: true,
    });
    if (ok) await save(`${cidr} removed`, { allowed_cidrs: cidrs.filter((c) => c !== cidr).join(',') });
  };

  const savePolicy = async () => {
    const versions = Number(policy.versions);
    if (
      versions < settings.max_file_versions &&
      !(await confirm({
        title: `Keep only ${plural(versions, 'old version')} per file?`,
        body: `It is ${settings.max_file_versions} now. Older versions over the new limit are permanently deleted within 15 minutes, for every file.`,
        confirmLabel: 'Lower the Limit',
        danger: true,
      }))
    )
      return;
    await save('Storage policy saved', {
      max_upload_size_bytes: Number(policy.maxUpload) * GIB,
      default_user_quota_bytes: Number(policy.quota) * GIB,
      trash_retention_days: Number(policy.trash),
      max_file_versions: versions,
      default_conflict_policy: policy.conflict,
    });
  };

  return (
    <div className="space-y-6">
      <section>
        <p className="mb-4 max-w-3xl text-sm text-ink-sub">
          Only these ranges can reach HERMES. They must sit inside the limit set when the server was deployed:{' '}
          <code className="text-xs text-ink">{baseline.join(', ')}</code>. To widen that limit, change{' '}
          <code className="text-xs text-ink">ALLOWED_CIDRS</code> and redeploy.
        </p>
        <form
          className="mb-4 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void add(newCidr.trim());
          }}
        >
          <input
            required
            aria-label="CIDR range"
            value={newCidr}
            onChange={(e) => setNewCidr(e.target.value)}
            placeholder="172.16.1.0/24"
            spellCheck={false}
            className="input !w-[220px] font-mono"
          />
          <button type="submit" className="btn-primary !h-[38px]">
            <Plus className="w-4 h-4" />
            Allow Subnet
          </button>
          {suggestions.map((c) => (
            <button key={c} type="button" onClick={() => add(c)} className="btn-secondary btn-sm font-mono">
              <Plus className="w-3 h-3" />
              {c}
            </button>
          ))}
        </form>
        <DataTable
          label="Allowed subnets"
          rows={cidrs}
          rowKey={(c) => c}
          columns={[
            { key: 'cidr', header: 'CIDR Range', minWidth: 180, cell: (c) => <code className="text-sm text-ink">{c}</code> },
            { key: 'size', header: 'Addresses', width: 160, drop: 1, cell: (c) => cidrSize(c) },
            {
              key: 'status',
              header: 'Status',
              width: 240,
              drop: 2,
              cell: (c) => (
                <>
                  <Pill tone="ok">Active</Pill>
                  {cidrContains(c, clientIp) && <Pill tone="brand">You are here</Pill>}
                </>
              ),
            },
            {
              key: 'actions',
              header: 'Actions',
              width: 120,
              cell: (c) => (
                <button
                  type="button"
                  disabled={cidrs.length === 1}
                  title={cidrs.length === 1 ? 'At least one subnet must stay allowed' : undefined}
                  onClick={() => remove(c)}
                  className="btn btn-sm text-danger hover:bg-danger/[0.12]"
                >
                  Remove
                </button>
              ),
            },
          ]}
        />
      </section>

      <form
        className="card p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void savePolicy();
        }}
      >
        <h2 className="mb-4 text-base font-semibold text-ink">Storage Policy</h2>
        <div className="grid sm:grid-cols-2 xl:grid-cols-5 gap-4">
          <label className="block">
            <span className="field-label">Largest single file (GiB)</span>
            <input type="number" min={1} required value={policy.maxUpload} onChange={(e) => setPolicy({ ...policy, maxUpload: e.target.value })} className="input" />
          </label>
          <label className="block">
            <span className="field-label">Quota for new users (GiB)</span>
            <input type="number" min={1} required value={policy.quota} onChange={(e) => setPolicy({ ...policy, quota: e.target.value })} className="input" />
          </label>
          <label className="block">
            <span className="field-label">Keep Trash for (days)</span>
            <input type="number" min={1} max={3650} required value={policy.trash} onChange={(e) => setPolicy({ ...policy, trash: e.target.value })} className="input" />
          </label>
          <label className="block">
            <span className="field-label">Old versions kept per file</span>
            <input type="number" min={1} max={100} required value={policy.versions} onChange={(e) => setPolicy({ ...policy, versions: e.target.value })} className="input" />
          </label>
          <div>
            <span className="field-label">Duplicate filenames</span>
            <CustomSelect
              value={policy.conflict}
              onChange={(v) => setPolicy({ ...policy, conflict: v as ConflictPolicy })}
              ariaLabel="Duplicate filenames"
              minMenuWidth={260}
              options={[
                { value: 'auto_rename', label: 'Auto-Rename', description: 'Keeps both, adds (1), (2)…' },
                { value: 'overwrite', label: 'New Version', description: 'Replaces, keeps the old one in history' },
                { value: 'reject', label: 'Skip', description: 'Leaves the existing file untouched' },
              ]}
            />
          </div>
        </div>
        <div className="mt-5 flex justify-end">
          <button type="submit" className="btn-primary">
            Save Storage Policy
          </button>
        </div>
      </form>
    </div>
  );
};
