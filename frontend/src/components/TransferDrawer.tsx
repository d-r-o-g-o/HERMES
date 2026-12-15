import React from 'react';
import { CheckCircle2, MinusCircle, Pause, Play, UploadCloud, X } from 'lucide-react';
import type { UploadJob } from '../types';
import { formatBytes, formatSpeed } from '../utils/format';
import { ProgressBar } from './ui';

interface TransferDrawerProps {
  jobs: UploadJob[];
  inspectorOpen: boolean;
  onPause: (localId: string) => void;
  onResume: (localId: string) => void;
  onCancel: (localId: string) => void;
  onClearFinished: () => void;
  onHide: () => void;
}

function statusLine(job: UploadJob): { text: string; className: string } {
  switch (job.status) {
    case 'queued':
      return { text: 'Waiting', className: 'text-ink-mute' };
    case 'paused':
      return { text: 'Paused', className: 'text-warn' };
    case 'completed':
      return {
        text: job.sha256Hex ? `SHA-256 ${job.sha256Hex.slice(0, 12)}…` : 'Stored',
        className: 'text-ok font-mono',
      };
    case 'skipped':
      return { text: 'Skipped, name already exists', className: 'text-ink-mute' };
    case 'error':
      return { text: job.errorMessage || 'Failed', className: 'text-danger' };
    case 'uploading':
      return job.uploadedBytes >= job.totalBytes
        ? { text: 'Hashing SHA-256…', className: 'text-brand-hover' }
        : { text: formatSpeed(job.speedBps), className: 'text-brand-hover' };
  }
}

export const TransferDrawer: React.FC<TransferDrawerProps> = ({
  jobs,
  inspectorOpen,
  onPause,
  onResume,
  onCancel,
  onClearFinished,
  onHide,
}) => {
  const active = jobs.filter((j) => j.status === 'uploading' || j.status === 'queued').length;
  const finished = jobs.filter((j) => j.status === 'completed' || j.status === 'skipped').length;

  return (
    <section
      aria-label="Transfer queue"
      className={`fixed bottom-4 right-4 ${
        inspectorOpen ? 'xl:right-[336px]' : ''
      } z-40 w-[380px] max-w-[calc(100vw-2rem)] max-h-[360px] flex flex-col bg-modal border border-line rounded-xl shadow-overlay overflow-hidden`}
    >
      <div className="h-11 shrink-0 pl-4 pr-2 border-b border-line flex items-center gap-2.5">
        <UploadCloud className="w-4 h-4 text-brand-hover" />
        <h2 className="flex-1 text-sm font-semibold text-ink">
          {active > 0 ? `Uploading ${active} file${active > 1 ? 's' : ''}` : 'Transfers'}
        </h2>
        {finished > 0 && (
          <button type="button" onClick={onClearFinished} className="px-2 text-xs text-ink-sub hover:text-ink">
            Clear finished
          </button>
        )}
        <button type="button" onClick={onHide} className="icon-btn" aria-label="Hide transfer queue">
          <X className="w-4 h-4" />
        </button>
      </div>

      {jobs.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-ink-mute">No transfers in this session.</p>
      ) : (
        <ul className="overflow-y-auto divide-y divide-line">
          {jobs.map((job) => {
            const done = job.status === 'completed';
            const pct = job.totalBytes > 0 ? (job.uploadedBytes / job.totalBytes) * 100 : done ? 100 : 0;
            const line = statusLine(job);
            const path = job.relativePath ? `${job.relativePath}/${job.file.name}` : job.file.name;
            return (
              <li key={job.localId} className="px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 text-sm font-medium text-ink truncate" title={path}>
                    {path}
                  </span>
                  {job.status === 'uploading' && job.uploadedBytes < job.totalBytes && (
                    <button type="button" onClick={() => onPause(job.localId)} className="icon-btn !w-7 !h-7" aria-label={`Pause ${job.file.name}`}>
                      <Pause className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {(job.status === 'paused' || job.status === 'error') && (
                    <button type="button" onClick={() => onResume(job.localId)} className="icon-btn !w-7 !h-7" aria-label={`Resume ${job.file.name}`}>
                      <Play className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {done ? (
                    <CheckCircle2 className="w-4 h-4 m-1.5 text-ok shrink-0" />
                  ) : job.status === 'skipped' ? (
                    <MinusCircle className="w-4 h-4 m-1.5 text-ink-mute shrink-0" />
                  ) : (
                    <button type="button" onClick={() => onCancel(job.localId)} className="icon-btn-danger !w-7 !h-7" aria-label={`Cancel ${job.file.name}`}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <div className="my-1.5">
                  <ProgressBar
                    value={pct}
                    label={`${job.file.name} upload progress`}
                    tone={done ? 'ok' : job.status === 'error' ? 'danger' : job.status === 'paused' ? 'warn' : 'brand'}
                  />
                </div>
                <div className="flex justify-between gap-3 text-2xs">
                  <span className="text-ink-mute whitespace-nowrap">
                    {formatBytes(job.uploadedBytes)} of {formatBytes(job.totalBytes)} ({Math.round(pct)}%)
                  </span>
                  <span className={`truncate ${line.className}`} title={line.text}>
                    {line.text}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
