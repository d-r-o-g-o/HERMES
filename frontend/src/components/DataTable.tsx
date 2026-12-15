import React, { useLayoutEffect, useRef, useState } from 'react';

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  width?: number;
  minWidth?: number;
  /** Hidden when the table does not fit its container; lowest number goes first. */
  drop?: number;
  cell: (row: T) => React.ReactNode;
}

interface DataTableProps<T> {
  label: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  empty?: React.ReactNode;
  isSelected?: (row: T) => boolean;
  /** Caps the height and scrolls the body under a pinned header. */
  maxHeight?: number;
  bare?: boolean;
  /** Full-width panel shown under a row; null keeps the row closed. */
  renderExpanded?: (row: T) => React.ReactNode;
}

const columnWidth = <T,>(c: Column<T>) => c.width ?? c.minWidth ?? 120;
const totalWidth = <T,>(cols: Column<T>[]) => cols.reduce((sum, c) => sum + columnWidth(c), 0);

/** Icon-only columns keep their size; every other column takes a proportional share of spare room. */
const ICON_COLUMN_MAX = 64;

function spreadWidths<T>(columns: Column<T>[], available: number): number[] {
  const base = columns.map(columnWidth);
  const flexible = base.filter((w) => w > ICON_COLUMN_MAX).reduce((a, b) => a + b, 0);
  const spare = Number.isFinite(available) ? Math.max(0, available - totalWidth(columns)) : 0;
  return base.map((w) => (w > ICON_COLUMN_MAX ? w + (spare * w) / flexible : w));
}

/** Gives all name blocks the width of the widest one, so icons line up while the group stays centred. */
function alignNameBlocks(table: HTMLElement) {
  table.style.removeProperty('--name-w');
  const widths = Array.from(table.querySelectorAll('.name-block'), (el) => el.getBoundingClientRect().width);
  if (widths.length) table.style.setProperty('--name-w', `${Math.ceil(Math.max(...widths))}px`);
}

function fitColumns<T>(columns: Column<T>[], available: number): Column<T>[] {
  let visible = columns;
  const droppable = columns.filter((c) => c.drop !== undefined).sort((a, b) => a.drop! - b.drop!);
  for (const c of droppable) {
    if (totalWidth(visible) <= available) break;
    visible = visible.filter((v) => v !== c);
  }
  return visible;
}

/**
 * The one table used across the app. Headers and cells are always centred: text via the
 * global th/td rule, multi-part content via the `.cell` flex wrapper.
 */
export function DataTable<T>({
  label,
  columns: allColumns,
  rows,
  rowKey,
  loading,
  empty,
  isSelected,
  maxHeight,
  bare,
  renderExpanded,
}: DataTableProps<T>) {
  const wrapper = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(Infinity);

  useLayoutEffect(() => {
    const el = wrapper.current;
    if (!el) return;
    const measure = () => setAvailable(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const columns = fitColumns(allColumns, available);
  const widths = spreadWidths(columns, available);

  useLayoutEffect(() => {
    const el = wrapper.current;
    if (!el) return;
    alignNameBlocks(el);
    let live = true;
    void document.fonts.ready.then(() => live && alignNameBlocks(el));
    return () => {
      live = false;
    };
  }, [rows, available]);
  const showSkeleton = loading && rows.length === 0;

  return (
    <div
      ref={wrapper}
      className={`overflow-auto ${bare ? 'border border-line rounded-lg' : 'card'}`}
      style={maxHeight ? { maxHeight } : undefined}
    >
      <table className="data-table" aria-label={label} aria-busy={loading} style={{ minWidth: totalWidth(columns) }}>
        <thead className={maxHeight ? 'sticky top-0 z-10' : undefined}>
          <tr>
            {columns.map((c, i) => (
              <th key={c.key} scope="col" style={{ width: widths[i] }}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {showSkeleton
            ? Array.from({ length: 5 }, (_, i) => (
                <tr key={i}>
                  {columns.map((c) => (
                    <td key={c.key}>
                      <div className="skeleton h-3 mx-auto w-3/5" />
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((row) => {
                const panel = renderExpanded?.(row);
                return (
                  <React.Fragment key={rowKey(row)}>
                    <tr className="data-row" data-selected={isSelected?.(row) || undefined}>
                      {columns.map((c) => (
                        <td key={c.key}>
                          <div className="cell">{c.cell(row)}</div>
                        </td>
                      ))}
                    </tr>
                    {panel && (
                      <tr>
                        <td colSpan={columns.length} className="!p-0 !text-left !align-top bg-canvas">
                          {/* Stays within the visible width when the table itself scrolls sideways. */}
                          <div className="sticky left-0" style={{ width: Number.isFinite(available) ? available : undefined }}>
                            {panel}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
          {!loading && rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="!h-[140px] !text-ink-mute">
                {empty || 'Nothing to show.'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
