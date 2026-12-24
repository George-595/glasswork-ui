import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useState,
} from 'react';
import { Icon } from '../../icons/Icon';
import { cn } from '../../lib/cn';
import { Checkbox } from '../checkbox';
import { Menu, type MenuItem } from '../menu';
import { SkeletonTable } from '../skeleton';
import { TableCell, TableHead, TableRow } from '../ui/table';
import { type Column, type Density, field, plain } from './table-core';
import type { DataTableApi } from './useDataTable';

/* The pieces DataTableView is drawn from: the pinned-column layout, the virtual window, column
   resizing, and the header, body and footer cells. Internal to the data table. */

const end = <T,>(c: Column<T>) => c.align === 'end' && 'text-right tabular-nums';

/* Clicks that belong to a control inside the row (a checkbox, a link, a
   menu) are not the row being opened. */
const INTERACTIVE = 'a,button,input,select,textarea,label,[role="menuitem"],[role="checkbox"]';

/* The row height a virtual table assumes, by density (one line of 14px text plus padding). */
const ROW_PX: Record<Density, number> = { compact: 37, normal: 45, comfortable: 57 };
const OVERSCAN = 6;

/** How a column's cells sit: the sticky offset of a pinned column and its fixed width. */
export interface ColumnLayout {
  /** Every column's drawn width, for the resize handles' aria-valuenow. */
  drawn: Record<string, number>;
  pinned: ReadonlySet<string>;
  pinCls: (key: string, head?: boolean) => string | false;
  /** The nth column before the row's own (checkbox, details): it stays beside the pinned ones. */
  leadCls: (head?: boolean) => string | false;
  leadStyle: (n: number) => CSSProperties | undefined;
  colStyle: (key: string, head?: boolean) => CSSProperties | undefined;
}

/* Pinned columns are sticky; each one's inline-start offset is the width of everything
   before it (the lead columns and earlier pins), measured from the header row. */
export function useColumnLayout<T>(
  headRow: RefObject<HTMLTableRowElement | null>,
  columns: readonly Column<T>[],
  widths: Record<string, number>,
  pinned: readonly string[],
  resizable: boolean,
): ColumnLayout {
  const [offsets, setOffsets] = useState<Record<string, number>>({});
  const [leads, setLeads] = useState<readonly number[]>([]);
  const [drawn, setDrawn] = useState<Record<string, number>>({});
  const pinKey = pinned.join(',');
  const widthKey = `${JSON.stringify(widths)}|${columns.map((c) => c.key).join(',')}`;
  useLayoutEffect(() => {
    void widthKey;
    const row = headRow.current;
    if (!row || (pinKey === '' && !resizable)) return;
    const pins = new Set(pinKey.split(','));
    const measure = () => {
      const next: Record<string, number> = {};
      const all: Record<string, number> = {};
      const before: number[] = [];
      let x = 0;
      let pinning = pinKey !== '';
      for (const th of Array.from(row.children) as HTMLElement[]) {
        const key = th.dataset.col;
        const w = th.getBoundingClientRect().width;
        if (key !== undefined) all[key] = Math.round(w);
        if (key !== undefined && !pins.has(key)) pinning = false;
        if (pinning && key === undefined) before.push(x);
        if (pinning && key !== undefined) next[key] = x;
        x += w;
      }
      setOffsets(next);
      setLeads(before);
      setDrawn(all);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => ro.disconnect();
  }, [headRow, pinKey, widthKey, resizable]);
  const lastPin = pinned.filter((k) => columns.some((c) => c.key === k)).at(-1);
  const pinnedKeys = new Set(pinned);
  const stuck = (head: boolean) => cn('sticky z-[2] bg-surface-solid', head && 'z-[3]');
  const pinCls = (key: string, head = false) =>
    pinnedKeys.has(key) &&
    cn(stuck(head), key === lastPin && 'border-0 border-e border-solid border-border-strong');
  const leadCls = (head = false) => lastPin !== undefined && stuck(head);
  const leadStyle = (n: number): CSSProperties | undefined =>
    lastPin === undefined ? undefined : { insetInlineStart: leads[n] ?? 0 };
  const colStyle = (key: string, head = false): CSSProperties | undefined => {
    const w = widths[key];
    const off = offsets[key];
    if (w === undefined && off === undefined) return undefined;
    return {
      ...(w !== undefined && head ? { width: w, minWidth: w, maxWidth: w } : {}),
      ...(w !== undefined && !head ? { maxWidth: w } : {}),
      ...(off !== undefined ? { insetInlineStart: off } : {}),
    };
  };
  return { drawn, pinned: pinnedKeys, pinCls, colStyle, leadCls, leadStyle };
}

export interface VirtualWindow {
  first: number;
  last: number;
  rowPx: number;
  onScroll: ((e: { currentTarget: HTMLElement }) => void) | undefined;
}

/* Virtual rows: only the window in view (plus a few) is in the DOM; spacer rows keep the
   scroll height. aria-rowcount and aria-rowindex tell assistive tech the real size. */
export function useVirtualWindow(
  virtual: { height: number; rowHeight?: number } | undefined,
  density: Density,
  count: number,
): VirtualWindow {
  const [scrollTop, setScrollTop] = useState(0);
  const rowPx = virtual?.rowHeight ?? ROW_PX[density];
  if (!virtual) return { first: 0, last: count, rowPx, onScroll: undefined };
  return {
    first: Math.max(0, Math.floor(scrollTop / rowPx) - OVERSCAN),
    last: Math.min(count, Math.ceil((scrollTop + virtual.height) / rowPx) + OVERSCAN),
    rowPx,
    onScroll: (e) => setScrollTop(e.currentTarget.scrollTop),
  };
}

/** A column's width by dragging its handle, or by the arrow keys on it (Shift for bigger steps). */
export function useColumnResize<T>(table: DataTableApi<T>, widths: Record<string, number>) {
  const startResize = (key: string) => (e: PointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    const th = e.currentTarget.parentElement;
    const from = th?.getBoundingClientRect().width ?? widths[key] ?? 120;
    const x0 = e.clientX;
    const target = e.currentTarget;
    target.setPointerCapture?.(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => table.setColumnWidth(key, from + ev.clientX - x0);
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };
  const keyResize = (key: string) => (e: KeyboardEvent<HTMLSpanElement>) => {
    const step = e.shiftKey ? 48 : 16;
    const now = widths[key] ?? e.currentTarget.parentElement?.getBoundingClientRect().width ?? 120;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      table.setColumnWidth(key, now + (e.key === 'ArrowRight' ? step : -step));
    }
  };
  return { startResize, keyResize };
}

export function LoadingTable({
  captionId,
  caption,
  rows,
  columns,
}: {
  captionId: string;
  caption: string;
  rows: number;
  columns: number;
}) {
  return (
    <>
      <div
        id={captionId}
        className="ui-table-caption px-3.5 pt-3 pb-2 font-sans text-[15px] font-semibold leading-[1.3] text-fg"
      >
        {caption}
      </div>
      <SkeletonTable
        rows={rows}
        columns={columns}
        className="rounded-none border-0 bg-transparent [box-shadow:none]"
      />
      <p role="status" className="sr-only">
        Loading {caption}
      </p>
    </>
  );
}

/** The header checkbox: every row that passes the filters, or this page's rows (always this
    page's in a server-driven table). */
export function SelectAllHead<T>({
  table,
  layout,
  scope,
  pageCount,
}: {
  table: DataTableApi<T>;
  layout: ColumnLayout;
  scope: 'filtered' | 'page';
  pageCount: number;
}) {
  const { selection } = table;
  const page = scope === 'page';
  const allOn = page ? selection.pageAllSelected : selection.allSelected;
  const someOn = page ? selection.pageSomeSelected : selection.someSelected;
  // a server-driven table only holds this page's rows, so those are the ones it can select
  const count = page || table.manual ? pageCount : table.rowCount;
  return (
    <TableHead
      scope="col"
      style={layout.leadStyle(0)}
      className={cn('ui-table-select w-[1%] pe-0', layout.leadCls(true))}
    >
      <Checkbox
        aria-label={`Select all ${count} rows`}
        checked={allOn}
        indeterminate={someOn && !allOn}
        disabled={count === 0}
        onChange={(e) =>
          page ? selection.selectPage(e.target.checked) : selection.selectAll(e.target.checked)
        }
      />
    </TableHead>
  );
}

export function ExpandHead({ layout, place }: { layout: ColumnLayout; place: number }) {
  return (
    <TableHead
      scope="col"
      style={layout.leadStyle(place)}
      className={cn('ui-table-expand w-[1%] pe-0', layout.leadCls(true))}
    >
      <span className="sr-only">Details</span>
    </TableHead>
  );
}

export function HiddenHead({ children }: { children: ReactNode }) {
  return (
    <TableHead scope="col" className="w-[1%]">
      <span className="sr-only">{children}</span>
    </TableHead>
  );
}

type SortInfo = ReturnType<DataTableApi<unknown>['sortInfo']>;

function sortIcon(info: SortInfo) {
  if (!info) return 'arrow-up-down';
  return info.dir === 'asc' ? 'arrow-up' : 'arrow-down';
}

function ariaSortOf(info: SortInfo) {
  if (!info) return undefined;
  return info.dir === 'asc' ? 'ascending' : 'descending';
}

function SortButton<T>({
  table,
  column: c,
  info,
}: {
  table: DataTableApi<T>;
  column: Column<T>;
  info: SortInfo;
}) {
  const multi = table.state.sort.length > 1;
  return (
    <button
      type="button"
      className={cn(
        'ui-sort -mx-1.5 -my-1 inline-flex min-h-6 pointer-coarse:min-h-12 cursor-pointer items-center gap-1 rounded-xs border-0 bg-transparent px-1.5 py-1 [font:inherit] text-inherit hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]',
        info && 'text-fg',
        c.align === 'end' && 'flex-row-reverse',
      )}
      onClick={(e) => table.sortBy(c.key, e.shiftKey)}
    >
      {c.header}
      <Icon name={sortIcon(info)} size={13} />
      {info && multi && (
        <>
          <span aria-hidden="true" className="tabular-nums">
            {info.rank}
          </span>
          <span className="sr-only">, sort priority {info.rank}</span>
        </>
      )}
    </button>
  );
}

function PinButton({
  header,
  pressed,
  onToggle,
}: {
  header: ReactNode;
  pressed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={`Pin ${header}`}
      onClick={onToggle}
      className={cn(
        'inline-grid size-6 pointer-coarse:size-12 shrink-0 cursor-pointer place-items-center rounded-xs border-0 bg-transparent p-0 text-fg-subtle hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]',
        'aria-pressed:text-brand pointer-fine:opacity-0 pointer-fine:group-hover/th:opacity-100 pointer-fine:focus-visible:opacity-100 pointer-fine:aria-pressed:opacity-100',
      )}
    >
      <Icon name="pin" size={12} />
    </button>
  );
}

function ResizeHandle({
  header,
  now,
  min,
  onPointerDown,
  onKeyDown,
}: {
  header: ReactNode;
  now: number;
  min: number;
  onPointerDown: (e: PointerEvent<HTMLSpanElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLSpanElement>) => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot take focus or be dragged; a focusable separator is the APG window splitter
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${header} column`}
      aria-valuenow={Math.round(now)}
      aria-valuemin={min}
      aria-valuemax={960}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      className="ui-col-resize absolute inset-y-1 end-0 z-[1] w-3 translate-x-1/2 cursor-col-resize touch-none rounded-xs after:absolute after:inset-y-1 after:start-1/2 after:w-0.5 after:-translate-x-1/2 after:rounded-full after:bg-border after:content-[''] hover:after:bg-primary focus-visible:outline-none focus-visible:after:bg-primary focus-visible:[box-shadow:var(--ring)]"
    />
  );
}

/** One column's header: its name (a sort button when sortable), Pin, and the resize handle. */
export function ColumnHead<T>({
  table,
  column: c,
  layout,
  density,
  resizable,
  pinnable,
  resize,
}: {
  table: DataTableApi<T>;
  column: Column<T>;
  layout: ColumnLayout;
  density: Density;
  resizable: boolean;
  pinnable: boolean;
  resize: ReturnType<typeof useColumnResize<T>>;
}) {
  const info = table.sortInfo(c.key);
  const width = table.state.widths[c.key] ?? layout.drawn[c.key] ?? c.width ?? c.minWidth ?? 64;
  return (
    <TableHead
      scope="col"
      data-col={c.key}
      data-align={c.align}
      aria-sort={ariaSortOf(info)}
      style={layout.colStyle(c.key, true)}
      className={cn(
        density === 'compact' && 'h-9',
        end(c),
        (resizable || pinnable) && 'group/th relative',
        layout.pinCls(c.key, true),
      )}
    >
      <span
        className={cn(
          'inline-flex max-w-full items-center gap-1',
          c.align === 'end' && 'flex-row-reverse',
        )}
      >
        {c.sortable ? <SortButton table={table} column={c} info={info} /> : c.header}
        {pinnable && (
          <PinButton
            header={c.header}
            pressed={layout.pinned.has(c.key)}
            onToggle={() => table.togglePinned(c.key)}
          />
        )}
      </span>
      {resizable && (
        <ResizeHandle
          header={c.header}
          now={width}
          min={c.minWidth ?? 64}
          onPointerDown={resize.startResize(c.key)}
          onKeyDown={resize.keyResize(c.key)}
        />
      )}
    </TableHead>
  );
}

/** A spacer row that keeps a virtual table's scroll height for the rows not drawn. */
export function SpacerRow({ height }: { height: number }) {
  if (height <= 0) return null;
  // biome-ignore lint/a11y/noAriaHiddenOnFocusable: an empty spacer row that only holds the scroll height
  return <tr aria-hidden="true" style={{ height }} className="border-0" />;
}

export function EmptyRow({ span, children }: { span: number; children: ReactNode }) {
  return (
    <TableRow>
      <TableCell className="ui-table-empty px-3.5 py-6 text-center text-fg-subtle" colSpan={span}>
        {children}
      </TableCell>
    </TableRow>
  );
}

export interface RowOptions<T> {
  table: DataTableApi<T>;
  columns: readonly Column<T>[];
  layout: ColumnLayout;
  pad: string;
  span: number;
  uid: string;
  selectable: boolean;
  renderExpanded: ((row: T) => ReactNode) | undefined;
  onRowClick: ((row: T) => void) | undefined;
  rowOpenButton: boolean;
  rowActions: ((row: T) => readonly MenuItem[]) | undefined;
}

function ExpandCell({
  open,
  detailId,
  name,
  pad,
  layout,
  place,
  onToggle,
}: {
  open: boolean;
  detailId: string;
  name: string;
  pad: string;
  layout: ColumnLayout;
  place: number;
  onToggle: () => void;
}) {
  return (
    <TableCell
      style={layout.leadStyle(place)}
      className={cn('ui-table-expand w-[1%] pe-0', pad, layout.leadCls())}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? detailId : undefined}
        aria-label={`Details for ${name}`}
        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-xs border-0 bg-transparent p-0 text-fg-muted hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]"
        onClick={onToggle}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
      </button>
    </TableCell>
  );
}

function OpenCell({ name, pad }: { name: string; pad: string }) {
  return (
    <TableCell className={cn('w-[1%]', pad)}>
      <button
        type="button"
        data-row-open=""
        aria-label={`Open ${name}`}
        className="ui-row-open inline-flex min-h-6 pointer-coarse:min-h-12 pointer-coarse:min-w-12 pointer-coarse:justify-center cursor-pointer items-center rounded-xs border-0 bg-transparent px-1.5 [font:var(--t-small)] text-brand underline-offset-4 hover:underline focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]"
      >
        Open
      </button>
    </TableCell>
  );
}

function ActionsCell({
  items,
  name,
  pad,
}: {
  items: readonly MenuItem[] | undefined;
  name: string;
  pad: string;
}) {
  return (
    <TableCell className={cn('ui-row-actions-cell w-[1%]', pad)}>
      {items && items.length > 0 && (
        <Menu
          label={`Actions for ${name}`}
          icon="more"
          iconOnly
          items={items}
          align="end"
          className="ui-row-actions"
        />
      )}
    </TableCell>
  );
}

/** A row's own cells; the first becomes the open button when rows open and there is no Open
    column. */
function DataCells<T>({ row, options: o }: { row: T; options: RowOptions<T> }) {
  const widths = o.table.state.widths;
  return o.columns.map((c, i) => {
    const content = c.cell ? c.cell(row) : plain(field(row, c.key));
    const opener = o.onRowClick && !o.rowOpenButton && i === 0;
    return (
      <TableCell
        key={c.key}
        data-align={c.align}
        style={o.layout.colStyle(c.key)}
        className={cn(
          o.pad,
          end(c),
          !c.wrap && 'whitespace-nowrap',
          c.wrap && 'min-w-48',
          widths[c.key] !== undefined && 'truncate',
          o.layout.pinCls(c.key),
        )}
      >
        {opener ? (
          <button
            type="button"
            data-row-open=""
            className="ui-row-open -mx-1 min-h-6 pointer-coarse:min-h-12 cursor-pointer rounded-xs border-0 bg-transparent px-1 text-left [font:inherit] text-inherit underline-offset-4 hover:underline focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]"
          >
            {content}
          </button>
        ) : (
          content
        )}
      </TableCell>
    );
  });
}

/** One row, and its detail row under it when expanded. */
export function BodyRow<T>({
  row,
  rowIndex,
  options: o,
}: {
  row: T;
  /** aria-rowindex in a virtual table. */
  rowIndex: number | undefined;
  options: RowOptions<T>;
}) {
  const { table } = o;
  const key = table.rowKey(row);
  const on = table.selection.isSelected(key);
  const expandable = o.renderExpanded !== undefined;
  const open = expandable && table.isExpanded(key);
  const name = table.rowLabel(row);
  const detailId = `${o.uid}-detail-${key}`;
  const onRowClick = o.onRowClick;
  const openRow = (e: MouseEvent<HTMLElement>) => {
    const hit = (e.target as Element).closest(INTERACTIVE);
    if (hit && !hit.hasAttribute('data-row-open')) return;
    onRowClick?.(row);
  };
  return (
    <>
      {/* The row is not focusable: the keyboard path to onRowClick is
        the button in the first cell (or the Open button). */}
      <TableRow
        aria-rowindex={rowIndex}
        data-state={on ? 'selected' : undefined}
        data-clickable={onRowClick ? '' : undefined}
        className={cn(
          'hover:bg-hover [&>:first-child]:border-s-3',
          onRowClick && 'cursor-pointer',
          // a selected row gets a leading accent bar, never a wash: a wash pulls
          // coloured cell text (Badge up/down) under 4.5:1; the checkbox and the
          // bar show the state
          on ? '[&>:first-child]:border-s-brand' : '[&>:first-child]:border-s-transparent',
        )}
        onClick={onRowClick ? openRow : undefined}
      >
        {o.selectable && (
          <TableCell
            style={o.layout.leadStyle(0)}
            className={cn('ui-table-select w-[1%] pe-0', o.pad, o.layout.leadCls())}
          >
            <Checkbox
              aria-label={`Select ${name}`}
              checked={on}
              onChange={(e) => table.selection.toggle(key, e.target.checked)}
            />
          </TableCell>
        )}
        {expandable && (
          <ExpandCell
            open={open}
            detailId={detailId}
            name={name}
            pad={o.pad}
            layout={o.layout}
            place={Number(o.selectable)}
            onToggle={() => table.toggleExpanded(key)}
          />
        )}
        <DataCells row={row} options={o} />
        {onRowClick && o.rowOpenButton && <OpenCell name={name} pad={o.pad} />}
        {o.rowActions && <ActionsCell items={o.rowActions(row)} name={name} pad={o.pad} />}
      </TableRow>
      {open && o.renderExpanded && (
        <TableRow id={detailId} className="ui-table-detail">
          <TableCell colSpan={o.span} className="bg-hover px-3.5">
            {o.renderExpanded(row)}
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

/** The rows on the page (only the window in view, in a virtual table). */
export function BodyRows<T>({
  rows,
  win,
  virtual,
  options,
}: {
  rows: readonly T[];
  win: VirtualWindow;
  virtual: boolean;
  options: RowOptions<T>;
}) {
  const shown = virtual ? rows.slice(win.first, win.last) : rows;
  return (
    <>
      {virtual && <SpacerRow height={win.first * win.rowPx} />}
      {shown.map((row, ri) => (
        <BodyRow
          key={options.table.rowKey(row)}
          row={row}
          rowIndex={virtual ? win.first + ri + 2 : undefined}
          options={options}
        />
      ))}
      {virtual && <SpacerRow height={(rows.length - win.last) * win.rowPx} />}
    </>
  );
}

/** The total row, from the columns' `footer` functions. */
export function TableFoot<T>({
  table,
  columns,
  layout,
  pad,
  lead,
  trail,
}: {
  table: DataTableApi<T>;
  columns: readonly Column<T>[];
  layout: ColumnLayout;
  pad: string;
  lead: number;
  trail: number;
}) {
  if (!columns.some((c) => c.footer)) return null;
  return (
    <tfoot className="ui-table-foot border-0 border-t border-solid border-border-strong font-semibold">
      <tr>
        {lead > 0 && (
          <TableCell colSpan={lead} style={layout.leadStyle(0)} className={cn(layout.leadCls())} />
        )}
        {columns.map((c) => (
          <TableCell
            key={c.key}
            data-align={c.align}
            style={layout.colStyle(c.key)}
            className={cn(pad, end(c), layout.pinCls(c.key))}
          >
            {c.footer?.(table.rows)}
          </TableCell>
        ))}
        {trail > 0 && <TableCell colSpan={trail} />}
      </tr>
    </tfoot>
  );
}
