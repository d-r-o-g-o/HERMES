import React from 'react';
import {
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileCog,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
} from 'lucide-react';

interface Visual {
  Icon: React.ComponentType<{ className?: string }>;
  tint: string;
  tile: string;
  label: string;
}

const EXT = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'tiff'],
  video: ['mp4', 'mkv', 'mov', 'avi', 'webm'],
  audio: ['mp3', 'wav', 'flac', 'ogg', 'm4a'],
  archive: ['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'xz', 'bz2', 'iso', 'img', 'vmdk', 'ova', 'qcow2'],
  code: ['go', 'rs', 'py', 'ts', 'tsx', 'js', 'jsx', 'c', 'cpp', 'h', 'hpp', 'cs', 'java', 'sh', 'ps1', 'json', 'yaml', 'yml', 'toml', 'sql', 'html', 'css', 'xml', 'asm'],
  sheet: ['csv', 'xls', 'xlsx', 'ods'],
  binary: ['exe', 'dll', 'sys', 'bin', 'so', 'elf', 'msi', 'apk', 'deb', 'rpm', 'dmg'],
  doc: ['doc', 'docx', 'md', 'txt', 'rtf', 'log', 'odt'],
};

export function fileVisual(name: string, mime: string, nodeType: 'folder' | 'file'): Visual {
  if (nodeType === 'folder') {
    return { Icon: Folder, tint: 'text-amber-300', tile: 'bg-amber-400/10 ring-amber-300/20', label: 'Folder' };
  }
  const ext = (name.includes('.') ? name.split('.').pop() || '' : '').toLowerCase();
  const m = mime || '';

  if (m === 'application/pdf' || ext === 'pdf')
    return { Icon: FileText, tint: 'text-rose-300', tile: 'bg-rose-400/10 ring-rose-300/20', label: 'PDF' };
  if (m.startsWith('image/') || EXT.image.includes(ext))
    return { Icon: FileImage, tint: 'text-fuchsia-300', tile: 'bg-fuchsia-400/10 ring-fuchsia-300/20', label: 'Image' };
  if (m.startsWith('video/') || EXT.video.includes(ext))
    return { Icon: FileVideo, tint: 'text-sky-300', tile: 'bg-sky-400/10 ring-sky-300/20', label: 'Video' };
  if (m.startsWith('audio/') || EXT.audio.includes(ext))
    return { Icon: FileAudio, tint: 'text-violet-300', tile: 'bg-violet-400/10 ring-violet-300/20', label: 'Audio' };
  if (EXT.archive.includes(ext) || m.includes('zip') || m.includes('iso9660'))
    return { Icon: FileArchive, tint: 'text-orange-300', tile: 'bg-orange-400/10 ring-orange-300/20', label: 'Archive' };
  if (EXT.binary.includes(ext))
    return { Icon: FileCog, tint: 'text-red-300', tile: 'bg-red-400/10 ring-red-300/20', label: 'Binary' };
  if (EXT.code.includes(ext))
    return { Icon: FileCode, tint: 'text-emerald-300', tile: 'bg-emerald-400/10 ring-emerald-300/20', label: 'Source' };
  if (EXT.sheet.includes(ext))
    return { Icon: FileSpreadsheet, tint: 'text-green-300', tile: 'bg-green-400/10 ring-green-300/20', label: 'Spreadsheet' };
  if (EXT.doc.includes(ext) || m.startsWith('text/'))
    return { Icon: FileText, tint: 'text-blue-300', tile: 'bg-blue-400/10 ring-blue-300/20', label: 'Document' };
  return { Icon: File, tint: 'text-slate-300', tile: 'bg-white/[0.05] ring-white/10', label: 'File' };
}

export const FileTile: React.FC<{
  name: string;
  mime: string;
  nodeType: 'folder' | 'file';
  size?: 'sm' | 'md' | 'lg';
}> = ({ name, mime, nodeType, size = 'md' }) => {
  const v = fileVisual(name, mime, nodeType);
  const box = size === 'lg' ? 'w-12 h-12 rounded-xl' : size === 'sm' ? 'w-7 h-7 rounded-md' : 'w-9 h-9 rounded-lg';
  const icon = size === 'lg' ? 'w-6 h-6' : size === 'sm' ? 'w-3.5 h-3.5' : 'w-[18px] h-[18px]';
  return (
    <div className={`${box} ${v.tile} ring-1 ring-inset flex items-center justify-center shrink-0`}>
      <v.Icon className={`${icon} ${v.tint}`} />
    </div>
  );
};

export const BrandMark: React.FC<{ size?: 'sm' | 'lg' }> = ({ size = 'sm' }) => {
  const dim = size === 'lg' ? 'w-11 h-11 rounded-xl' : 'w-9 h-9 rounded-[10px]';
  const svg = size === 'lg' ? 22 : 18;
  return (
    <div
      className={`${dim} relative flex items-center justify-center bg-gradient-to-br from-indigo-400 via-indigo-500 to-violet-600 shadow-glow shrink-0`}
    >
      <svg width={svg} height={svg} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M6 4v16M18 4v16M6 12h12" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M18 7.5l3.2-2.2M18 10.5l3.2-1.4" stroke="white" strokeOpacity="0.75" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </div>
  );
};

export const Avatar: React.FC<{ name: string; size?: 'sm' | 'md' }> = ({ name, size = 'md' }) => {
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join('') || '?';
  const palette = [
    'from-indigo-400 to-violet-500',
    'from-emerald-400 to-teal-500',
    'from-amber-400 to-orange-500',
    'from-sky-400 to-blue-500',
    'from-pink-400 to-rose-500',
  ];
  const idx = name.split('').reduce((a, c) => a + c.charCodeAt(0), 0) % palette.length;
  const dim = size === 'sm' ? 'w-7 h-7 text-[11px]' : 'w-9 h-9 text-[13px]';
  return (
    <div
      className={`${dim} rounded-full bg-gradient-to-br ${palette[idx]} flex items-center justify-center font-semibold text-white shrink-0 ring-2 ring-slate-950`}
    >
      {initials}
    </div>
  );
};
