import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError, queryServerUploadOffset, uploadChunkWithProgress } from '../api/client';
import type { ConflictPolicy, NodeItem, UploadJob } from '../types';

const MAX_CONCURRENT = 2;
const DEFAULT_CHUNK = 16 * 1024 * 1024;

interface EnqueueTarget {
  parentId: string | null;
  teamDriveId: string | null;
  conflictPolicy: ConflictPolicy;
  /** Lower-cased names already in the target folder; lets "Skip" avoid a pointless transfer. */
  existingNames: Set<string>;
}

/** Resumable chunked upload queue: two files at a time, pausable, resumed from the server's offset. */
export function useUploads(chunkSizeBytes: number, onFileStored: () => void) {
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const [tick, setTick] = useState(0);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const controllers = useRef(new Map<string, AbortController>());
  const running = useRef(new Set<string>());
  const onStored = useRef(onFileStored);
  onStored.current = onFileStored;

  const update = useCallback((localId: string, patch: Partial<UploadJob>) => {
    setJobs((prev) => prev.map((j) => (j.localId === localId ? { ...j, ...patch } : j)));
  }, []);

  const run = useCallback(
    async (job: UploadJob) => {
      running.current.add(job.localId);
      const controller = new AbortController();
      controllers.current.set(job.localId, controller);
      update(job.localId, { status: 'uploading', errorMessage: undefined });
      let uploadId = job.uploadId;

      try {
        let chunkSize = chunkSizeBytes || DEFAULT_CHUNK;
        let offset = 0;

        if (!uploadId) {
          const init = await apiFetch<{ upload_id: string; chunk_size_bytes: number; received_bytes: number }>(
            '/api/v1/uploads/init',
            {
              method: 'POST',
              body: JSON.stringify({
                filename: job.file.name,
                size_bytes: job.totalBytes,
                parent_id: job.parentId,
                team_drive_id: job.parentId ? null : job.teamDriveId,
                relative_path: job.relativePath,
                conflict_policy: job.conflictPolicy,
              }),
            }
          );
          uploadId = init.upload_id;
          chunkSize = init.chunk_size_bytes || chunkSize;
          offset = init.received_bytes || 0;
        } else {
          offset = await queryServerUploadOffset(uploadId);
        }
        update(job.localId, { uploadId, uploadedBytes: offset });

        while (offset < job.totalBytes) {
          if (controller.signal.aborted) throw new DOMException('Paused', 'AbortError');
          const end = Math.min(offset + chunkSize, job.totalBytes);
          const startedAt = performance.now();
          const base = offset;
          offset = await uploadChunkWithProgress(
            uploadId,
            offset,
            job.file.slice(offset, end),
            (loaded) =>
              update(job.localId, {
                uploadedBytes: Math.min(job.totalBytes, base + loaded),
                speedBps: loaded / Math.max(0.05, (performance.now() - startedAt) / 1000),
              }),
            controller.signal
          );
          update(job.localId, { uploadedBytes: offset });
        }
        if (controller.signal.aborted) throw new DOMException('Paused', 'AbortError');

        const done = await apiFetch<{ file: NodeItem }>(`/api/v1/uploads/${uploadId}/complete`, { method: 'POST' });
        update(job.localId, {
          status: 'completed',
          uploadedBytes: job.totalBytes,
          speedBps: 0,
          sha256Hex: done.file?.sha256_hex,
        });
        onStored.current();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          // Pause and cancel have already set the status.
        } else if (err instanceof ApiError && err.code === 'NAME_CONFLICT' && job.conflictPolicy === 'reject') {
          update(job.localId, { status: 'skipped', speedBps: 0 });
          if (uploadId) apiFetch(`/api/v1/uploads/${uploadId}`, { method: 'DELETE' }).catch(() => undefined);
        } else {
          update(job.localId, {
            status: 'error',
            speedBps: 0,
            errorMessage: err instanceof ApiError ? err.message : 'Transfer interrupted',
          });
        }
      } finally {
        controllers.current.delete(job.localId);
        running.current.delete(job.localId);
        // Re-run the scheduler: a job resumed while its old runner was winding down is still queued.
        setTick((t) => t + 1);
      }
    },
    [chunkSizeBytes, update]
  );

  useEffect(() => {
    const free = MAX_CONCURRENT - running.current.size;
    if (free <= 0) return;
    jobs
      .filter((j) => j.status === 'queued' && !running.current.has(j.localId))
      .slice(0, free)
      .forEach((j) => void run(j));
  }, [jobs, tick, run]);

  const enqueue = useCallback((entries: Array<{ file: File; relativeDir: string }>, target: EnqueueTarget) => {
    setJobs((prev) => [
      ...entries.map((e): UploadJob => {
        const skip =
          target.conflictPolicy === 'reject' &&
          !e.relativeDir &&
          target.existingNames.has(e.file.name.toLowerCase());
        return {
          localId: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
          file: e.file,
          relativePath: e.relativeDir,
          parentId: target.parentId,
          teamDriveId: target.teamDriveId,
          conflictPolicy: target.conflictPolicy,
          totalBytes: e.file.size,
          uploadedBytes: 0,
          speedBps: 0,
          status: skip ? 'skipped' : 'queued',
        };
      }),
      ...prev,
    ]);
  }, []);

  const pause = useCallback(
    (localId: string) => {
      update(localId, { status: 'paused', speedBps: 0 });
      controllers.current.get(localId)?.abort();
    },
    [update]
  );

  const resume = useCallback(
    (localId: string) => update(localId, { status: 'queued', errorMessage: undefined }),
    [update]
  );

  const cancel = useCallback(async (localId: string) => {
    const uploadId = jobsRef.current.find((j) => j.localId === localId)?.uploadId;
    controllers.current.get(localId)?.abort();
    setJobs((prev) => prev.filter((j) => j.localId !== localId));
    if (uploadId) await apiFetch(`/api/v1/uploads/${uploadId}`, { method: 'DELETE' }).catch(() => undefined);
  }, []);

  const clearFinished = useCallback(
    () => setJobs((prev) => prev.filter((j) => j.status !== 'completed' && j.status !== 'skipped')),
    []
  );

  return { jobs, enqueue, pause, resume, cancel, clearFinished };
}
