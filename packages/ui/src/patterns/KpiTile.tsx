import { type HTMLAttributes, lazy, type ReactNode, Suspense } from 'react';
import { Delta } from '../components/delta';
import { Skeleton } from '../components/skeleton';
import { PointerLight } from '../effects/PointerLight';
import { RollingNumber } from '../effects/RollingNumber';
import { LiquidGlass } from '../glass/LiquidGlass';
import { Icon, type IconName } from '../icons/Icon';
import { cn } from '../lib/cn';

/* The sparkline is the chart library (about 60 kB gzip). Most tiles have no trend, so it is its own
   file, fetched the first time a tile with one is drawn; until it arrives the tile holds the
   space it will take (the same size, so nothing jumps). */
const Sparkline = lazy(() => import('../charts/Sparkline').then((m) => ({ default: m.Sparkline })));
const SPARKLINE_WIDTH = 240;
const SPARKLINE_HEIGHT = 48;

/* KpiTile — one key figure: label, the number, how it moved, a trend line.
   It replaces the two KPI rows the app grew (a StatTile with a Delta and a
   Sparkline underneath; a Card with the same parts), so every KPI is the same
   tile.

   - value: a number (with `format`) rolls in through RollingNumber (an odometer: each digit
     spins up and settles), which announces only the final figure and shows it at once under
     reduced motion; or any ReactNode, shown as given.
   - change: `delta` is a ratio (0.042 = +4.2%); or give `previous` and the
     ratio is worked out from `value`. It is drawn by Delta: an arrow AND the
     words "up"/"down", never colour alone.
   - trend: a Sparkline (the kit's own), named "<label> trend".
   - href / onClick: the whole tile becomes the target. The label is the link
     (or button) and stretches over the tile, so there is one tab stop with a
     clear name and no interactive element nested in another; the figures stay
     outside it as plain text.
   - loading (or KpiTile.Skeleton): a skeleton of the same size, no layout shift.

   Glass: Liquid Glass surface plus PointerLight: a faint pool of light under the pointer, the
   rim catching it and one sheen on arrival (decorative; off under reduced motion). Enterprise:
   the calm card. */
export interface KpiTileProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  label: string;
  value: number | ReactNode;
  /** Turns a numeric `value` into the text shown. Default: en-GB grouping, with as many decimals
      as `value` has (none for a whole number), so the count-up never shows "1.434" on its way to 2. */
  format?: (value: number) => string;
  /** The change as a ratio. Wins over `previous`. */
  delta?: number | null;
  /** The value one period ago; the change is (value - previous) / |previous|. */
  previous?: number;
  /** Text for the change, after the figure, e.g. "vs last month". */
  deltaLabel?: string;
  /** Format for the change. Passed to Delta. */
  formatDelta?: (ratio: number) => string;
  trend?: readonly number[];
  /** A goal for the trend: a dashed line across it, and "Target …" under the figure. */
  target?: number;
  /** Format for the trend's numbers in its accessible name. */
  formatTrend?: (value: number) => string;
  footnote?: ReactNode;
  icon?: IconName | ReactNode;
  href?: string;
  onClick?: () => void;
  loading?: boolean;
  /** Roll a numeric `value` in from zero when the tile scrolls into view. Default true; false (or
      reduced motion) shows the figure at once. Either way a screen reader gets the final figure only. */
  countUp?: boolean;
}

/* The default: en-GB grouping at the decimals of the figure itself (Intl's own default keeps up
   to three decimals, so a whole number would grow fraction digits it does not have). */
const fixed = (decimals: number): Intl.NumberFormatOptions => ({
  minimumFractionDigits: decimals,
  maximumFractionDigits: decimals,
});
const AT_DECIMALS: readonly Intl.NumberFormat[] = [
  new Intl.NumberFormat('en-GB', fixed(0)),
  new Intl.NumberFormat('en-GB', fixed(1)),
  new Intl.NumberFormat('en-GB', fixed(2)),
  new Intl.NumberFormat('en-GB', fixed(3)),
];
function figureFormat(value: number): (n: number) => string {
  const [, fraction = ''] = String(value).split('.');
  const nf = AT_DECIMALS[Math.min(fraction.length, 3)] as Intl.NumberFormat;
  return (n) => nf.format(n);
}

function ratioOf(value: KpiTileProps['value'], previous: number | undefined): number | null {
  if (typeof value !== 'number' || previous === undefined || previous === 0) return null;
  return (value - previous) / Math.abs(previous);
}

const surface = cn(
  'ui-kpi relative m-0 block rounded-md border border-solid border-border bg-surface text-fg',
  '[box-shadow:var(--elev-card)]',
);

const labelClasses = 'ui-kpi-label m-0 font-sans text-[13px] leading-[1.3] font-semibold ';

// the stretched target: its ::after covers the whole tile
const stretch =
  'after:absolute after:inset-0 after:content-[""] after:rounded-[inherit] focus-visible:outline-none focus-visible:after:[box-shadow:var(--ring)]';

function TileLabel({
  label,
  icon,
  href,
  onClick,
}: Pick<KpiTileProps, 'label' | 'icon' | 'href' | 'onClick'>) {
  const text = (
    <>
      {icon && (
        <span className="ui-kpi-icon mr-1.5 inline-flex align-middle" aria-hidden="true">
          {typeof icon === 'string' ? <Icon name={icon as IconName} size={13} /> : icon}
        </span>
      )}
      {label}
    </>
  );
  if (href)
    return (
      <a
        href={href}
        className={cn(stretch, 'text-fg-subtle no-underline hover:text-fg hover:underline')}
      >
        {text}
      </a>
    );
  if (onClick)
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn(
          stretch,
          'm-0 cursor-pointer border-0 bg-transparent p-0 text-left font-[inherit] text-fg-subtle hover:text-fg',
        )}
      >
        {text}
      </button>
    );
  return text;
}

function Figure({
  value,
  format,
  countUp,
}: {
  value: KpiTileProps['value'];
  format: (n: number) => string;
  countUp: boolean;
}) {
  if (typeof value !== 'number') return value;
  return countUp ? <RollingNumber to={value} format={format} /> : format(value);
}

function TileFoot({
  ratio,
  formatDelta,
  deltaLabel,
  target,
}: {
  ratio: number | null | undefined;
  formatDelta: KpiTileProps['formatDelta'];
  deltaLabel: KpiTileProps['deltaLabel'];
  target: string | undefined;
}) {
  if (ratio === undefined && target === undefined) return null;
  return (
    <div className="ui-kpi-foot flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      {ratio !== undefined && (
        <span className="ui-kpi-change inline-flex items-baseline gap-1.5 text-[13px]">
          <Delta ratio={ratio} format={formatDelta} />
          {deltaLabel && <span className="text-fg-subtle">{deltaLabel}</span>}
        </span>
      )}
      {target !== undefined && (
        <span className="ui-kpi-target text-[13px] text-fg-subtle tabular-nums">
          Target {target}
        </span>
      )}
    </div>
  );
}

function Trend({
  trend,
  label,
  format,
  target,
}: {
  trend: readonly number[];
  label: KpiTileProps['label'];
  format: KpiTileProps['formatTrend'];
  target: number | undefined;
}) {
  return (
    <Suspense
      fallback={<span aria-hidden="true" className="ui-kpi-trend mt-1 block aspect-[5/1] w-full" />}
    >
      <Sparkline
        values={trend}
        label={`${label} trend`}
        format={format}
        width={SPARKLINE_WIDTH}
        height={SPARKLINE_HEIGHT}
        target={target}
        className="ui-kpi-trend mt-1 block h-auto w-full"
      />
    </Suspense>
  );
}

export function KpiTile({
  label,
  value,
  format: formatProp,
  delta,
  previous,
  deltaLabel,
  formatDelta,
  trend,
  target,
  formatTrend,
  footnote,
  icon,
  href,
  onClick,
  loading,
  countUp = true,
  className,
  ...props
}: KpiTileProps) {
  const format = formatProp ?? figureFormat(typeof value === 'number' ? value : 0);
  if (loading)
    return (
      <KpiTileSkeleton
        label={label}
        shape={kpiTileShape({ delta, previous, target, trend, footnote })}
        className={className}
        {...props}
      />
    );

  const ratio = delta !== undefined ? delta : ratioOf(value, previous);
  const showDelta = delta !== undefined || previous !== undefined;
  const interactive = Boolean(href || onClick);
  return (
    <LiquidGlass
      {...props}
      // the label sits 13px in: keep the thinned rim band narrower than that
      band={8}
      data-interactive={interactive || undefined}
      className={cn(
        surface,
        interactive &&
          'transition-[border-color,box-shadow] duration-(--dur-base) ease-(--ease-out) hover:border-border-strong hover:[box-shadow:var(--elev-2)] motion-reduce:transition-none',
        className,
      )}
    >
      {/* h-full: in a grid row the tile is taller than its content, and the stretched link
          (positioned against the nearest wrapper) has to cover all of it, not just the content */}
      <PointerLight className="ui-kpi-fx h-full rounded-[inherit]">
        <div className="flex h-full flex-col gap-1.5 px-[13px] py-3">
          <p className={cn(labelClasses, 'text-fg-subtle')}>
            <TileLabel label={label} icon={icon} href={href} onClick={onClick} />
          </p>
          <p className="ui-kpi-value m-0 [font:var(--t-display)] leading-[1.15] font-semibold tracking-[-0.01em] text-fg tabular-nums">
            <Figure value={value} format={format} countUp={countUp} />
          </p>
          <TileFoot
            ratio={showDelta ? ratio : undefined}
            formatDelta={formatDelta}
            deltaLabel={deltaLabel}
            target={target === undefined ? undefined : format(target)}
          />
          {trend && trend.length > 0 && (
            <Trend trend={trend} label={label} format={formatTrend} target={target} />
          )}
          {footnote && (
            <p className="ui-kpi-footnote m-0 text-[13px] leading-normal text-fg-subtle">
              {footnote}
            </p>
          )}
        </div>
      </PointerLight>
    </LiquidGlass>
  );
}

export interface KpiTileSkeletonProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** What is loading; read as "Loading <label>". Omit inside a LoadingRegion. */
  label?: string;
  /** Which of the tile's optional rows to hold space for. Default all of them, for a tile whose
      shape is not known; a KpiTile or a KpiRow with its items passes the real tile's shape, so the
      skeleton is exactly as tall as the tile that replaces it. */
  shape?: KpiTileShape;
}

/** The optional rows a tile draws: the delta/target line, the sparkline and the footnote. */
export interface KpiTileShape {
  foot?: boolean;
  trend?: boolean;
  footnote?: boolean;
}
const FULL_SHAPE: KpiTileShape = { foot: true, trend: true, footnote: false };

/** The shape of the tile these props draw (see KpiTileSkeletonProps.shape). */
export function kpiTileShape(
  p: Pick<KpiTileProps, 'delta' | 'previous' | 'target' | 'trend' | 'footnote'>,
): KpiTileShape {
  return {
    foot: p.delta !== undefined || p.previous !== undefined || p.target !== undefined,
    trend: Boolean(p.trend && p.trend.length > 0),
    footnote: Boolean(p.footnote),
  };
}

/* A bar inside a line box of the real row's own type, so each row is exactly as tall as the
   text it stands in for (the line height decides it, not a guessed pixel height). */
const bar = 'inline-block h-[0.8em] align-middle';

/** The tile's loading shape: same padding, gap and rows, so nothing jumps when the figures arrive. */
export function KpiTileSkeleton({
  label,
  shape = FULL_SHAPE,
  className,
  ...props
}: KpiTileSkeletonProps) {
  return (
    <div
      {...props}
      aria-busy={label ? 'true' : undefined}
      className={cn(surface, 'ui-kpi-skeleton', className)}
    >
      {label && <span className="ui-sr-only">Loading {label}…</span>}
      <div className="flex h-full flex-col gap-1.5 px-[13px] py-3" aria-hidden="true">
        <div className={labelClasses}>
          <Skeleton radius="sm" width="40%" className={bar} />
        </div>
        <div className="m-0 [font:var(--t-display)] leading-[1.15] font-semibold">
          <Skeleton radius="sm" width="62%" className={bar} />
        </div>
        {shape.foot && (
          <div className="m-0 text-[13px]">
            <Skeleton radius="sm" width="28%" className={bar} />
          </div>
        )}
        {shape.trend && <Skeleton radius="sm" className="mt-1 block aspect-[5/1] h-auto w-full" />}
        {shape.footnote && (
          <div className="m-0 text-[13px] leading-normal">
            <Skeleton radius="sm" width="70%" className={bar} />
          </div>
        )}
      </div>
    </div>
  );
}

KpiTile.Skeleton = KpiTileSkeleton;
