export function formatBytes(bytes: number | undefined | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

export function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return '—';
  return `${formatBytes(bps)}/s`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Local calendar day (YYYY-MM-DD) to the UTC instant it starts; `offset` 1 gives the following midnight. */
export function dayStart(day: string, offset = 0): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d + offset).toISOString();
}

/** "6d 14h", "3h 20m", "12m"; empty once the moment has passed. */
export function formatCountdown(iso: string): string {
  const minutes = Math.floor((new Date(iso).getTime() - Date.now()) / 60000);
  if (minutes < 0) return '';
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  if (d > 0) return `${d}d ${h}h`;
  return h > 0 ? `${h}h ${minutes % 60}m` : `${minutes}m`;
}

export function formatRelative(iso?: string | null): string {
  if (!iso) return 'Never';
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return 'Just now';
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (seconds < 3600) return rtf.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86400) return rtf.format(-Math.floor(seconds / 3600), 'hour');
  if (seconds < 30 * 86400) return rtf.format(-Math.floor(seconds / 86400), 'day');
  return formatDate(iso);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export interface DroppedFileEntry {
  file: File;
  relativeDir: string; // e.g. "MyFolder/sub" or ""
}

// Recursively extracts files and nested subfolders from a browser DataTransfer drop event
export async function extractDroppedItems(dataTransfer: DataTransfer): Promise<DroppedFileEntry[]> {
  const results: DroppedFileEntry[] = [];
  const items = Array.from(dataTransfer.items || []);

  const webkitEntries = items
    .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
    .filter((e): e is FileSystemEntry => e !== null);

  if (webkitEntries.length === 0) {
    for (const f of Array.from(dataTransfer.files || [])) {
      results.push({ file: f, relativeDir: '' });
    }
    return results;
  }

  async function traverse(entry: FileSystemEntry, parentDir: string): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(resolve, reject);
      });
      results.push({ file, relativeDir: parentDir });
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const nextDir = parentDir ? `${parentDir}/${entry.name}` : entry.name;
      const reader = dirEntry.createReader();
      const childEntries: FileSystemEntry[] = [];

      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
        if (!batch || batch.length === 0) break;
        childEntries.push(...batch);
      }

      for (const child of childEntries) {
        await traverse(child, nextDir);
      }
    }
  }

  for (const rootEntry of webkitEntries) {
    await traverse(rootEntry, '');
  }
  return results;
}

export function permissionRank(perm?: string): number {
  switch (perm) {
    case 'owner':
      return 5;
    case 'manager':
      return 4;
    case 'editor':
      return 3;
    case 'uploader':
      return 2;
    case 'viewer':
      return 1;
    default:
      return 0;
  }
}

export function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
}
