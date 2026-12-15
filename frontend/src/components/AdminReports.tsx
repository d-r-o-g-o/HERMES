import React, { useEffect, useState } from 'react';
import { Eye, Flag, FolderOpen, MoreHorizontal, Trash2 } from 'lucide-react';
import { ADMIN_REVIEW } from '../actions';
import { apiFetch, ApiError } from '../api/client';
import type { ReportEntry } from '../types';
import { formatBytes, formatDateTime } from '../utils/format';
import { AdminRemoveModal, type RemovalTarget } from './AdminRemoveModal';
import { useFeedback } from './Feedback';
import { FilePreviewModal } from './FilePreviewModal';
import { Menu } from './Menu';
import { REPORT_REASONS } from './ReportModal';
import { Alert, EmptyState, FileTile, Modal, Pill, Segmented, Spinner, type Tone } from './ui';

const PAGE = 50;

const OUTCOME: Record<Exclude<ReportEntry['status'], 'open'>, { label: string; tone: Tone }> = {
  dismissed: { label: 'Dismissed', tone: 'neutral' },
  resolved: { label: 'Resolved', tone: 'ok' },
  removed: { label: 'Item removed', tone: 'danger' },
};

const CloseReportModal: React.FC<{
  report: ReportEntry;
  status: 'dismissed' | 'resolved';
  onClose: () => void;
  onDone: () => void;
}> = ({ report, status, onClose, onDone }) => {
  const { toast } = useFeedback();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dismiss = status === 'dismissed';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiFetch(`/api/v1/admin/reports/${report.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, note: note.trim() }),
      });
      toast(dismiss ? 'Report dismissed' : 'Report resolved');
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The report could not be updated');
      setBusy(false);
    }
  };

  return (
    <Modal title={dismiss ? 'Dismiss report' : 'Mark as resolved'} width={440} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="text-sm text-ink-sub">
          {dismiss ? 'Nothing is wrong with the item.' : 'The problem was dealt with another way.'} The item stays where it
          is.
        </p>
        <label className="block mt-4">
          <span className="field-label">Note for other administrators (optional)</span>
          <input autoFocus maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} className="input" />
        </label>
        {error && <Alert className="mt-4">{error}</Alert>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn-primary">
            {busy && <Spinner />}
            {dismiss ? 'Dismiss Report' : 'Mark Resolved'}
          </button>
        </div>
      </form>
    </Modal>
  );
};

export const AdminReports: React.FC<{
  revision: number;
  onOpenFolder: (userId: string | null, folderId: string) => void;
  onReportsChanged: () => void;
}> = ({ revision, onOpenFolder, onReportsChanged }) => {
  const { toast } = useFeedback();
  const [view, setView] = useState<'open' | 'closed'>('open');
  const [reports, setReports] = useState<ReportEntry[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<RemovalTarget | null>(null);
  const [closing, setClosing] = useState<{ report: ReportEntry; status: 'dismissed' | 'resolved' } | null>(null);

  const fetchPage = (offset: number) =>
    apiFetch<{ reports: ReportEntry[]; has_more: boolean }>(
      `/api/v1/admin/reports?status=${view}&limit=${PAGE}&offset=${offset}`
    );

  useEffect(() => {
    let live = true;
    fetchPage(0)
      .then((res) => {
        if (!live) return;
        setReports(res.reports);
        setHasMore(res.has_more);
        setError('');
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Failed to load reports'));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, revision, reload]);

  const loadMore = async () => {
    if (!reports) return;
    setLoadingMore(true);
    try {
      const res = await fetchPage(reports.length);
      const seen = new Set(reports.map((r) => r.id));
      setReports([...reports, ...res.reports.filter((r) => !seen.has(r.id))]);
      setHasMore(res.has_more);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to load more reports');
    } finally {
      setLoadingMore(false);
    }
  };

  const changed = () => {
    setReload((r) => r + 1);
    onReportsChanged();
  };

  const ownerLabel = (r: ReportEntry) =>
    r.team_drive_name ? `the Team Drive “${r.team_drive_name}”` : r.owner_name ? `@${r.owner_name}` : 'a removed account';

  const remove = (r: ReportEntry, mode: RemovalTarget['mode']) =>
    setRemoving({ id: r.node_id!, name: r.node_name, nodeType: r.node_type, owner: ownerLabel(r), mode });

  return (
    <>
      <div className="mb-4">
        <Segmented
          label="Which reports"
          value={view}
          onChange={(v) => {
            setReports(null);
            setView(v);
          }}
          options={[
            { value: 'open', label: 'Waiting for review' },
            { value: 'closed', label: 'Closed' },
          ]}
        />
      </div>

      {error && <Alert className="mb-4">{error}</Alert>}

      {!reports ? (
        !error && (
          <div className="py-20 flex justify-center text-ink-mute">
            <Spinner className="w-6 h-6" />
          </div>
        )
      ) : reports.length === 0 ? (
        <EmptyState
          icon={<Flag className="w-6 h-6" />}
          title={view === 'open' ? 'No reports waiting' : 'No closed reports yet'}
        >
          {view === 'open' && 'Users can report any file or folder they can see from its menu, details or preview.'}
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {reports.map((r) => (
            <li key={r.id} className="card p-4 flex flex-wrap items-start gap-x-4 gap-y-3">
              <FileTile name={r.node_name} mime={r.mime_type} nodeType={r.node_type} />
              <div className="flex-1 min-w-[240px]">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                  <span className="text-base font-semibold text-ink break-all">{r.node_name}</span>
                  <Pill tone="warn">{REPORT_REASONS[r.reason].label}</Pill>
                  {r.status !== 'open' && <Pill tone={OUTCOME[r.status].tone}>{OUTCOME[r.status].label}</Pill>}
                  {r.status === 'open' && r.item_state !== 'active' && (
                    <Pill>{r.item_state === 'trashed' ? 'Now in Trash' : 'Already deleted'}</Pill>
                  )}
                </div>
                <p className="mt-1 text-xs text-ink-mute">
                  {r.team_drive_name ? `Team Drive ${r.team_drive_name}` : 'Owner'}
                  {r.owner_name && `${r.team_drive_name ? ', added by' : ''} @${r.owner_name}`}
                  {r.node_type === 'file' && ` · ${formatBytes(r.size_bytes)}`} · Reported by @{r.reporter_username},{' '}
                  {formatDateTime(r.created_at)}
                </p>
                {r.details && <p className="mt-2.5 text-sm text-ink-sub whitespace-pre-wrap break-words">{r.details}</p>}
                {r.resolved_at && (
                  <p className="mt-2.5 pt-2.5 border-t border-line text-xs text-ink-sub break-words">
                    {OUTCOME[r.status as 'removed'].label} by @{r.resolved_by_name}, {formatDateTime(r.resolved_at)}
                    {r.resolution_note && `: ${r.resolution_note}`}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {r.node_id &&
                  (r.node_type === 'file' ? (
                    <button type="button" className="btn-secondary btn-sm" onClick={() => setPreviewId(r.node_id)}>
                      <Eye className="w-3.5 h-3.5" />
                      Review
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => onOpenFolder(r.team_drive_name ? null : r.owner_user_id, r.node_id!)}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      Open Folder
                    </button>
                  ))}
                {r.status === 'open' && (
                  <>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => setClosing({ report: r, status: r.node_id ? 'dismissed' : 'resolved' })}
                    >
                      {r.node_id ? 'Dismiss' : 'Mark Resolved'}
                    </button>
                    {r.node_id && (
                      <Menu
                        label={`More actions for the report about ${r.node_name}`}
                        items={[
                          { label: 'Mark Resolved', icon: <Flag className="w-4 h-4" />, onSelect: () => setClosing({ report: r, status: 'resolved' }) },
                          {
                            label: 'Move to Trash',
                            icon: <Trash2 className="w-4 h-4" />,
                            onSelect: () => remove(r, 'trash'),
                            danger: true,
                            separatorBefore: true,
                          },
                          { label: 'Delete Forever', icon: <Trash2 className="w-4 h-4" />, onSelect: () => remove(r, 'purge'), danger: true },
                        ]}
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </Menu>
                    )}
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {hasMore && (
        <div className="mt-4 flex justify-center">
          <button type="button" disabled={loadingMore} onClick={loadMore} className="btn-secondary">
            {loadingMore && <Spinner />}
            Load More
          </button>
        </div>
      )}

      {previewId && <FilePreviewModal nodeId={previewId} source={ADMIN_REVIEW} onClose={() => setPreviewId(null)} />}
      {removing && <AdminRemoveModal target={removing} onClose={() => setRemoving(null)} onRemoved={changed} />}
      {closing && (
        <CloseReportModal report={closing.report} status={closing.status} onClose={() => setClosing(null)} onDone={changed} />
      )}
    </>
  );
};
