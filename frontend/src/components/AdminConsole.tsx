import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Users,
  HardDrive,
  ScrollText,
  RefreshCw,
  UserPlus,
  FolderKanban,
  Trash2,
  KeyRound,
} from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type {
  AdminGroup,
  AdminOverview,
  AdminUser,
  AuditLogItem,
  RuntimeSettings,
  TeamDrive,
} from '../types';
import { formatBytes, formatDateTime } from '../utils/format';
import { PasswordInput } from './PasswordInput';
import { CustomSelect } from './CustomSelect';

interface AdminConsoleProps {
  onTeamDrivesChanged: () => void;
}

export const AdminConsole: React.FC<AdminConsoleProps> = ({ onTeamDrivesChanged }) => {
  const [tab, setTab] = useState<'overview' | 'users' | 'groups' | 'security'>('overview');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [groups, setGroups] = useState<AdminGroup[]>([]);
  const [teamDrives, setTeamDrives] = useState<TeamDrive[]>([]);
  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [baselineCidrs, setBaselineCidrs] = useState('');
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [banner, setBanner] = useState('');
  const [error, setError] = useState('');

  // Create User state
  const [uUsername, setUUsername] = useState('');
  const [uEmail, setUEmail] = useState('');
  const [uDisplay, setUDisplay] = useState('');
  const [uTempPw, setUTempPw] = useState('');
  const [uRole, setURole] = useState<'member' | 'admin'>('member');
  const [uQuotaGB, setUQuotaGB] = useState('50');
  const [resetTargetUser, setResetTargetUser] = useState<AdminUser | null>(null);
  const [resetTempPw, setResetTempPw] = useState('');

  // Create Group / Team Drive state
  const [gName, setGName] = useState('');
  const [gDesc, setGDesc] = useState('');
  const [tdName, setTdName] = useState('');
  const [tdDesc, setTdDesc] = useState('');
  const [tdQuotaGB, setTdQuotaGB] = useState('100');

  // Settings form state
  const [sCidrs, setSCidrs] = useState('');
  const [sMaxUploadGB, setSMaxUploadGB] = useState('50');
  const [sDefaultQuotaGB, setSDefaultQuotaGB] = useState('50');
  const [sTrashDays, setSTrashDays] = useState('30');
  const [sPolicy, setSPolicy] = useState<'auto_rename' | 'overwrite' | 'reject'>('auto_rename');

  const loadAll = async () => {
    setError('');
    try {
      const [ov, us, gr, td, st, al] = await Promise.all([
        apiFetch<AdminOverview>('/api/v1/admin/overview'),
        apiFetch<{ users: AdminUser[] }>('/api/v1/admin/users'),
        apiFetch<{ groups: AdminGroup[] }>('/api/v1/admin/groups'),
        apiFetch<{ team_drives: TeamDrive[] }>('/api/v1/team-drives'),
        apiFetch<{ baseline_allowed_cidrs: string; settings: RuntimeSettings }>('/api/v1/admin/settings'),
        apiFetch<{ logs: AuditLogItem[] }>(
          `/api/v1/admin/audit-logs?limit=80&q=${encodeURIComponent(auditSearch)}`
        ),
      ]);
      setOverview(ov);
      setUsers(us.users || []);
      setGroups(gr.groups || []);
      setTeamDrives(td.team_drives || []);
      setSettings(st.settings);
      setBaselineCidrs(st.baseline_allowed_cidrs);
      setAuditLogs(al.logs || []);

      setSCidrs(st.settings.allowed_cidrs);
      setSMaxUploadGB(String(Math.max(1, Math.round(st.settings.max_upload_size_bytes / 1073741824))));
      setSDefaultQuotaGB(String(Math.max(1, Math.round(st.settings.default_user_quota_bytes / 1073741824))));
      setSTrashDays(String(st.settings.trash_retention_days));
      setSPolicy(st.settings.default_conflict_policy);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load admin console');
    }
  };

  useEffect(() => {
    void loadAll();
  }, [auditSearch]);

  const notify = (msg: string) => {
    setBanner(msg);
    setTimeout(() => setBanner(''), 3500);
  };

  const handleRunGC = async () => {
    const res = await apiFetch<{ stats: any }>('/api/v1/admin/maintenance/gc', { method: 'POST' });
    notify(
      `GC complete: ${res.stats.expired_uploads_cleaned} stale uploads, ${res.stats.orphan_blobs_deleted} orphan blobs (${formatBytes(res.stats.bytes_reclaimed)} reclaimed)`
    );
    await loadAll();
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/v1/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: uUsername,
          email: uEmail,
          display_name: uDisplay || uUsername,
          temporary_password: uTempPw,
          role: uRole,
          quota_bytes: Number(uQuotaGB) * 1073741824,
          must_change_password: true,
        }),
      });
      setUUsername('');
      setUEmail('');
      setUDisplay('');
      setUTempPw('');
      notify('Internal user account created.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create user');
    }
  };

  const handleToggleUserActive = async (u: AdminUser) => {
    try {
      await apiFetch(`/api/v1/admin/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !u.is_active }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update user');
    }
  };

  const handleResetUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTargetUser || !resetTempPw) return;
    try {
      await apiFetch(`/api/v1/admin/users/${resetTargetUser.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ temporary_password: resetTempPw, must_change_password: true }),
      });
      notify(`Reset password for @${resetTargetUser.username}`);
      setResetTargetUser(null);
      setResetTempPw('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reset password');
    }
  };

  const handleUpdateUserQuota = async (u: AdminUser) => {
    const currGB = Math.round(u.quota_bytes / 1073741824);
    const next = window.prompt(`Storage quota in GiB for @${u.username}:`, String(currGB));
    if (next === null) return;
    const gb = Number(next);
    if (Number.isNaN(gb) || gb < 0) return;
    await apiFetch(`/api/v1/admin/users/${u.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ quota_bytes: Math.round(gb * 1073741824) }),
    });
    await loadAll();
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/admin/groups', {
        method: 'POST',
        body: JSON.stringify({ name: gName, description: gDesc }),
      });
      setGName('');
      setGDesc('');
      notify('Group created.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create group');
    }
  };

  const handleToggleGroupMember = async (group: AdminGroup, userId: string) => {
    const existing = new Set(group.members.map((m) => m.user_id));
    if (existing.has(userId)) existing.delete(userId);
    else existing.add(userId);

    await apiFetch(`/api/v1/admin/groups/${group.id}/members`, {
      method: 'PUT',
      body: JSON.stringify({ user_ids: Array.from(existing) }),
    });
    await loadAll();
  };

  const handleCreateTeamDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/team-drives', {
        method: 'POST',
        body: JSON.stringify({
          name: tdName,
          description: tdDesc,
          quota_bytes: Number(tdQuotaGB) * 1073741824,
        }),
      });
      setTdName('');
      setTdDesc('');
      notify('Team Drive created.');
      onTeamDrivesChanged();
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create Team Drive');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/v1/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          allowed_cidrs: sCidrs,
          max_upload_size_bytes: Number(sMaxUploadGB) * 1073741824,
          default_user_quota_bytes: Number(sDefaultQuotaGB) * 1073741824,
          trash_retention_days: Number(sTrashDays),
          default_conflict_policy: sPolicy,
        }),
      });
      notify('Network & storage security policies updated live.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update settings');
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-white">Administrator Control Panel</h2>
          <p className="text-xs text-slate-400">
            Manage internal accounts, quotas, groups, Team Drives, subnet policy, and security audit trails.
          </p>
        </div>
        <button
          onClick={() => void loadAll()}
          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {banner && (
        <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-700 text-emerald-200 text-xs">
          {banner}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-200 text-xs">{error}</div>
      )}

      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3 text-xs font-medium">
        {[
          { id: 'overview', label: 'Storage & Overview', icon: HardDrive },
          { id: 'users', label: `Users & Quotas (${users.length})`, icon: Users },
          { id: 'groups', label: `Groups & Team Drives`, icon: FolderKanban },
          { id: 'security', label: 'Network Policy & Audit Logs', icon: ShieldCheck },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id as any)}
              className={`px-3.5 py-2 rounded-xl inline-flex items-center gap-2 ${
                tab === t.id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {tab === 'overview' && overview && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
              <div className="text-xs text-slate-400">Mounted Volume Free</div>
              <div className="font-display text-xl font-semibold text-white mt-1 tabular-nums">
                {formatBytes(overview.storage.disk_available_bytes)}
              </div>
              <div className="text-[12px] text-slate-500 mt-1 tabular-nums">
                of {formatBytes(overview.storage.disk_total_bytes)} total disk/NAS
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
              <div className="text-xs text-slate-400">Physical Deduplicated Blobs</div>
              <div className="font-display text-xl font-semibold text-indigo-400 mt-1 tabular-nums">
                {formatBytes(overview.storage.physical_blob_bytes)}
              </div>
              <div className="text-[12px] text-slate-500 mt-1 tabular-nums">
                Logical user usage: {formatBytes(overview.storage.logical_used_bytes)}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
              <div className="text-xs text-slate-400">Internal Accounts</div>
              <div className="font-display text-xl font-semibold text-white mt-1 tabular-nums">
                {overview.users.active} / {overview.users.total}
              </div>
              <div className="text-[12px] text-slate-500 mt-1 tabular-nums">
                {overview.counts.groups} groups • {overview.counts.team_drives} Team Drives
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
              <div className="text-xs text-slate-400">Active Files & Transfers</div>
              <div className="font-display text-xl font-semibold text-emerald-400 mt-1 tabular-nums">
                {overview.counts.active_files}
              </div>
              <div className="text-[12px] text-slate-500 mt-1 tabular-nums">
                {overview.counts.active_uploads} live uploads • {overview.counts.trashed_items} in Trash
              </div>
            </div>
          </div>

          <div className="p-5 rounded-xl bg-slate-900 border border-slate-800 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-white">Storage Garbage Collector</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Automatically runs every 15 minutes to reap expired staging chunks, expired Trash items, and unreferenced blobs.
              </p>
            </div>
            <button
              onClick={handleRunGC}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-indigo-600 text-xs font-medium text-white transition"
            >
              Run Storage Cleanup Now
            </button>
          </div>
        </div>
      )}

      {tab === 'users' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateUser}
            className="p-5 rounded-xl bg-slate-900 border border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end text-xs"
          >
            <div>
              <label className="block text-slate-400 mb-1">Username</label>
              <input
                required
                value={uUsername}
                onChange={(e) => setUUsername(e.target.value)}
                placeholder="alice"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Email</label>
              <input
                type="email"
                required
                value={uEmail}
                onChange={(e) => setUEmail(e.target.value)}
                placeholder="alice@internal.lan"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Display Name</label>
              <input
                value={uDisplay}
                onChange={(e) => setUDisplay(e.target.value)}
                placeholder="Alice Sharma"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Temp Password</label>
              <PasswordInput
                required
                minLength={8}
                value={uTempPw}
                onChange={(e) => setUTempPw(e.target.value)}
                placeholder="Min 8 chars"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
              />
            </div>
            <div className="flex gap-2">
              <div className="w-1/2">
                <label className="block text-slate-400 mb-1">Quota (GiB)</label>
                <input
                  type="number"
                  min={1}
                  value={uQuotaGB}
                  onChange={(e) => setUQuotaGB(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800"
                />
              </div>
              <div className="w-1/2">
                <label className="block text-slate-400 mb-1">Role</label>
                <CustomSelect
                  value={uRole}
                  onChange={(val) => setURole(val as any)}
                  buttonClassName="rounded-lg px-2.5"
                  minMenuWidth={200}
                  options={[
                    {
                      value: 'member',
                      label: 'Member',
                      description: 'Standard internal drive user',
                    },
                    {
                      value: 'admin',
                      label: 'Admin',
                      description: 'Full user, security & quota control',
                    },
                  ]}
                />
              </div>
            </div>
            <button
              type="submit"
              className="py-2 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium inline-flex items-center justify-center gap-1.5"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Create User</span>
            </button>
          </form>

          <div className="rounded-xl border border-slate-800 bg-slate-900 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Quota Usage</th>
                  <th className="px-4 py-3">Last Login</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-white">{u.display_name}</div>
                      <div className="text-[12px] text-slate-500">
                        @{u.username} • {u.email}
                      </div>
                    </td>
                    <td className="px-4 py-3 capitalize text-slate-300">{u.role}</td>
                    <td className="px-4 py-3">
                      <button
                        onClick={() => handleUpdateUserQuota(u)}
                        className="text-indigo-300 hover:underline"
                        title="Click to edit storage quota"
                      >
                        {formatBytes(u.used_bytes)} / {formatBytes(u.quota_bytes)}
                      </button>
                    </td>
                    <td className="px-4 py-3 text-slate-400">
                      {u.last_login_at ? `${formatDateTime(u.last_login_at)} (${u.last_login_ip || ''})` : 'Never'}
                    </td>
                    <td className="px-4 py-3">
                      {u.is_active ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-300">Active</span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-rose-950 text-rose-300">Disabled</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right space-x-1.5">
                      <button
                        onClick={() => {
                          setResetTargetUser(u);
                          setResetTempPw('');
                        }}
                        className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1"
                      >
                        <KeyRound className="w-3 h-3" />
                        <span>Reset PW</span>
                      </button>
                      <button
                        onClick={() => handleToggleUserActive(u)}
                        className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                      >
                        {u.is_active ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'groups' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Groups Panel */}
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-white">Internal Groups</h3>
            <form onSubmit={handleCreateGroup} className="p-4 rounded-xl bg-slate-900 border border-slate-800 flex gap-2 text-xs">
              <input
                required
                value={gName}
                onChange={(e) => setGName(e.target.value)}
                placeholder="Group name (e.g. RedTeam)"
                className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
              />
              <input
                value={gDesc}
                onChange={(e) => setGDesc(e.target.value)}
                placeholder="Description"
                className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
              />
              <button type="submit" className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium">
                Add
              </button>
            </form>

            <div className="space-y-3">
              {groups.map((g) => {
                const memberSet = new Set(g.members.map((m) => m.user_id));
                return (
                  <div key={g.id} className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-semibold text-white">{g.name}</div>
                        <div className="text-slate-500">{g.description || 'No description'}</div>
                      </div>
                      <button
                        onClick={async () => {
                          await apiFetch(`/api/v1/admin/groups/${g.id}`, { method: 'DELETE' });
                          await loadAll();
                        }}
                        className="p-1.5 rounded hover:bg-rose-950/60 text-slate-400 hover:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {users.map((u) => {
                        const active = memberSet.has(u.id);
                        return (
                          <button
                            key={u.id}
                            onClick={() => handleToggleGroupMember(g, u.id)}
                            className={`px-2.5 py-1 rounded-full border text-[12px] transition ${
                              active
                                ? 'bg-indigo-600/30 border-indigo-500 text-indigo-200'
                                : 'bg-slate-950 border-slate-800 text-slate-500 hover:text-slate-300'
                            }`}
                          >
                            {active ? '✓ ' : '+ '}@{u.username}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Team Drives Panel */}
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-white">Organization Team Drives</h3>
            <form onSubmit={handleCreateTeamDrive} className="p-4 rounded-xl bg-slate-900 border border-slate-800 flex flex-wrap gap-2 text-xs">
              <input
                required
                value={tdName}
                onChange={(e) => setTdName(e.target.value)}
                placeholder="Drive name (e.g. Engineering Releases)"
                className="flex-1 min-w-[160px] px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
              />
              <input
                value={tdDesc}
                onChange={(e) => setTdDesc(e.target.value)}
                placeholder="Description"
                className="flex-1 min-w-[140px] px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
              />
              <input
                type="number"
                min={1}
                value={tdQuotaGB}
                onChange={(e) => setTdQuotaGB(e.target.value)}
                className="w-20 px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800"
                title="Quota GiB"
              />
              <button type="submit" className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium">
                Create
              </button>
            </form>

            <div className="space-y-3">
              {teamDrives.map((td) => (
                <div key={td.id} className="p-4 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-semibold text-white">{td.name}</div>
                    <div className="text-slate-400 mt-0.5">
                      {formatBytes(td.used_bytes)} / {formatBytes(td.quota_bytes)} • {td.member_count} member entries
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      if (!window.confirm(`Permanently delete Team Drive "${td.name}" and all files inside it?`)) return;
                      await apiFetch(`/api/v1/team-drives/${td.id}`, { method: 'DELETE' });
                      onTeamDrivesChanged();
                      await loadAll();
                    }}
                    className="p-1.5 rounded hover:bg-rose-950/60 text-slate-400 hover:text-rose-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'security' && settings && (
        <div className="space-y-6">
          <form onSubmit={handleSaveSettings} className="p-5 rounded-xl bg-slate-900 border border-slate-800 space-y-4 text-xs">
            <h3 className="text-sm font-semibold text-white">Dynamic Internal Network & Storage Policy</h3>
            <p className="text-slate-400">
              Baseline server ceiling (<code className="text-indigo-300">{baselineCidrs}</code>) is enforced at Nginx + API startup. You may tighten allowed subnets below within that ceiling.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2">
                <label className="block text-slate-400 mb-1">Active Allowed Internal CIDRs</label>
                <input
                  required
                  value={sCidrs}
                  onChange={(e) => setSCidrs(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Max Single-File Upload Size (GiB)</label>
                <input
                  type="number"
                  min={1}
                  value={sMaxUploadGB}
                  onChange={(e) => setSMaxUploadGB(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Default New User Quota (GiB)</label>
                <input
                  type="number"
                  min={1}
                  value={sDefaultQuotaGB}
                  onChange={(e) => setSDefaultQuotaGB(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Trash Auto-Purge Retention (Days)</label>
                <input
                  type="number"
                  min={1}
                  value={sTrashDays}
                  onChange={(e) => setSTrashDays(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Default Duplicate Filename Policy</label>
                <CustomSelect
                  value={sPolicy}
                  onChange={(val) => setSPolicy(val as any)}
                  buttonClassName="rounded-lg"
                  minMenuWidth={260}
                  options={[
                    {
                      value: 'auto_rename',
                      label: 'Auto-Rename (file (1).ext)',
                      description: 'Keeps both files automatically without overwriting',
                    },
                    {
                      value: 'overwrite',
                      label: 'Save New Version (v1, v2...)',
                      description: 'Updates existing file and archives previous version',
                    },
                    {
                      value: 'reject',
                      label: 'Reject Duplicate',
                      description: 'Blocks uploads when a matching filename exists',
                    },
                  ]}
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
              >
                Save Security & Storage Policy
              </button>
            </div>
          </form>

          {/* Audit Logs */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <ScrollText className="w-4 h-4 text-indigo-400" />
                <span>Immutable Security & File Audit Trail</span>
              </h3>
              <input
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="Filter by username, filename, or IP..."
                className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs w-64"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-slate-400 border-b border-slate-800 sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5">Timestamp</th>
                    <th className="px-4 py-2.5">Actor</th>
                    <th className="px-4 py-2.5">Client IP</th>
                    <th className="px-4 py-2.5">Action</th>
                    <th className="px-4 py-2.5">Target</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {auditLogs.map((al) => (
                    <tr key={al.id}>
                      <td className="px-4 py-2.5 text-slate-400 whitespace-nowrap">
                        {formatDateTime(al.created_at)}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-200">
                        {al.actor_username || '—'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-400">{al.ip_address}</td>
                      <td className="px-4 py-2.5">
                        <span className="px-2 py-0.5 rounded bg-slate-800 font-mono text-[12px] text-indigo-300">
                          {al.action}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-300 truncate max-w-xs" title={al.target_name}>
                        {al.target_name}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      {resetTargetUser && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleResetUserPassword}
            className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4 text-xs"
          >
            <div>
              <h3 className="text-sm font-semibold text-white">
                Reset Password — @{resetTargetUser.username}
              </h3>
              <p className="text-slate-400 mt-0.5">
                User will be prompted to set a new personal password on next login.
              </p>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">New Temporary Password (min 8 chars)</label>
              <PasswordInput
                required
                autoFocus
                minLength={8}
                value={resetTempPw}
                onChange={(e) => setResetTempPw(e.target.value)}
                placeholder="Enter temporary password"
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setResetTargetUser(null);
                  setResetTempPw('');
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
              >
                Reset Password
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
