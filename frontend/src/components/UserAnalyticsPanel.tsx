import React, { useEffect, useMemo, useState } from 'react';
import { FolderSearch } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { AdminUser, AuditLogItem, UserAnalytics } from '../types';
import { auditLabel, auditNote } from '../utils/auditLabels';
import { fileKind, KIND_LABEL, type FileKind } from '../utils/fileKind';
import { dayStart, formatBytes, formatDateTime, formatRelative } from '../utils/format';
import { ActivityChart, bucketDays } from './ActivityChart';
import { CustomSelect } from './CustomSelect';
import { Alert, Segmented, Spinner } from './ui';

const RANGES = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
];

const FEED_PAGE = 20;
const FEED_FILTERS = [
  { value: '', label: 'All activity' },
  { value: 'file.uploaded,file.uploaded_direct,folder.created', label: 'Uploads and new folders' },
  { value: 'file.downloaded,folder.downloaded_zip', label: 'Downloads' },
  { value: 'node,trash,file.copied,file.version_restored', label: 'Changes and deletions' },
  { value: 'share,share_link,team_drive', label: 'Sharing' },
  { value: 'auth', label: 'Sign-ins and account' },
  { value: 'admin,report', label: 'Administration and reports' },
];

const n = (value: number) => value.toLocaleString();

const Tile: React.FC<{ label: string; value: string; note: string }> = ({ label, value, note }) => (
  <div className="card p-3.5">
    <div className="text-xs text-ink-sub">{label}</div>
    <div className="mt-1 text-xl font-semibold text-ink">{value}</div>
    <div className="mt-0.5 text-2xs text-ink-mute">{note}</div>
  </div>
);

const Fact: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-start justify-between gap-4 py-1.5 text-xs">
    <dt className="text-ink-mute shrink-0">{label}</dt>
    <dd className="min-w-0 text-right text-ink break-words">{children}</dd>
  </div>
);

/** What the user's files are made of, largest group first. One measure, so one colour. */
const FileTypes: React.FC<{ types: UserAnalytics['file_types'] }> = ({ types }) => {
  const rows = useMemo(() => {
    const byKind = new Map<FileKind, { files: number; bytes: number }>();
    for (const t of types) {
      const kind = fileKind(t.ext ? `x.${t.ext}` : 'x', t.mime_type, 'file');
      const row = byKind.get(kind) || { files: 0, bytes: 0 };
      byKind.set(kind, { files: row.files + t.files, bytes: row.bytes + t.bytes });
    }
    return [...byKind].sort((a, b) => b[1].files - a[1].files || b[1].bytes - a[1].bytes);
  }, [types]);
  if (rows.length === 0) return <p className="text-sm text-ink-mute">No files stored.</p>;
  const max = rows[0][1].files;
  return (
    <ul className="space-y-2.5">
      {rows.map(([kind, row]) => (
        <li key={kind} className="text-xs">
          <div className="flex justify-between gap-3">
            <span className="text-ink-sub">{kind === 'file' ? 'Other' : KIND_LABEL[kind]}</span>
            <span className="text-ink-mute">
              <span className="text-ink">{n(row.files)}</span> · {formatBytes(row.bytes)}
            </span>
          </div>
          <div className="mt-1 h-1.5">
            <div
              className="h-full rounded-r bg-[#199E9E]"
              style={{ width: `${(row.files / max) * 100}%`, minWidth: 3 }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
};

const ActivityFeed: React.FC<{ userId: string; from: string }> = ({ userId, from }) => {
  const [filter, setFilter] = useState('');
  const [logs, setLogs] = useState<AuditLogItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const fetchPage = (offset: number) => {
    const params = new URLSearchParams({
      user_id: userId,
      action: filter,
      from: dayStart(from),
      limit: String(FEED_PAGE),
      offset: String(offset),
    });
    return apiFetch<{ logs: AuditLogItem[] }>(`/api/v1/admin/audit-logs?${params}`).then((r) => r.logs || []);
  };

  useEffect(() => {
    let live = true;
    fetchPage(0)
      .then((page) => {
        if (!live) return;
        setLogs(page);
        setHasMore(page.length === FEED_PAGE);
        setError('');
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Failed to load activity'));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, from, filter]);

  const loadMore = async () => {
    if (!logs) return;
    setBusy(true);
    try {
      const page = await fetchPage(logs.length);
      const seen = new Set(logs.map((l) => l.id));
      setLogs([...logs, ...page.filter((l) => !seen.has(l.id))]);
      setHasMore(page.length === FEED_PAGE);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load older activity');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-ink">Activity</h3>
        <CustomSelect value={filter} onChange={setFilter} options={FEED_FILTERS} ariaLabel="Kind of activity" className="w-[230px]" />
      </div>
      {error && <Alert className="m-4">{error}</Alert>}
      {!logs ? (
        !error && (
          <div className="py-10 flex justify-center text-ink-mute">
            <Spinner className="w-5 h-5" />
          </div>
        )
      ) : logs.length === 0 ? (
        <p className="py-10 text-center text-sm text-ink-mute">Nothing in this period.</p>
      ) : (
        <ul className="max-h-[420px] overflow-y-auto divide-y divide-line">
          {logs.map((l) => {
            const note = auditNote(l);
            const ownAccount = l.action.startsWith('auth.login') || l.action === 'auth.logout';
            return (
              <li key={l.id} className="px-4 py-2.5 grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[190px_minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 text-xs">
                <span className={`font-medium ${l.action === 'auth.login_failed' ? 'text-warn' : 'text-ink'}`}>{auditLabel(l.action)}</span>
                <span className="min-w-0 col-span-2 md:col-span-1 order-last md:order-none text-ink-sub truncate" title={ownAccount ? undefined : l.target_name}>
                  {ownAccount ? `from ${l.ip_address}` : l.target_name || '—'}
                  {note && <span className="text-ink-mute"> · {note}</span>}
                </span>
                <time dateTime={l.created_at} className="text-right text-ink-mute whitespace-nowrap">
                  {formatDateTime(l.created_at)}
                </time>
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && (
        <div className="p-3 border-t border-line flex justify-center">
          <button type="button" disabled={busy} onClick={loadMore} className="btn-secondary btn-sm">
            {busy && <Spinner />}
            Load Older Activity
          </button>
        </div>
      )}
    </section>
  );
};

export const UserAnalyticsPanel: React.FC<{ user: AdminUser; revision: number; onReviewFiles: () => void }> = ({
  user,
  revision,
  onReviewFiles,
}) => {
  const [days, setDays] = useState('30');
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const [data, setData] = useState<UserAnalytics | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    apiFetch<UserAnalytics>(
      `/api/v1/admin/users/${user.id}/analytics?days=${days}&tz_offset=${-new Date().getTimezoneOffset()}`
    )
      .then((res) => {
        if (!live) return;
        setData(res);
        setError('');
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Failed to load analytics'));
    return () => {
      live = false;
    };
  }, [user.id, days, revision]);

  const { buckets, unit } = useMemo(() => bucketDays(data?.timeline || []), [data]);

  if (error) return <Alert className="m-4">{error}</Alert>;
  if (!data) {
    return (
      <div className="py-16 flex justify-center text-ink-mute" aria-busy="true">
        <Spinner className="w-6 h-6" />
      </div>
    );
  }

  const { account, content, period, all_time: total, timeline } = data;
  const active = buckets.filter((b) => b.uploads || b.folders || b.downloads || b.deletions);

  return (
    <section aria-label={`Activity of ${user.display_name}`} className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Period" value={days} onChange={setDays} options={RANGES} />
        <button type="button" onClick={onReviewFiles} className="btn-secondary">
          <FolderSearch className="w-4 h-4" />
          Review Files
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        <Tile label="Files uploaded" value={n(period.uploads)} note={`${n(total.uploads)} all time · ${formatBytes(total.upload_bytes)}`} />
        <Tile label="Folders created" value={n(period.folders)} note={`${n(total.folders)} all time`} />
        <Tile label="Downloads" value={n(period.downloads)} note={`${n(total.downloads)} all time`} />
        <Tile label="Items deleted" value={n(period.deletions)} note={`${n(total.deletions)} all time`} />
        <Tile label="Shares and links" value={n(period.shares)} note={`${n(total.shares)} all time`} />
        <Tile label="Sign-ins" value={n(period.sign_ins)} note={`${n(period.failed_sign_ins)} failed in this period`} />
      </div>

      <div className="grid xl:grid-cols-[minmax(0,1fr)_300px] gap-4">
        <div className="card p-4 min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-ink">Uploads and new folders per {unit}</h3>
            <Segmented
              label="Show as"
              value={view}
              onChange={setView}
              options={[
                { value: 'chart', label: 'Chart' },
                { value: 'table', label: 'Table' },
              ]}
            />
          </div>
          {active.length === 0 ? (
            <p className="py-16 text-center text-sm text-ink-mute">No uploads, downloads or deletions in this period.</p>
          ) : view === 'chart' ? (
            <ActivityChart buckets={buckets} unit={unit} />
          ) : (
            <div className="max-h-[290px] overflow-auto">
              <table className="data-table min-w-[480px]" aria-label={`Activity per ${unit}`}>
                <thead className="sticky top-0">
                  <tr>
                    {[unit === 'day' ? 'Day' : 'Week', 'Uploaded', 'Size', 'Folders', 'Downloads', 'Deleted'].map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...active].reverse().map((b) => (
                    <tr key={b.day}>
                      <td className="!h-9 !py-1 whitespace-nowrap">{b.label}</td>
                      <td className="!h-9 !py-1">{n(b.uploads)}</td>
                      <td className="!h-9 !py-1 whitespace-nowrap">{formatBytes(b.upload_bytes)}</td>
                      <td className="!h-9 !py-1">{n(b.folders)}</td>
                      <td className="!h-9 !py-1">{n(b.downloads)}</td>
                      <td className="!h-9 !py-1">{n(b.deletions)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="card p-4">
          <h3 className="mb-3 text-sm font-semibold text-ink">Files stored now, by type</h3>
          <FileTypes types={data.file_types} />
        </div>
      </div>

      <div className="grid xl:grid-cols-[minmax(0,1fr)_300px] gap-4 items-start">
        <ActivityFeed userId={user.id} from={timeline[0].day} />
        <div className="card p-4">
          <h3 className="mb-1 text-sm font-semibold text-ink">Account</h3>
          <dl>
            <Fact label="Stored now">
              {n(content.files)} files, {n(content.folders)} folders
              <span className="block text-ink-mute">{formatBytes(content.file_bytes)}</span>
            </Fact>
            <Fact label="Files in Trash">{n(content.trashed_files)}</Fact>
            <Fact label="Files in Team Drives">{n(content.team_drive_files)}</Fact>
            <Fact label="Items shared">{n(content.shared_items)}</Fact>
            <Fact label="Active internal links">{n(content.active_links)}</Fact>
            <Fact label="Reports about their items">{n(content.reports_against)}</Fact>
            <Fact label="Reports they sent">{n(content.reports_filed)}</Fact>
            <Fact label="Account created">{formatDateTime(account.created_at)}</Fact>
            <Fact label="First activity">{formatDateTime(account.first_activity_at)}</Fact>
            <Fact label="Last activity">{formatRelative(account.last_activity_at)}</Fact>
            <Fact label="Signed-in devices">{n(account.active_sessions)}</Fact>
            <Fact label="Active access tokens">{n(account.active_tokens)}</Fact>
            <Fact label="Groups">{account.groups.join(', ') || 'None'}</Fact>
          </dl>
        </div>
      </div>
    </section>
  );
};
