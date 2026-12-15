import React, { useState } from 'react';
import { apiFetch, ApiError } from '../api/client';
import { useFeedback } from './Feedback';
import { Alert, Modal, Spinner } from './ui';

export interface RemovalTarget {
  id: string;
  name: string;
  nodeType: 'folder' | 'file';
  owner: string;
  mode: 'trash' | 'purge';
}

/** Confirms removing someone else's item, either to a locked Trash entry or for good. */
export const AdminRemoveModal: React.FC<{ target: RemovalTarget; onClose: () => void; onRemoved: () => void }> = ({
  target,
  onClose,
  onRemoved,
}) => {
  const { toast } = useFeedback();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const purge = target.mode === 'purge';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/v1/admin/files/${target.id}/remove`, {
        method: 'POST',
        body: JSON.stringify({ mode: target.mode, reason: reason.trim() }),
      });
      toast(purge ? `Permanently deleted “${target.name}”` : `Moved “${target.name}” to the owner's Trash`);
      onRemoved();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The item could not be removed');
      setBusy(false);
    }
  };

  return (
    <Modal title={purge ? 'Delete forever?' : 'Move to Trash?'} width={460} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="text-sm text-ink-sub break-words">
          <strong className="text-ink">{target.name}</strong> belongs to {target.owner}.{' '}
          {purge
            ? `It will be permanently deleted for everyone, including ${
                target.nodeType === 'folder' ? 'everything inside it and ' : ''
              }every earlier version. This cannot be undone.`
            : 'They will see it in their Trash but cannot restore or delete it. Only an administrator can, until the Trash retention period ends.'}
        </p>
        <label className="block mt-4">
          <span className="field-label">Reason (optional, kept in the audit log)</span>
          <input autoFocus maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className="input" />
        </label>
        {error && <Alert className="mt-4">{error}</Alert>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn-danger">
            {busy && <Spinner />}
            {purge ? 'Delete Forever' : 'Move to Trash'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
