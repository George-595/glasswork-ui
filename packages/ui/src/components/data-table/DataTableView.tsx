import { type ReactNode, type Ref, useEffect, useId, useRef, useState } from 'react';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { cn } from '../../lib/cn';
import type { MenuItem } from '../menu';
import { Table, TableBody, TableCaption, TableHeader, TableRow } from '../ui/table';
import type { Density } from './table-core';
import type { DataTableApi } from './useDataTable';
import {
  BodyRows,
  ColumnHead,
  type ColumnLayout,
  EmptyRow,
  ExpandHead,
  HiddenHead,
  LoadingTable,
  type RowOptions,
  SelectAllHead,
  TableFoot,
  useColumnLayout,
  useColumnResize,
  useVirtualWindow,
} from './view-parts';

/* DataTableView — the <table> itself, drawn from what useDataTable returns.

   - A real table with a visible caption, in a focusable, labelled scroll
     region (so a keyboard user can scroll a wide table). The region sits in a
     frame that draws the border, the radius and, in the glass skin, the
     translucent glass (no backdrop filter: it scrolls with the page, lens
     off). The frame does not scroll, so the glass stays in place while the
     table moves sideways under it; drawn on the scroller itself, its layers
     scrolled away with the content (12 Dec 2026, George's iPhone).
   - Cells keep to one line (a date or a sum never breaks over three), so a
     table wider than its frame scrolls sideways inside it, never the page.
     The edge with more to see fades out, so the scroller is discoverable.
     A column of long prose opts back into wrapping with `wrap`.
   - Sortable headers are buttons; a sorted <th> carries aria-sort. With
     several sort keys, each button also says its place ("sort priority 2").
   - Selection: a checkbox per row, named after the row; the header checkbox
     selects every row that passes the filters and goes mixed for some.
   - Expandable rows: a disclosure button per row with aria-expanded and
     aria-controls; the detail row follows its row.
   - Clickable rows: the row is not focusable. The first cell's content
     becomes a button (or `rowOpenButton` adds a trailing "Open" button, for
     a first cell that already holds a link), and a mouse click anywhere on
     the row does the same. No nested interactive controls either way.
   - Row actions: the kit Menu in a last column, named after the row.
   - Loading: SkeletonTable in the same frame, aria-busy on the region.

   There is no wash on a selected row: it would pull coloured cell text
   (Badge up/down) under 4.5:1. Selection shows in the checkbox and in a
   3px brand bar on the row's leading edge. */
export interface DataTableViewProps<T> {
  table: DataTableApi<T>;
  caption: string;
  /** Adds the checkbox column. */
  selectable?: boolean;
  /** What the header checkbox selects: every row that passes the filters (default) or this page's rows. */
  selectScope?: 'filtered' | 'page';
  /** The header stays in view while the body scrolls (the frame gets a max height). */
  stickyHeader?: boolean;
  /** Adds the disclosure column; the detail row renders what this returns. */
  renderExpanded?: (row: T) => ReactNode;
  onRowClick?: (row: T) => void;
  /** Add a trailing "Open" button instead of making the first cell the button. */
  rowOpenButton?: boolean;
  rowActions?: (row: T) => readonly MenuItem[];
  loading?: boolean;
  /** Shown when no row passes. Default: text. */
  empty?: ReactNode;
  /** Total row of the columns' `footer` functions. Default true (only if a column has one). */
  footer?: boolean;
  /** Overrides the density in the table state. */
  density?: Density;
  /** Each column header gets a drag handle (also arrow keys) to set its width. */
  resizable?: boolean;
  /** Each column header gets a Pin button: a pinned column moves to the start and stays in
      view while the table scrolls sideways. */
  pinnable?: boolean;
  /** Draw only the rows in view, for thousands of rows on one page (`pageSize` 0). The frame
      becomes `height` px tall with a sticky header. Rows should be one line high. */
  virtual?: { height: number; rowHeight?: number };
  className?: string;
}

/* The scroll box must take focus so a keyboard user can scroll a wide table
   (WCAG 2.1.1; axe scrollable-region-focusable). Spread, because the linters'
   no-noninteractive-tabindex rule does not know that case. */
const SCROLL_FOCUS = { tabIndex: 0 } as const;

const PAD: Record<Density, string> = {
  compact: 'py-1.5',
  normal: 'py-3',
  comfortable: 'py-4',
};

export function DataTableView<T>({
  table,
  caption,
  selectable = false,
  selectScope = 'filtered',
  stickyHeader = false,
  renderExpanded,
  onRowClick,
  rowOpenButton = false,
  rowActions,
  loading = false,
  empty = 'No rows to show.',
  footer = true,
  density,
  resizable = false,
  pinnable = false,
  virtual,
  className,
}: DataTableViewProps<T>) {
  const captionId = useId();
  const uid = useId();
  const { visibleColumns: columns, pageRows } = table;
  const { widths, pinned } = table.state;
  const headRow = useRef<HTMLTableRowElement>(null);
  const layout = useColumnLayout(headRow, columns, widths, pinned, resizable);
  const dens = density ?? table.state.density;
  const win = useVirtualWindow(virtual, dens, pageRows.length);
  const resize = useColumnResize(table, widths);
  const pad = PAD[dens];
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const edges = useScrollEdges(scroller, `${loading}|${columns.length}|${pageRows.length}`);
  const { lead, trail } = edgeColumns(
    selectable,
    renderExpanded,
    onRowClick,
    rowOpenButton,
    rowActions,
  );
  const span = columns.length + lead + trail;
  const options: RowOptions<T> = {
    table,
    columns,
    layout,
    pad,
    span,
    uid,
    selectable,
    renderExpanded,
    onRowClick,
    rowOpenButton,
    rowActions,
  };

  return (
    // relative: the scroll box is the containing block for any absolutely positioned cell
    // content (screen-reader-only text), so it is clipped here instead of widening the page
    <LiquidGlass
      className={frameClass(className)}
      band={10}
      refraction={30}
      // the frame moves with the page: a refracting filter here re-runs on every scrolled frame
      lens={false}
    >
      <section
        ref={setScroller}
        className={scrollClass(stickyHeader, virtual !== undefined)}
        style={virtual ? { maxHeight: virtual.height } : undefined}
        onScroll={win.onScroll}
        aria-labelledby={captionId}
        aria-busy={loading || undefined}
        data-density={dens}
        data-overflow-start={edges.start ? '' : undefined}
        data-overflow-end={edges.end ? '' : undefined}
        {...SCROLL_FOCUS}
      >
        {loading ? (
          <LoadingTable
            captionId={captionId}
            caption={caption}
            rows={Math.min(table.pageSize || 5, 5)}
            columns={Math.max(1, span)}
          />
        ) : (
          <Table className="ui-table" aria-rowcount={virtual ? pageRows.length + 1 : undefined}>
            <TableCaption id={captionId} className="ui-table-caption">
              {/* the title stays at the frame's start while the table scrolls sideways */}
              <span className="sticky start-4 inline-block">{caption}</span>
            </TableCaption>
            <TableHeader
              className={cn((stickyHeader || virtual) && 'sticky top-0 z-10 bg-surface-solid')}
            >
              <HeadRow
                ref={headRow}
                options={options}
                virtual={virtual !== undefined}
                selectScope={selectScope}
                layout={layout}
                density={dens}
                resizable={resizable}
                pinnable={pinnable}
                resize={resize}
              />
            </TableHeader>
            <TableBody>
              {pageRows.length === 0 ? (
                <EmptyRow span={span}>{empty}</EmptyRow>
              ) : (
                <BodyRows
                  rows={pageRows}
                  win={win}
                  virtual={virtual !== undefined}
                  options={options}
                />
              )}
            </TableBody>
            {footer && (
              <TableFoot
                table={table}
                columns={columns}
                layout={layout}
                pad={pad}
                lead={lead}
                trail={trail}
              />
            )}
          </Table>
        )}
      </section>
    </LiquidGlass>
  );
}

/** The columns before the row's own (checkbox, disclosure) and after them (Open, actions). */
function edgeColumns<T>(
  selectable: boolean,
  renderExpanded: ((row: T) => ReactNode) | undefined,
  onRowClick: ((row: T) => void) | undefined,
  rowOpenButton: boolean,
  rowActions: ((row: T) => readonly MenuItem[]) | undefined,
) {
  const lead = Number(selectable) + Number(renderExpanded !== undefined);
  const trail =
    Number(rowActions !== undefined) + Number(onRowClick !== undefined && rowOpenButton);
  return { lead, trail };
}

function HeadRow<T>({
  ref,
  options: o,
  virtual,
  selectScope,
  layout,
  density,
  resizable,
  pinnable,
  resize,
}: {
  ref: Ref<HTMLTableRowElement>;
  options: RowOptions<T>;
  virtual: boolean;
  selectScope: 'filtered' | 'page';
  layout: ColumnLayout;
  density: Density;
  resizable: boolean;
  pinnable: boolean;
  resize: ReturnType<typeof useColumnResize<T>>;
}) {
  return (
    <TableRow ref={ref} aria-rowindex={virtual ? 1 : undefined}>
      {o.selectable && (
        <SelectAllHead
          table={o.table}
          layout={layout}
          scope={selectScope}
          pageCount={o.table.pageRows.length}
        />
      )}
      {o.renderExpanded && <ExpandHead layout={layout} place={Number(o.selectable)} />}
      {o.columns.map((c) => (
        <ColumnHead
          key={c.key}
          table={o.table}
          column={c}
          layout={layout}
          density={density}
          resizable={resizable}
          pinnable={pinnable}
          resize={resize}
        />
      ))}
      {o.onRowClick && o.rowOpenButton && <HiddenHead>Open</HiddenHead>}
      {o.rowActions && <HiddenHead>Actions</HiddenHead>}
    </TableRow>
  );
}

/* Which sideways edges have more table past them, kept in step with scrolling and resizing
   (the same measure as Tabs' overflowing tab list). */
function useScrollEdges(el: HTMLElement | null, content: string) {
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    void content; // the table inside changed: measure again
    if (!el) return;
    const measure = () => {
      const left = Math.abs(el.scrollLeft); // negative in a right-to-left table
      const room = el.scrollWidth - el.clientWidth;
      const start = left > 1;
      const end = left < room - 1;
      setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    const table = el.querySelector('table');
    if (table) ro?.observe(table);
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [el, content]);
  return edges;
}

/* The frame: border, radius, surface and the focus ring of the region inside it. It holds the
   glass layers, so it must not scroll; the region inside does. */
function frameClass(className: string | undefined) {
  return cn(
    'ui-table-frame relative min-w-0 max-w-full rounded-md border border-solid border-border bg-surface [box-shadow:var(--elev-0)] has-[>.ui-table-scroll:focus-visible]:[box-shadow:var(--ring)] forced-colors:border-[CanvasText]',
    className,
  );
}

/* The region: it scrolls (sideways always, down too with a sticky header), clipped to the
   frame's corners. The edge with more past it fades, so a cut-off column reads as "scroll". */
function scrollClass(stickyHeader: boolean, virtual: boolean) {
  return cn(
    'ui-table-scroll relative overflow-x-auto overscroll-x-contain rounded-[inherit] focus-visible:outline-none',
    'data-overflow-start:[mask-image:linear-gradient(to_right,transparent,currentColor_1.5rem)] data-overflow-end:[mask-image:linear-gradient(to_left,transparent,currentColor_1.5rem)]',
    'data-overflow-start:data-overflow-end:[mask-image:linear-gradient(to_right,transparent,currentColor_1.5rem,currentColor_calc(100%-1.5rem),transparent)]',
    stickyHeader && !virtual && 'max-h-[min(70vh,40rem)] overflow-y-auto',
    virtual && 'overflow-y-auto',
  );
}
