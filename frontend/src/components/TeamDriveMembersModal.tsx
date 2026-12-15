import React, { useCallback, useEffect, useState } from 'react';
import { Trash2, UserPlus } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { ShareEntry, TeamDrive } from '../types';
import { CustomSelect } from './CustomSelect';
import { DataTable } from './DataTable';
import { useFeedback } from './Feedback';
import { directoryOptions, PERMISSION_OPTIONS, type Directory } from './ShareModal';
import { Alert, Modal, Pill } from './ui';

export const TeamDriveMembersModal: React.FC<{ drive: TeamDrive; onClose: () => void }> = ({ drive, onClose }) => {
  const { confirm } = useFeedback();
  const [members, setMembers] = useState<ShareEntry[]>([]);
  const [directory, setDirectory] = useState<Directory>({ users: [], groups: [] });
  const [target, setTarget] = useState('');
  const [permission, setPermission] = useState('editor');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const [m, d] = await Promise.all([
      apiFetch<{ members: ShareEntry[] }>(`/api/v1/team-drives/${drive.id}/members`),
      apiFetch<Directory>('/api/v1/directory/targets'),
    ]);
    setMembers(m.members || []);
    setDirectory({ users: d.users || [], groups: d.groups || [] });
  }, [drive.id]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update members');
    } finally {
      setBusy(false);
      setLoading(false);
    }
  };

  useEffect(() => {
    void run(async () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  return (
    <Modal title={`Members of ${drive.name}`} width={560} onClose={onClose}>
      {error && <Alert className="mb-4">{error}</Alert>}
      <form
        className="mb-4 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const [kind, id] = target.split(':');
          void run(async () => {
            await apiFetch(`/api/v1/team-drives/${drive.id}/members`, {
              method: 'POST',
              body: JSON.stringify({
                target_type: kind,
                target_user_id: kind === 'user' ? id : undefined,
                target_group_id: kind === 'group' ? id : undefined,
                permission,
              }),
            });
            setTarget('');
          });
        }}
      >
        <CustomSelect
          value={target}
          onChange={setTarget}
          searchable
          ariaLabel="User or group"
          placeholder="Select user or group…"
          searchPlaceholder="Search users or groups…"
          className="flex-1 min-w-[200px]"
          minMenuWidth={260}
          options={directoryOptions(directory)}
        />
        <CustomSelect
          value={permission}
          onChange={setPermission}
          ariaLabel="Permission"
          className="w-[130px]"
          minMenuWidth={250}
          options={PERMISSION_OPTIONS}
        />
        <button type="submit" disabled={!target || busy} className="btn-primary !h-[38px]">
          <UserPlus className="w-4 h-4" />
          Assign
        </button>
      </form>
      <DataTable
        bare
        label="Team Drive members"
        loading={loading}
        rows={members}
        rowKey={(m) => m.id}
        empty="No members yet. Only administrators can open this drive."
        columns={[
          {
            key: 'who',
            header: 'Member',
            minWidth: 180,
            cell: (m) => (
              <span className="min-w-0">
                <span className="block truncate font-medium text-ink">{m.target_name}</span>
                <span className="block truncate text-2xs text-ink-mute">{m.target_subtext}</span>
              </span>
            ),
          },
          {
            key: 'role',
            header: 'Role',
            width: 110,
            cell: (m) => (
              <Pill tone="brand" className="capitalize">
                {m.permission}
              </Pill>
            ),
          },
          {
            key: 'remove',
            header: 'Action',
            width: 90,
            cell: (m) => (
              <button
                type="button"
                className="icon-btn-danger"
                title="Remove member"
                aria-label={`Remove ${m.target_name}`}
                disabled={busy}
                onClick={async () => {
                  const ok = await confirm({
                    title: 'Remove member?',
                    body: (
                      <>
                        <strong className="text-ink">{m.target_name}</strong> will lose this access to{' '}
                        <strong className="text-ink">{drive.name}</strong>.
                      </>
                    ),
                    confirmLabel: 'Remove Member',
                    danger: true,
                  });
                  if (ok) void run(() => apiFetch(`/api/v1/team-drives/${drive.id}/members/${m.id}`, { method: 'DELETE' }));
                }}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            ),
          },
        ]}
      />
    </Modal>
  );
};
