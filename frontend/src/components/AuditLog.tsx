import React, { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { AuditLogItem } from '../types';
import { dayStart, formatDateTime } from '../utils/format';
import { CustomSelect } from './CustomSelect';
import { DataTable } from './DataTable';
import { Alert, Pill, Spinner } from './ui';

const PAGE = 100;

// The server matches an exact action or everything under a prefix.
const EVENTS = [
  { value: '', label: 'All events' },
  { value: 'auth.login_success', label: 'Sign-ins' },
  { value: 'auth.login_failed', label: 'Failed sign-ins' },
  { value: 'auth', label: 'All account & token events' },
  { value: 'file.uploaded', label: 'Uploads (browser)' },
  { value: 'file.uploaded_direct', label: 'Uploads (CLI)' },
  { value: 'file.downloaded', label: 'Downloads' },
  { value: 'share', label: 'Sharing' },
  { value: 'share_link', label: 'Internal links' },
  { value: 'auth.pat_revoked', label: 'Token revocations' },
  { value: 'admin', label: 'Administration' },
  { value: 'admin.file_viewed,admin.file_downloaded,admin.file_trashed,admin.file_deleted,admin.file_restored', label: 'Admin file review' },
  { value: 'report,admin.report_dismissed,admin.report_resolved', label: 'Content reports' },
  { value: 'network.ip_blocked', label: 'Blocked addresses' },
];

const Result: React.FC<{ action: string }> = ({ action }) =>
  action === 'network.ip_blocked' ? (
    <Pill tone="danger">Blocked</Pill>
  ) : action === 'auth.login_failed' ? (
    <Pill tone="warn">Denied</Pill>
  ) : (
    <Pill tone="ok">OK</Pill>
  );

export const AuditLog: React.FC<{ revision: number }> = ({ revision }) => {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [event, setEvent] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const fetchPage = (offset: number) => {
    const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset), q: query, action: event });
    if (from) params.set('from', dayStart(from));
    if (to) params.set('to', dayStart(to, 1));
    return apiFetch<{ logs: AuditLogItem[] }>(`/api/v1/admin/audit-logs?${params}`).then((r) => r.logs || []);
  };

  useEffect(() => {
    let live = true;
    setLoading(true);
    fetchPage(0)
      .then((page) => {
        if (!live) return;
        setLogs(page);
        setHasMore(page.length === PAGE);
        setError('');
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Failed to load the audit log'))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, event, from, to, revision]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const page = await fetchPage(logs.length);
      // New events shift the offset while paging, so drop rows already shown.
      setLogs((prev) => {
        const seen = new Set(prev.map((l) => l.id));
        return [...prev, ...page.filter((l) => !seen.has(l.id))];
      });
      setHasMore(page.length === PAGE);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load older events');
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="block flex-1 min-w-[220px] max-w-[340px]">
          <span className="field-label">User, target or IP</span>
          <span className="relative block">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-mute" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} className="input !pl-9" />
          </span>
        </label>
        <div className="w-[220px]">
          <span className="field-label">Event</span>
          <CustomSelect value={event} onChange={setEvent} ariaLabel="Event" options={EVENTS} />
        </div>
        <label className="block">
          <span className="field-label">From</span>
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="input" />
        </label>
        <label className="block">
          <span className="field-label">To</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="input" />
        </label>
      </div>

      {error && <Alert className="mb-4">{error}</Alert>}

      <DataTable
        label="System audit log"
        loading={loading}
        rows={logs}
        rowKey={(l) => String(l.id)}
        empty="No events match these filters."
        columns={[
          { key: 'at', header: 'Timestamp', width: 190, cell: (l) => <span className="whitespace-nowrap">{formatDateTime(l.created_at)}</span> },
          { key: 'actor', header: 'Actor', width: 120, drop: 4, cell: (l) => <span className="font-medium text-ink">{l.actor_username || '—'}</span> },
          {
            key: 'event',
            header: 'Event Type',
            width: 240,
            cell: (l) => <code className="px-2 py-0.5 rounded bg-canvas border border-line text-xs whitespace-nowrap">{l.action}</code>,
          },
          {
            key: 'target',
            header: 'Target / SHA-256',
            minWidth: 160,
            drop: 3,
            cell: (l) => {
              const sha = typeof l.metadata?.sha256 === 'string' ? l.metadata.sha256 : '';
              return (
                <span className="min-w-0 max-w-full">
                  <span className="block name-cap" title={l.target_name}>
                    {l.target_name || '—'}
                  </span>
                  {sha && (
                    <span className="block font-mono text-2xs text-ink-mute" title={sha}>
                      {sha.slice(0, 16)}…
                    </span>
                  )}
                </span>
              );
            },
          },
          { key: 'ip', header: 'Source IP', width: 140, drop: 1, cell: (l) => <code className="text-xs">{l.ip_address}</code> },
          { key: 'result', header: 'Result', width: 110, drop: 2, cell: (l) => <Result action={l.action} /> },
        ]}
      />
      {hasMore && !loading && (
        <div className="mt-4 flex justify-center">
          <button type="button" disabled={loadingMore} onClick={loadMore} className="btn-secondary">
            {loadingMore && <Spinner />}
            Load Older Events
          </button>
        </div>
      )}
    </>
  );
};
