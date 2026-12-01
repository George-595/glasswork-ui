import {
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { type Pt, seedOf, sketchLine } from '../charts/sketch';
import { cn } from '../lib/cn';
import { HudLabel } from './Hud';

/* One stage, many projects. Instead of a long scroll of cards, one framed stage shows a single
   project at a time: its pen drawing redraws itself, a thin leader line runs from a point on the
   drawing to the project's name, and type/year chips sit above the name. An index on the left
   (desktop), progress ticks, the arrow buttons, the arrow keys and a swipe all move between
   projects in place.

   Everything is a real button or link, the current project is announced politely, and under
   reduced motion nothing animates (the stage still swaps). On a phone the index folds away and
   the ticks run along the bottom with the arrows. */

/** A drawing: polylines in a 100 x 100 box. `accent` lines take the brand colour. */
export interface StageDrawing {
  lines: readonly (readonly Pt[])[];
  accent?: readonly (readonly Pt[])[];
}

export interface StageProject {
  id: string;
  title: string;
  subtitle: string;
  /** Chips above the title ("Open source", "2026"). */
  tags: readonly string[];
  drawing: StageDrawing;
  /** Where on the drawing the leader line starts, in its 100 x 100 box. */
  anchor: Pt;
  href?: string;
  linkLabel?: string;
}

export interface ProjectStageProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  eyebrow?: string;
  title: string;
  projects: readonly StageProject[];
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function polyPath(pts: readonly Pt[], seed: number): string {
  let d = '';
  for (let i = 1; i < pts.length; i++) {
    d += `${sketchLine(pts[i - 1] as Pt, pts[i] as Pt, seed + i, 1.2)} `;
  }
  return d;
}

function StageSketch({ drawing, id }: { drawing: StageDrawing; id: string }) {
  const all = [
    ...drawing.lines.map((l) => ({ l, accent: false })),
    ...(drawing.accent ?? []).map((l) => ({ l, accent: true })),
  ];
  return (
    <svg
      viewBox="0 0 100 100"
      aria-hidden="true"
      className="block size-full overflow-visible"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {all.map(({ l, accent }, i) => (
        <path
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing, never reordered
          key={i}
          d={polyPath(l, seedOf(`${id}-${i}`))}
          pathLength={1}
          strokeDasharray="1 1"
          strokeWidth={accent ? 3.2 : 2.4}
          className={cn('ui-draw', accent ? 'stroke-brand' : 'stroke-fg')}
          style={{ animationDelay: `${i * 70}ms` }}
        />
      ))}
    </svg>
  );
}

export function ProjectStage({
  eyebrow = 'Work',
  title,
  projects,
  className,
  ...props
}: ProjectStageProps) {
  const n = projects.length;
  const [index, setIndex] = useState(0);
  const project = projects[index] as StageProject;
  const go = useCallback((step: number) => setIndex((i) => (i + step + n) % n), [n]);

  // the leader line: from the anchor on the drawing to just above the title, then along it
  const stageRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tagsRef = useRef<HTMLUListElement>(null);
  const [line, setLine] = useState<{ d: string; ax: number; ay: number } | undefined>();
  const measure = useCallback(() => {
    const stage = stageRef.current?.getBoundingClientRect();
    const a = anchorRef.current?.getBoundingClientRect();
    const t = tagsRef.current?.getBoundingClientRect();
    if (!stage || !a || !t) return;
    const ax = a.left - stage.left;
    const ay = a.top - stage.top;
    const ty = t.top - stage.top - 10;
    const tl = t.left - stage.left;
    const tr = tl + 200;
    // beside the label (desktop) the line comes in from the left and runs along its top; under
    // it (phone) it drops straight down, then turns to the label's left edge
    const d =
      tl > ax
        ? `M ${ax} ${ay} L ${tl - 14} ${ty} L ${tr} ${ty}`
        : `M ${ax} ${ay} L ${ax} ${ty} L ${tl} ${ty}`;
    setLine({ d, ax, ay });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the project changes
  useLayoutEffect(() => {
    measure();
  }, [measure, index]);
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      go(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      go(-1);
    }
  };
  const downX = useRef<number | undefined>(undefined);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    downX.current = e.pointerType === 'mouse' ? undefined : e.clientX;
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (downX.current === undefined) return;
    const dx = e.clientX - downX.current;
    downX.current = undefined;
    if (Math.abs(dx) > 48) go(dx < 0 ? 1 : -1);
  };

  const arrow =
    'inline-flex size-11 pointer-coarse:size-12 items-center justify-center rounded-md border border-solid border-border bg-surface font-mono text-[15px] text-fg-muted transition-colors duration-[120ms] hover:border-border-strong hover:text-fg focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]';

  return (
    <section
      {...props}
      aria-roledescription="carousel"
      aria-label={title}
      className={cn('flex flex-col gap-6', className)}
    >
      <div className="flex flex-col gap-2">
        <HudLabel>{eyebrow}</HudLabel>
        <h2 className="m-0 font-sans text-[clamp(1.75rem,5vw,3rem)] leading-none font-semibold tracking-[-0.04em] text-fg">
          {title}
        </h2>
      </div>

      <div className="relative grid gap-6 rounded-lg border border-solid border-border bg-surface/60 p-4 sm:p-6 lg:grid-cols-[200px_1fr] lg:gap-8">
        {/* the index (desktop) */}
        <nav aria-label={`${title}: index`} className="hidden flex-col gap-3 lg:flex">
          <HudLabel>Index</HudLabel>
          <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
            {projects.map((p, i) => (
              <li key={p.id}>
                <button
                  type="button"
                  onKeyDown={onKeyDown}
                  onClick={() => setIndex(i)}
                  aria-current={i === index ? 'true' : undefined}
                  className={cn(
                    'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm border-0 bg-transparent px-1 text-left font-mono text-[13px] tracking-[0.08em] uppercase focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]',
                    i === index ? 'text-fg' : 'text-fg-subtle hover:text-fg-muted',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn('size-1.5 shrink-0', i === index ? 'bg-brand' : 'bg-transparent')}
                  />
                  {p.title}
                </button>
              </li>
            ))}
          </ol>
          <div aria-hidden="true" className="mt-4 flex flex-col gap-1.5 pl-1">
            {projects.map((p, i) => (
              <span
                key={p.id}
                className={cn(
                  'block w-[2px] transition-[height,background-color] duration-300',
                  i === index ? 'h-9 bg-fg' : 'h-6 bg-border-strong',
                )}
              />
            ))}
          </div>
        </nav>

        {/* the stage */}
        <div
          ref={stageRef}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          className="relative flex min-w-0 touch-pan-y flex-col gap-8 sm:flex-row sm:items-center sm:gap-12"
        >
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 size-full overflow-visible"
            fill="none"
          >
            {line && (
              <g key={project.id}>
                <path
                  d={line.d}
                  pathLength={1}
                  strokeDasharray="1 1"
                  strokeWidth={1}
                  className="ui-leader stroke-fg-muted"
                />
                <rect
                  x={line.ax - 3}
                  y={line.ay - 3}
                  width={6}
                  height={6}
                  className="ui-leader-dot fill-fg"
                />
              </g>
            )}
          </svg>

          <div className="relative mx-auto size-[min(56vw,220px)] shrink-0 sm:mx-0 sm:size-[min(28vw,300px)]">
            <StageSketch key={project.id} drawing={project.drawing} id={project.id} />
            <span
              ref={anchorRef}
              aria-hidden="true"
              className="absolute size-0"
              style={{ left: `${project.anchor.x}%`, top: `${project.anchor.y}%` }}
            />
          </div>

          <div key={project.id} className="ui-stage-label flex min-w-0 flex-col gap-3 sm:pt-6">
            <ul ref={tagsRef} className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {project.tags.map((t) => (
                <li
                  key={t}
                  className="border border-solid border-border-strong px-2 py-0.5 font-mono text-[13px] tracking-[0.1em] text-fg-muted uppercase"
                >
                  {t}
                </li>
              ))}
            </ul>
            <h3 className="m-0 font-sans text-[clamp(2rem,6vw,3.5rem)] leading-[0.95] font-normal tracking-[-0.03em] text-fg">
              {project.title}
            </h3>
            <p className="m-0 max-w-[34ch] font-sans text-[15px] leading-snug text-fg-muted">
              {project.subtitle}
            </p>
            {project.href && (
              <a
                href={project.href}
                rel="noopener"
                className="inline-flex min-h-11 pointer-coarse:min-h-12 items-center gap-2 self-start font-mono text-[13px] tracking-[0.1em] text-fg uppercase no-underline hover:text-primary focus-visible:rounded-sm focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]"
              >
                <span aria-hidden="true">→</span> {project.linkLabel ?? 'View project'}
              </a>
            )}
          </div>
        </div>

        {/* controls */}
        <div className="flex items-center gap-3 lg:col-start-2">
          <button
            type="button"
            onKeyDown={onKeyDown}
            aria-label="Previous project"
            onClick={() => go(-1)}
            className={arrow}
          >
            ‹
          </button>
          <div aria-hidden="true" className="flex flex-1 items-center gap-1.5">
            {projects.map((p, i) => (
              <span
                key={p.id}
                className={cn(
                  'block h-[2px] flex-1 transition-colors duration-300',
                  i === index ? 'bg-fg' : 'bg-border-strong',
                )}
              />
            ))}
          </div>
          <span className="font-mono text-[13px] tracking-[0.1em] text-fg-muted tabular-nums">
            {pad2(index + 1)} / {pad2(n)}
          </span>
          <button
            type="button"
            onKeyDown={onKeyDown}
            aria-label="Next project"
            onClick={() => go(1)}
            className={arrow}
          >
            ›
          </button>
        </div>
        <p aria-live="polite" className="sr-only">
          {`Project ${index + 1} of ${n}: ${project.title}`}
        </p>
      </div>
    </section>
  );
}
