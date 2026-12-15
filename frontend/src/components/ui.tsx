import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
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
  X,
} from 'lucide-react';
import { copyToClipboard } from '../utils/format';
import { fileKind, type FileKind } from '../utils/fileKind';

// --- Brand -------------------------------------------------------------------

const VAULT_OUTER =
  'M24.95 1.05L43.4 11.7L38.4 14.59L24.95 6.82ZM44.35 13.35L44.35 34.65L39.35 31.77L39.35 16.23ZM43.4 36.3L24.95 46.95L24.95 41.18L38.4 33.41ZM23.05 46.95L4.6 36.3L9.6 33.41L23.05 41.18ZM3.65 34.65L3.65 13.35L8.65 16.23L8.65 31.77ZM4.6 11.7L23.05 1.05L23.05 6.82L9.6 14.59Z';
const VAULT_INNER =
  'M24.95 9.95L35.69 16.15L30.99 18.87L24.95 15.38ZM36.64 17.8L36.64 30.2L31.94 27.49L31.94 20.51ZM35.69 31.85L24.95 38.05L24.95 32.62L30.99 29.13ZM23.05 38.05L12.31 31.85L17.01 29.13L23.05 32.62ZM11.36 30.2L11.36 17.8L16.06 20.51L16.06 27.49ZM12.31 16.15L23.05 9.95L23.05 15.38L17.01 18.87Z';

/** Segmented hexagonal vault mark. */
export const BrandMark: React.FC<{ size?: number; className?: string }> = ({ size = 28, className = '' }) => (
  <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className={`shrink-0 ${className}`}>
    <path d={VAULT_OUTER} fill="#2D8B8B" />
    <path d={VAULT_INNER} fill="#F0F4F8" />
  </svg>
);

export const Wordmark: React.FC = () => (
  <span className="text-lg font-bold uppercase tracking-[0.16em] text-ink">Hermes</span>
);

// --- File visuals ------------------------------------------------------------

const KIND_ICON: Record<FileKind, React.ComponentType<{ className?: string }>> = {
  folder: Folder,
  pdf: FileText,
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  archive: FileArchive,
  binary: FileCog,
  code: FileCode,
  sheet: FileSpreadsheet,
  document: FileText,
  file: File,
};

export const FileIcon: React.FC<{
  name: string;
  mime: string;
  nodeType: 'folder' | 'file';
  className?: string;
}> = ({ name, mime, nodeType, className = 'w-5 h-5' }) => {
  const kind = fileKind(name, mime, nodeType);
  const Icon = KIND_ICON[kind];
  return <Icon className={`${className} ${kind === 'folder' ? 'text-brand-hover' : 'text-ink-sub'}`} />;
};

export const FileTile: React.FC<{ name: string; mime: string; nodeType: 'folder' | 'file' }> = (props) => (
  <span className="w-8 h-8 rounded-md bg-elevated border border-line flex items-center justify-center shrink-0">
    <FileIcon {...props} className="w-[18px] h-[18px]" />
  </span>
);

export const Avatar: React.FC<{ name: string; src?: string | null; size?: number }> = ({ name, src, size = 32 }) => {
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join('') || '?';
  return (
    <span
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.36)) }}
      className="rounded-full overflow-hidden bg-elevated border border-line flex items-center justify-center font-semibold text-brand-hover shrink-0"
    >
      {src ? <img src={src} alt="" className="w-full h-full object-cover" /> : initials}
    </span>
  );
};

// --- Small display primitives ------------------------------------------------

export type Tone = 'brand' | 'ok' | 'warn' | 'danger' | 'neutral';

const PILL_TONE: Record<Tone, string> = {
  brand: 'bg-brand/[0.14] border-brand/40 text-brand-hover',
  ok: 'bg-ok/[0.12] border-ok/40 text-ok',
  warn: 'bg-warn/[0.12] border-warn/40 text-warn',
  danger: 'bg-danger/[0.12] border-danger/40 text-danger',
  neutral: 'bg-elevated border-line text-ink-sub',
};

export const Pill: React.FC<{ tone?: Tone; title?: string; className?: string; children: React.ReactNode }> = ({
  tone = 'neutral',
  title,
  className = '',
  children,
}) => (
  <span title={title} className={`pill ${PILL_TONE[tone]} ${className}`}>
    {children}
  </span>
);

export const Alert: React.FC<{ tone?: 'danger' | 'ok' | 'neutral'; children: React.ReactNode; className?: string }> = ({
  tone = 'danger',
  children,
  className = '',
}) => {
  const styles = {
    danger: 'bg-danger/[0.12] border-danger/40 text-danger',
    ok: 'bg-ok/[0.12] border-ok/40 text-ok',
    neutral: 'bg-surface border-line text-ink-sub',
  }[tone];
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`px-3.5 py-2.5 rounded-md border text-sm flex items-start gap-2.5 ${styles} ${className}`}
    >
      {tone === 'danger' && <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
};

export const Spinner: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <span
    aria-hidden="true"
    className={`inline-block rounded-full border-2 border-current border-r-transparent animate-spin ${className}`}
  />
);

export const EmptyState: React.FC<{
  icon: React.ReactNode;
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  tall?: boolean;
}> = ({ icon, title, children, action, tall }) => (
  <div
    className={`${tall ? 'min-h-[420px]' : 'min-h-[260px]'} px-6 py-10 rounded-lg border border-dashed border-line bg-surface flex flex-col items-center justify-center text-center`}
  >
    <div className="w-12 h-12 mb-4 rounded-lg bg-elevated border border-line flex items-center justify-center text-ink-sub">
      {icon}
    </div>
    <p className="text-[15px] leading-5 font-semibold text-ink">{title}</p>
    {children && <p className="mt-2 max-w-md text-sm text-ink-mute">{children}</p>}
    {action && <div className="mt-5">{action}</div>}
  </div>
);

/** Copies `text` and confirms in place for two seconds. */
export const CopyButton: React.FC<{
  text: string;
  label?: string;
  title?: string;
  className?: string;
  children?: React.ReactNode;
}> = ({ text, label, title = 'Copy', className = 'icon-btn', children }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      title={title}
      aria-label={label ? undefined : title}
      className={className}
      onClick={async (e) => {
        e.stopPropagation();
        if (!(await copyToClipboard(text))) return;
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 2000);
      }}
    >
      {children}
      {copied ? <Check className="w-3.5 h-3.5 text-ok shrink-0" /> : <Copy className="w-3.5 h-3.5 shrink-0" />}
      {label && <span>{copied ? 'Copied' : label}</span>}
    </button>
  );
};

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: string; icon?: React.ReactNode; hideLabel?: boolean }>;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-[34px] p-0.5 rounded-md bg-elevated border border-line">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          title={o.label}
          aria-label={o.label}
          onClick={() => onChange(o.value)}
          className={`px-2.5 rounded-[4px] inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
            value === o.value ? 'bg-brand text-white' : 'text-ink-sub hover:text-ink'
          }`}
        >
          {o.icon}
          {!o.hideLabel && <span>{o.label}</span>}
        </button>
      ))}
    </div>
  );
}

export const PageHeader: React.FC<{ title: React.ReactNode; subtitle?: React.ReactNode; children?: React.ReactNode }> = ({
  title,
  subtitle,
  children,
}) => (
  <div className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
    <div className="min-w-0">
      <h1 className="text-xl font-semibold tracking-[-0.01em] text-ink flex items-center gap-2.5">{title}</h1>
      {subtitle && <p className="mt-1 text-sm text-ink-sub max-w-3xl">{subtitle}</p>}
    </div>
    {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
  </div>
);

export const ProgressBar: React.FC<{ value: number; tone?: 'brand' | 'ok' | 'warn' | 'danger'; label?: string }> = ({
  value,
  tone = 'brand',
  label,
}) => {
  const color = { brand: 'bg-brand', ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger' }[tone];
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      className="w-full h-1 rounded-full bg-line overflow-hidden"
    >
      <div className={`h-full rounded-full transition-[width] duration-150 ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
};

export function quotaTone(pct: number): 'brand' | 'warn' | 'danger' {
  return pct > 95 ? 'danger' : pct > 80 ? 'warn' : 'brand';
}

// --- Overlays ----------------------------------------------------------------

// Only the topmost overlay reacts to Escape, so a confirmation opened over a modal closes first.
const overlayStack: symbol[] = [];

export function useOverlay(onClose: () => void, active = true) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const id = Symbol('overlay');
    overlayStack.push(id);
    const previouslyFocused = document.activeElement as HTMLElement | null;
    if (ref.current && !ref.current.contains(document.activeElement)) ref.current.focus();

    const onKey = (e: KeyboardEvent) => {
      if (overlayStack[overlayStack.length - 1] !== id) return;
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        closeRef.current();
      } else if (e.key === 'Tab' && ref.current) {
        const focusable = Array.from(
          ref.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), audio, video, [tabindex="0"]'
          )
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const current = document.activeElement;
        if (e.shiftKey && (current === first || current === ref.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && current === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      overlayStack.splice(overlayStack.indexOf(id), 1);
      previouslyFocused?.focus?.();
    };
  }, [active]);

  return ref;
}

export const Modal: React.FC<{
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  onClose: () => void;
  width?: number;
  children: React.ReactNode;
  footer?: React.ReactNode;
}> = ({ title, subtitle, onClose, width = 520, children, footer }) => {
  const ref = useOverlay(onClose);
  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        tabIndex={-1}
        style={{ maxWidth: width }}
        className="w-full max-h-[90vh] flex flex-col bg-modal border border-line rounded-xl shadow-overlay outline-none"
      >
        <div className="px-5 py-4 border-b border-line flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-ink break-words">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-ink-sub">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="icon-btn -mr-1.5 -mt-1" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
        {footer && <div className="px-5 py-4 border-t border-line flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
};
