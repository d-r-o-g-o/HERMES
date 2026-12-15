import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Download } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { ConflictPolicy, SessionEntry, User } from '../types';
import { formatDateTime, formatRelative } from '../utils/format';
import { DEFAULT_LINK_HOURS, type Prefs } from '../utils/prefs';
import { CustomSelect } from './CustomSelect';
import { DataTable } from './DataTable';
import { useFeedback } from './Feedback';
import { PasswordInput } from './PasswordInput';
import { Alert, Avatar, PageHeader, Pill, Spinner } from './ui';

const MIN_PASSWORD = 10;

/** Rough guide only: length counts most, variety a little. The server enforces the real minimum. */
function passwordStrength(pw: string): { score: number; label: string; color: string } {
  if (pw.length < MIN_PASSWORD) return { score: 1, label: `Too short, ${MIN_PASSWORD} characters minimum`, color: 'bg-danger' };
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(pw)).length;
  if (new Set(pw).size < 6) return { score: 1, label: 'Too repetitive', color: 'bg-danger' };
  const points = classes + (pw.length >= 14 ? 1 : 0) + (pw.length >= 18 ? 2 : 0);
  if (points >= 5) return { score: 4, label: 'Strong', color: 'bg-ok' };
  if (points >= 3) return { score: 3, label: 'Good', color: 'bg-brand-hover' };
  return { score: 2, label: 'Weak, make it longer', color: 'bg-warn' };
}

function describeAgent(ua: string): string {
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
    ? 'Opera'
    : /Firefox\//.test(ua)
    ? 'Firefox'
    : /Chrome\//.test(ua)
    ? 'Chrome'
    : /Safari\//.test(ua)
    ? 'Safari'
    : '';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
    ? 'iOS'
    : /Mac OS X/.test(ua)
    ? 'macOS'
    : /Linux/.test(ua)
    ? 'Linux'
    : '';
  return [browser, os].filter(Boolean).join(' on ') || ua.slice(0, 40) || 'Unknown device';
}

const Section: React.FC<{ title: string; description?: string; children: React.ReactNode }> = ({
  title,
  description,
  children,
}) => (
  <section className="card p-5">
    <h2 className="text-base font-semibold text-ink">{title}</h2>
    {description && <p className="mt-0.5 text-xs text-ink-sub">{description}</p>}
    <div className="mt-4">{children}</div>
  </section>
);

export const SettingsView: React.FC<{
  user: User;
  avatarUrl: string | null;
  prefs: Prefs;
  serverPolicy: ConflictPolicy;
  onPrefs: (prefs: Prefs) => void;
  onAvatarChanged: () => void;
  refreshSession: () => Promise<void>;
}> = ({ user, avatarUrl, prefs, serverPolicy, onPrefs, onAvatarChanged, refreshSession }) => {
  const { toast, confirm } = useFeedback();
  const fileInput = useRef<HTMLInputElement>(null);

  const [name, setName] = useState(user.display_name);
  const [bio, setBio] = useState(user.bio || '');
  const [savingProfile, setSavingProfile] = useState(false);

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [savingPw, setSavingPw] = useState(false);
  const [pwError, setPwError] = useState('');

  const [sessions, setSessions] = useState<SessionEntry[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sessionError, setSessionError] = useState('');

  const loadSessions = useCallback(async () => {
    try {
      const res = await apiFetch<{ sessions: SessionEntry[] }>('/api/v1/auth/sessions');
      setSessions(res.sessions || []);
      setSessionError('');
    } catch (err) {
      setSessionError(err instanceof ApiError ? err.message : 'Failed to load sessions');
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await apiFetch('/api/v1/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ display_name: name.trim(), bio }),
      });
      await refreshSession();
      toast('Profile updated');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to update profile');
    } finally {
      setSavingProfile(false);
    }
  };

  const uploadAvatar = async (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      return toast('Avatar must be PNG, JPEG, WEBP or GIF');
    }
    if (file.size > 2 * 1024 * 1024) return toast('Avatar must be under 2 MB');
    try {
      await apiFetch('/api/v1/auth/avatar', { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
      await refreshSession();
      onAvatarChanged();
      toast('Profile picture updated');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to upload picture');
    }
  };

  const removeAvatar = async () => {
    try {
      await apiFetch('/api/v1/auth/avatar', { method: 'DELETE' });
      await refreshSession();
      onAvatarChanged();
      toast('Profile picture removed');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to remove picture');
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError('');
    if (next !== again) return setPwError('New password and confirmation do not match');
    setSavingPw(true);
    try {
      await apiFetch('/api/v1/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ current_password: current, new_password: next }),
      });
      setCurrent('');
      setNext('');
      setAgain('');
      toast('Password updated. Other sessions were signed out.');
      await loadSessions();
    } catch (err) {
      setPwError(err instanceof ApiError ? err.message : 'Failed to update password');
    } finally {
      setSavingPw(false);
    }
  };

  const revokeSession = async (s: SessionEntry) => {
    if (
      !(await confirm({
        title: 'Revoke this session?',
        body: (
          <>
            <strong className="text-ink">{describeAgent(s.user_agent)}</strong> at{' '}
            <code className="text-xs">{s.ip_address}</code> will be signed out immediately.
          </>
        ),
        confirmLabel: 'Revoke Session',
        danger: true,
      }))
    )
      return;
    try {
      await apiFetch(`/api/v1/auth/sessions/${s.id}`, { method: 'DELETE' });
      toast('Session revoked');
      await loadSessions();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to revoke session');
    }
  };

  const strength = passwordStrength(next);

  return (
    <div className="max-w-[820px] mx-auto p-4 md:p-6">
      <PageHeader title="Account & Security Settings" />
      <div className="space-y-6">
        <Section title="Profile & Identity">
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => {
              void uploadAvatar(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <div className="mb-5 flex flex-wrap items-center gap-4">
            <Avatar name={user.display_name || user.username} src={avatarUrl} size={64} />
            <div>
              <div className="flex gap-2">
                <button type="button" onClick={() => fileInput.current?.click()} className="btn-secondary btn-sm">
                  <Camera className="w-3.5 h-3.5" />
                  Upload Picture
                </button>
                {user.has_avatar && (
                  <button type="button" onClick={removeAvatar} className="btn-secondary btn-sm">
                    Remove
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-2xs text-ink-mute">PNG, JPG, WEBP or GIF, up to 2 MB</p>
            </div>
          </div>
          <form onSubmit={saveProfile} className="grid sm:grid-cols-2 gap-4">
            <label className="block">
              <span className="field-label">Display Name</span>
              <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} className="input" />
            </label>
            <div>
              <span className="field-label">Username</span>
              <div className="h-[38px] flex items-center gap-2.5 text-sm text-ink-sub">
                @{user.username}
                <Pill tone={user.role === 'admin' ? 'brand' : 'neutral'}>{user.role === 'admin' ? 'Admin' : 'Member'}</Pill>
              </div>
            </div>
            <label className="block sm:col-span-2">
              <span className="field-label">Bio</span>
              <textarea rows={3} maxLength={500} value={bio} onChange={(e) => setBio(e.target.value)} className="input resize-none" />
            </label>
            <div className="sm:col-span-2 flex justify-end">
              <button type="submit" disabled={savingProfile || !name.trim()} className="btn-primary">
                {savingProfile && <Spinner />}
                Save Changes
              </button>
            </div>
          </form>
        </Section>

        <Section title="Password" description="Changing it signs out your other browser sessions.">
          <form onSubmit={changePassword} className="grid sm:grid-cols-2 gap-4">
            <label className="block sm:col-span-2 sm:max-w-[calc(50%-8px)]">
              <span className="field-label">Current Password</span>
              <PasswordInput required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            </label>
            <div>
              <label className="block">
                <span className="field-label">New Password</span>
                <PasswordInput
                  required
                  minLength={MIN_PASSWORD}
                  autoComplete="new-password"
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                />
              </label>
              {next && (
                <div className="mt-2" role="status">
                  <div className="flex gap-1">
                    {[1, 2, 3, 4].map((i) => (
                      <span key={i} className={`h-1 flex-1 rounded-full ${i <= strength.score ? strength.color : 'bg-line'}`} />
                    ))}
                  </div>
                  <p className="mt-1 text-2xs text-ink-sub">{strength.label}</p>
                </div>
              )}
            </div>
            <label className="block">
              <span className="field-label">Confirm Password</span>
              <PasswordInput
                required
                autoComplete="new-password"
                aria-invalid={again && again !== next ? true : undefined}
                value={again}
                onChange={(e) => setAgain(e.target.value)}
              />
            </label>
            {pwError && <Alert className="sm:col-span-2">{pwError}</Alert>}
            <div className="sm:col-span-2 flex justify-end">
              <button type="submit" disabled={savingPw} className="btn-primary">
                {savingPw && <Spinner />}
                Update Password
              </button>
            </div>
          </form>
        </Section>

        <Section title="Transfer Preferences & Certificates" description="Transfer defaults are remembered in this browser only.">
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <span className="field-label">Default Duplicate Handling</span>
              <CustomSelect
                value={prefs.conflictPolicy || serverPolicy}
                onChange={(v) => onPrefs({ ...prefs, conflictPolicy: v as ConflictPolicy })}
                ariaLabel="Default duplicate handling"
                options={[
                  { value: 'auto_rename', label: 'Auto-Rename', description: 'Keeps both, adds (1), (2)…' },
                  { value: 'overwrite', label: 'New Version', description: 'Replaces, keeps the old one in history' },
                  { value: 'reject', label: 'Skip', description: 'Leaves the existing file untouched' },
                ]}
              />
            </div>
            <div>
              <span className="field-label">Default Internal Link Expiry</span>
              <CustomSelect
                value={String(prefs.linkExpiryHours ?? DEFAULT_LINK_HOURS)}
                onChange={(v) => onPrefs({ ...prefs, linkExpiryHours: Number(v) })}
                ariaLabel="Default internal link expiry"
                options={[
                  { value: '0', label: 'Never' },
                  { value: '24', label: '1 day' },
                  { value: '168', label: '7 days' },
                  { value: '720', label: '30 days' },
                ]}
              />
            </div>
          </div>
          <div className="mt-5 pt-5 border-t border-line flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-md text-xs text-ink-sub">
              Install the Root CA once per device so your browser can verify this server and stops showing security warnings.
            </p>
            <a href="/ca.crt" className="btn-secondary">
              <Download className="w-4 h-4" />
              Download Root CA Certificate
            </a>
          </div>
        </Section>

        <section>
          <h2 className="mb-3 text-base font-semibold text-ink">Active Sessions</h2>
          {sessionError ? (
            <Alert>{sessionError}</Alert>
          ) : (
            <DataTable
              label="Active sessions"
              loading={loadingSessions}
              rows={sessions}
              rowKey={(s) => s.id}
              columns={[
                {
                  key: 'device',
                  header: 'Device / Browser',
                  minWidth: 160,
                  cell: (s) => (
                    <span className="font-medium text-ink" title={s.user_agent}>
                      {describeAgent(s.user_agent)}
                    </span>
                  ),
                },
                { key: 'ip', header: 'Internal IP Address', width: 180, drop: 2, cell: (s) => <code className="text-xs">{s.ip_address}</code> },
                {
                  key: 'seen',
                  header: 'Last Active',
                  width: 130,
                  drop: 1,
                  cell: (s) => <span title={formatDateTime(s.last_seen_at)}>{formatRelative(s.last_seen_at)}</span>,
                },
                {
                  key: 'status',
                  header: 'Status',
                  width: 150,
                  drop: 3,
                  cell: (s) => (s.is_current ? <Pill tone="brand">Current Session</Pill> : <Pill tone="ok">Signed In</Pill>),
                },
                {
                  key: 'action',
                  header: 'Action',
                  width: 140,
                  cell: (s) =>
                    s.is_current ? (
                      '—'
                    ) : (
                      <button type="button" onClick={() => revokeSession(s)} className="btn btn-sm text-danger hover:bg-danger/[0.12]">
                        Revoke Session
                      </button>
                    ),
                },
              ]}
            />
          )}
        </section>
      </div>
    </div>
  );
};
