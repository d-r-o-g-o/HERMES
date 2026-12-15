import React, { useState } from 'react';
import type { ShareTarget } from '../actions';
import { apiFetch, ApiError } from '../api/client';
import type { ReportReason } from '../types';
import { useFeedback } from './Feedback';
import { Alert, Modal, Spinner } from './ui';

export const REPORT_REASONS: Record<ReportReason, { label: string; hint: string }> = {
  sensitive: { label: 'Sensitive data', hint: 'Credentials, personal data or client information that should not be here' },
  malicious: { label: 'Harmful or malicious', hint: 'Malware, phishing or anything that could damage systems' },
  inappropriate: { label: 'Inappropriate content', hint: 'Offensive, illegal or against company policy' },
  other: { label: 'Something else', hint: 'Describe it below' },
};

const MAX_DETAILS = 2000;

export const ReportModal: React.FC<{ item: ShareTarget; onClose: () => void; onReported: () => void }> = ({
  item,
  onClose,
  onReported,
}) => {
  const { toast } = useFeedback();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const needsDetails = reason === 'other' && !details.trim();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason || needsDetails) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/v1/reports', {
        method: 'POST',
        body: JSON.stringify({ node_id: item.id, reason, details: details.trim() }),
      });
      toast('Report sent to the administrators');
      onReported();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The report could not be sent');
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Report this ${item.node_type}`}
      subtitle={<span className="break-all">{item.name}</span>}
      width={480}
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <fieldset className="space-y-2">
          <legend className="field-label">What is wrong with it?</legend>
          {(Object.keys(REPORT_REASONS) as ReportReason[]).map((key) => (
            <label
              key={key}
              className={`flex items-start gap-3 p-3 rounded-md border cursor-pointer transition-colors ${
                reason === key ? 'border-brand bg-brand-tint' : 'border-line hover:border-line-strong'
              }`}
            >
              <input
                type="radio"
                name="reason"
                checked={reason === key}
                onChange={() => setReason(key)}
                className="mt-0.5 w-4 h-4 accent-brand"
              />
              <span>
                <span className="block text-sm font-medium text-ink">{REPORT_REASONS[key].label}</span>
                <span className="block text-xs text-ink-sub">{REPORT_REASONS[key].hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label className="block mt-4">
          <span className="field-label">Details{reason === 'other' ? '' : ' (optional)'}</span>
          <textarea
            rows={4}
            maxLength={MAX_DETAILS}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            placeholder="What should the administrators know?"
            className="input"
          />
        </label>
        <p className="mt-3 text-xs text-ink-mute">
          Administrators see your name with this report. The owner is not told who sent it.
        </p>
        {error && <Alert className="mt-4">{error}</Alert>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !reason || needsDetails} className="btn-primary">
            {busy && <Spinner />}
            Send Report
          </button>
        </div>
      </form>
    </Modal>
  );
};
