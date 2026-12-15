import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  X,
  CheckCircle2,
  AlertTriangle,
  UploadCloud,
} from 'lucide-react';
import type { UploadJob } from '../types';
import { formatBytes, formatSpeed } from '../utils/format';

interface TransferDrawerProps {
  jobs: UploadJob[];
  onPause: (localId: string) => void;
  onResume: (localId: string) => void;
  onCancel: (localId: string) => void;
  onClearFinished: () => void;
}

export const TransferDrawer: React.FC<TransferDrawerProps> = ({
  jobs,
  onPause,
  onResume,
  onCancel,
  onClearFinished,
}) => {
  const [collapsed, setCollapsed] = useState(false);

  if (jobs.length === 0) return null;

  const activeCount = jobs.filter((j) => j.status === 'uploading' || j.status === 'queued').length;
  const completedCount = jobs.filter((j) => j.status === 'completed').length;

  return (
    <div className="fixed bottom-4 right-4 z-40 w-96 max-w-[calc(100vw-2rem)] bg-slate-900 border border-slate-700/90 rounded-2xl shadow-2xl overflow-hidden">
      <div
        onClick={() => setCollapsed((c) => !c)}
        className="px-4 py-3 bg-slate-800/90 flex items-center justify-between cursor-pointer select-none"
      >
        <div className="flex items-center gap-2.5 text-sm font-medium text-white">
          <UploadCloud className="w-4 h-4 text-indigo-400" />
          <span>
            {activeCount > 0
              ? `Uploading ${activeCount} item${activeCount > 1 ? 's' : ''}...`
              : `${completedCount}/${jobs.length} transfers finished`}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {completedCount > 0 && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onClearFinished();
              }}
              className="text-xs text-slate-400 hover:text-white px-2 py-0.5 rounded bg-slate-700/60"
            >
              Clear
            </button>
          )}
          {collapsed ? (
            <ChevronUp className="w-4 h-4 text-slate-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400" />
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/80">
          {jobs.map((job) => {
            const pct =
              job.totalBytes > 0
                ? Math.min(100, Math.round((job.uploadedBytes / job.totalBytes) * 100))
                : job.status === 'completed'
                ? 100
                : 0;

            return (
              <div key={job.localId} className="p-3.5 space-y-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-slate-100 font-medium truncate" title={job.file.name}>
                      {job.relativePath ? `${job.relativePath}/${job.file.name}` : job.file.name}
                    </div>
                    <div className="text-slate-400 text-[12px] flex items-center gap-2 mt-0.5">
                      <span>
                        {formatBytes(job.uploadedBytes)} / {formatBytes(job.totalBytes)} ({pct}%)
                      </span>
                      {job.status === 'uploading' && job.speedBps > 0 && (
                        <span className="text-indigo-400 font-mono">{formatSpeed(job.speedBps)}</span>
                      )}
                      {job.status === 'paused' && <span className="text-amber-400">Paused</span>}
                      {job.status === 'error' && (
                        <span className="text-rose-400 truncate" title={job.errorMessage}>
                          {job.errorMessage || 'Failed'}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {job.status === 'uploading' && (
                      <button
                        onClick={() => onPause(job.localId)}
                        title="Pause resumable upload"
                        className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(job.status === 'paused' || job.status === 'error') && (
                      <button
                        onClick={() => onResume(job.localId)}
                        title="Resume from staged server offset"
                        className="p-1.5 rounded-lg hover:bg-slate-800 text-emerald-400"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {job.status === 'completed' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 m-1" />
                    ) : job.status === 'error' ? (
                      <AlertTriangle className="w-4 h-4 text-rose-400 m-1" />
                    ) : null}
                    {job.status !== 'completed' && job.status !== 'cancelled' && (
                      <button
                        onClick={() => onCancel(job.localId)}
                        title="Cancel upload"
                        className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-rose-400"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${
                      job.status === 'completed'
                        ? 'bg-emerald-500'
                        : job.status === 'error'
                        ? 'bg-rose-500'
                        : job.status === 'paused'
                        ? 'bg-amber-500'
                        : 'bg-indigo-500'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
