import React, { useMemo, useState } from 'react';
import type { ActivityDay } from '../types';
import { formatBytes } from '../utils/format';

// Checked for colour-blind separation and contrast against the card surface (#161B22).
export const SERIES = {
  uploads: { label: 'Files uploaded', one: 'file uploaded', many: 'files uploaded', color: '#199E9E' },
  folders: { label: 'Folders created', one: 'folder created', many: 'folders created', color: '#8B6FE0' },
} as const;

const HEIGHT = 220;

const parseDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const shortDay = (day: string) => parseDay(day).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

interface Bucket extends ActivityDay {
  label: string;
}

/** Long ranges are shown per week so the bars stay wide enough to read. */
export function bucketDays(timeline: ActivityDay[]): { buckets: Bucket[]; unit: 'day' | 'week' } {
  if (timeline.length <= 92) return { buckets: timeline.map((d) => ({ ...d, label: shortDay(d.day) })), unit: 'day' };
  const buckets: Bucket[] = [];
  // Counted back from today, so the newest week is always whole.
  for (let end = timeline.length; end > 0; end -= 7) {
    const week = timeline.slice(Math.max(0, end - 7), end);
    const sum = (key: Exclude<keyof ActivityDay, 'day'>) => week.reduce((n, d) => n + d[key], 0);
    buckets.unshift({
      day: week[0].day,
      label: `${shortDay(week[0].day)} – ${shortDay(week[week.length - 1].day)}`,
      uploads: sum('uploads'),
      upload_bytes: sum('upload_bytes'),
      folders: sum('folders'),
      downloads: sum('downloads'),
      deletions: sum('deletions'),
    });
  }
  return { buckets, unit: 'week' };
}

/** Smallest clean axis top (a whole number with whole-number halves) at or above the data. */
function niceMax(max: number): number {
  for (let step = 2; ; step *= 10) {
    for (const top of [step, step * 2, step * 3, step * 5]) if (top >= max) return top;
  }
}

/** Files uploaded and folders created over time, stacked, with a readout on hover or arrow keys. */
export const ActivityChart: React.FC<{ buckets: Bucket[]; unit: 'day' | 'week' }> = ({ buckets, unit }) => {
  const [active, setActive] = useState<number | null>(null);
  const top = useMemo(() => niceMax(Math.max(...buckets.map((b) => b.uploads + b.folders))), [buckets]);
  const tickEvery = Math.ceil(buckets.length / 7);
  const shown = active === null ? null : buckets[active];
  const px = (n: number) => (n === 0 ? 0 : Math.max(2, (n / top) * HEIGHT));

  return (
    <div>
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-sub">
        {Object.values(SERIES).map((s) => (
          <li key={s.label} className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />
            {s.label}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <div className="relative w-8 shrink-0 text-right text-2xs text-ink-mute" style={{ height: HEIGHT }} aria-hidden="true">
          {[top, top / 2, 0].map((v) => (
            <span key={v} className="absolute right-0 translate-y-1/2" style={{ bottom: (v / top) * HEIGHT }}>
              {v.toLocaleString()}
            </span>
          ))}
        </div>
        <div className="flex-1 min-w-0">
          <div
            role="group"
            tabIndex={0}
            aria-label={`Files uploaded and folders created per ${unit}. Use the left and right arrow keys to read each ${unit}.`}
            className="relative rounded-sm"
            style={{ height: HEIGHT }}
            onMouseLeave={() => setActive(null)}
            onBlur={() => setActive(null)}
            onKeyDown={(e) => {
              const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
              if (!step) return;
              e.preventDefault();
              setActive((i) => (i === null ? buckets.length - 1 : Math.min(buckets.length - 1, Math.max(0, i + step))));
            }}
          >
            {[0, 0.5, 1].map((f) => (
              <span key={f} className="absolute inset-x-0 h-px bg-line" style={{ bottom: f * HEIGHT }} />
            ))}
            <div className="absolute inset-0 flex">
              {buckets.map((b, i) => (
                <div
                  key={b.day}
                  data-day={b.day}
                  onMouseEnter={() => setActive(i)}
                  className={`flex-1 min-w-0 h-full px-px flex flex-col items-center justify-end ${active === i ? 'bg-white/[0.06]' : ''}`}
                >
                  {b.folders > 0 && (
                    <span
                      className="w-full max-w-[24px] rounded-t"
                      style={{ height: px(b.folders), background: SERIES.folders.color, marginBottom: b.uploads ? 2 : 0 }}
                    />
                  )}
                  {b.uploads > 0 && (
                    <span
                      className={`w-full max-w-[24px] ${b.folders ? '' : 'rounded-t'}`}
                      style={{ height: px(b.uploads), background: SERIES.uploads.color }}
                    />
                  )}
                </div>
              ))}
            </div>
            {shown && active !== null && (
              <div
                role="status"
                className="absolute z-10 -top-2 px-3 py-2 rounded-md bg-elevated border border-line shadow-overlay text-xs whitespace-nowrap pointer-events-none"
                style={
                  active < buckets.length / 2
                    ? { left: `calc(${((active + 1) / buckets.length) * 100}% + 8px)` }
                    : { right: `calc(${(1 - active / buckets.length) * 100}% + 8px)` }
                }
              >
                <div className="mb-1 text-ink-mute">{shown.label}</div>
                {(['uploads', 'folders'] as const).map((k) => (
                  <div key={k} className="flex items-center gap-2">
                    <span className="w-3 h-0.5 rounded" style={{ background: SERIES[k].color }} />
                    <strong className="text-ink">{shown[k].toLocaleString()}</strong>
                    <span className="text-ink-sub">
                      {shown[k] === 1 ? SERIES[k].one : SERIES[k].many}
                      {k === 'uploads' && shown.upload_bytes > 0 && ` (${formatBytes(shown.upload_bytes)})`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="mt-1.5 relative h-4 text-2xs text-ink-mute" aria-hidden="true">
            {buckets.map((b, i) =>
              (buckets.length - 1 - i) % tickEvery === 0 ? (
                <span
                  key={b.day}
                  className="absolute whitespace-nowrap -translate-x-1/2"
                  style={{ left: `${((i + 0.5) / buckets.length) * 100}%` }}
                >
                  {shortDay(b.day)}
                </span>
              ) : null
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
