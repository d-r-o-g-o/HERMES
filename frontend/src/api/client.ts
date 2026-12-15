export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let activeCsrfToken = '';

export function setCsrfToken(token: string) {
  activeCsrfToken = token || '';
}

export function getCsrfToken(): string {
  return activeCsrfToken;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { headers?: Record<string, string> } = {}
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };

  if (options.body && !(options.body instanceof FormData) && !(options.body instanceof Blob) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (method !== 'GET' && method !== 'HEAD' && activeCsrfToken) {
    headers['X-CSRF-Token'] = activeCsrfToken;
  }

  const res = await fetch(path, {
    ...options,
    method,
    headers,
    credentials: 'same-origin',
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  let parsed: any = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const code = parsed?.code || `HTTP_${res.status}`;
    const msg = parsed?.error || `Request failed (${res.status})`;
    throw new ApiError(res.status, code, msg, parsed?.details);
  }

  return parsed as T;
}

// Streams a single binary chunk via XHR PATCH so we get smooth real-time upload progress & instant abort/pause
export function uploadChunkWithProgress(
  uploadId: string,
  offset: number,
  chunk: Blob,
  onProgress: (chunkLoadedBytes: number) => void,
  signal: AbortSignal
): Promise<number> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PATCH', `/api/v1/uploads/${uploadId}`, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('Upload-Offset', String(offset));
    if (activeCsrfToken) {
      xhr.setRequestHeader('X-CSRF-Token', activeCsrfToken);
    }

    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Upload paused or cancelled', 'AbortError'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(ev.loaded);
      }
    };

    xhr.onload = () => {
      signal.removeEventListener('abort', onAbort);
      const headerOffset = xhr.getResponseHeader('Upload-Offset');
      const nextOffset = headerOffset ? Number(headerOffset) : offset + chunk.size;

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(nextOffset);
        return;
      }

      let code = `HTTP_${xhr.status}`;
      let msg = `Chunk upload failed (${xhr.status})`;
      try {
        const body = JSON.parse(xhr.responseText);
        if (body?.code) code = body.code;
        if (body?.error) msg = body.error;
      } catch {
        // ignore
      }
      const err = new ApiError(xhr.status, code, msg, { serverOffset: nextOffset });
      reject(err);
    };

    xhr.onerror = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new ApiError(0, 'NETWORK_ERROR', 'Network connection interrupted during chunk transfer'));
    };

    xhr.send(chunk);
  });
}

export async function queryServerUploadOffset(uploadId: string): Promise<number> {
  const res = await fetch(`/api/v1/uploads/${uploadId}`, {
    method: 'HEAD',
    credentials: 'same-origin',
  });
  if (!res.ok) {
    throw new ApiError(res.status, 'UPLOAD_SESSION_LOST', 'Unable to query upload offset');
  }
  const raw = res.headers.get('Upload-Offset');
  return raw ? Number(raw) : 0;
}
