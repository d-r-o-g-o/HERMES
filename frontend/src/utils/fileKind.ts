export type FileKind =
  | 'folder'
  | 'pdf'
  | 'image'
  | 'video'
  | 'audio'
  | 'archive'
  | 'binary'
  | 'code'
  | 'sheet'
  | 'document'
  | 'file';

const EXT: Partial<Record<FileKind, string[]>> = {
  pdf: ['pdf'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'tiff'],
  video: ['mp4', 'mkv', 'mov', 'avi', 'webm'],
  audio: ['mp3', 'wav', 'flac', 'ogg', 'm4a'],
  archive: ['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'xz', 'bz2', 'iso', 'img', 'vmdk', 'ova', 'qcow2'],
  binary: ['exe', 'dll', 'sys', 'bin', 'so', 'elf', 'msi', 'apk', 'deb', 'rpm', 'dmg'],
  code: ['go', 'rs', 'py', 'ts', 'tsx', 'js', 'jsx', 'c', 'cpp', 'h', 'hpp', 'cs', 'java', 'sh', 'ps1', 'json', 'yaml', 'yml', 'toml', 'sql', 'html', 'css', 'xml', 'asm'],
  sheet: ['csv', 'xls', 'xlsx', 'ods'],
  document: ['doc', 'docx', 'md', 'txt', 'rtf', 'log', 'odt'],
};

export const KIND_LABEL: Record<FileKind, string> = {
  folder: 'Folder',
  pdf: 'PDF',
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  archive: 'Archive',
  binary: 'Binary',
  code: 'Source',
  sheet: 'Spreadsheet',
  document: 'Document',
  file: 'File',
};

export function fileExt(name: string): string {
  return name.includes('.') ? (name.split('.').pop() || '').toLowerCase() : '';
}

export function fileKind(name: string, mime: string, nodeType: 'folder' | 'file'): FileKind {
  if (nodeType === 'folder') return 'folder';
  const ext = fileExt(name);
  for (const [kind, exts] of Object.entries(EXT)) {
    if (exts!.includes(ext)) return kind as FileKind;
  }
  const m = mime || '';
  if (m === 'application/pdf') return 'pdf';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m.includes('zip') || m.includes('iso9660')) return 'archive';
  if (m.startsWith('text/')) return 'document';
  return 'file';
}

export type SearchFilter = 'all' | 'folders' | 'audio' | 'archives' | 'pdfs' | 'media' | 'documents';

export const SEARCH_FILTERS: Array<{ id: SearchFilter; label: string; kinds: FileKind[] | null }> = [
  { id: 'all', label: 'All', kinds: null },
  { id: 'folders', label: 'Folders', kinds: ['folder'] },
  { id: 'audio', label: 'Audio', kinds: ['audio'] },
  { id: 'archives', label: 'Archives', kinds: ['archive'] },
  { id: 'pdfs', label: 'PDFs', kinds: ['pdf'] },
  { id: 'media', label: 'Images & Video', kinds: ['image', 'video'] },
  { id: 'documents', label: 'Documents', kinds: ['document', 'sheet', 'code'] },
];
