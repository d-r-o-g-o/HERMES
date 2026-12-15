import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { FileHealth } from '../types';
import { formatBytes, formatDateTime, plural } from '../utils/format';
import { useFeedback } from './Feedback';
import { Alert, Pill, Spinner } from './ui';

const PROBLEMS: Record<FileHealth['damaged'][number]['problem'], string> = {
  missing: 'File is missing',
  wrong_size: 'Size is wrong',
  changed: 'Contents changed',
  unreadable: 'Cannot be read',
};

const POLL_MS = 5000;

/** Result of the weekly comparison of stored files with their upload checksums. */
export const StorageHealth: React.FC = () => {
  const { toast } = useFeedback();
  const [health, setHealth] = useState<FileHealth | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setHealth(await apiFetch<FileHealth>('/api/v1/admin/integrity'));
      setError('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load file health');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const checking = (health?.pending || 0) > 0;
  useEffect(() => {
    if (!checking) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [checking, load]);

  const checkNow = async () => {
    try {
      await apiFetch('/api/v1/admin/integrity/check', { method: 'POST' });
      toast('File check started');
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not start the file check');
    }
  };

  const damaged = health?.damaged || [];

  return (
    <section className="card p-5" aria-label="File health">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-xl">
          <h2 className="text-base font-semibold text-ink">File health</h2>
          <p className="mt-0.5 text-sm text-ink-sub">
            Every stored file is read once a week and compared with the checksum taken when it was uploaded.
          </p>
          {health && (
            <p className="mt-3 flex items-center gap-2 text-sm text-ink" role="status">
              {checking ? (
                <>
                  <Spinner />
                  Checking, {plural(health.pending, 'file')} left
                </>
              ) : damaged.length > 0 ? (
                <>
                  <AlertTriangle className="w-4 h-4 text-danger" />
                  {plural(damaged.length, 'damaged file')}
                </>
              ) : health.last_checked_at ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-ok" />
                  No damage found
                </>
              ) : (
                'Not checked yet'
              )}
              {health.last_checked_at && (
                <span className="text-xs text-ink-mute">Last check {formatDateTime(health.last_checked_at)}</span>
              )}
            </p>
          )}
        </div>
        <button type="button" disabled={!health || checking} onClick={checkNow} className="btn-secondary">
          Check All Files Now
        </button>
      </div>
      {error && <Alert className="mt-4">{error}</Alert>}
      {damaged.length > 0 && (
        <>
          <ul className="mt-5 border-t border-line divide-y divide-line">
            {damaged.map((d) => (
              <li key={d.id} className="py-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1">
                  {d.used_by.map((f) => (
                    <p key={`${f.node_id}-${f.version}`} className="text-sm text-ink break-words">
                      {f.name}
                      <span className="text-xs text-ink-sub">
                        {' '}
                        · {f.owner_name}
                        {!f.is_current && ` · old version v${f.version}`}
                        {f.is_trashed && ' · in Trash'}
                      </span>
                    </p>
                  ))}
                  <p className="mt-0.5 text-xs text-ink-mute">
                    {formatBytes(d.size_bytes)} · found {formatDateTime(d.damaged_at)}
                  </p>
                </div>
                <Pill tone="danger">{PROBLEMS[d.problem]}</Pill>
              </li>
            ))}
          </ul>
          <p className="pt-3 border-t border-line text-xs text-ink-sub">
            To repair a file, upload the original again, anywhere in HERMES. If its contents are identical, the damaged copy
            is replaced automatically.
          </p>
        </>
      )}
    </section>
  );
};
