/* PlanScene — the plan in 3D, on bare WebGL. The markers are the 2D plan's own buttons, one
   focused outside the box is brought into it, the toolbar turns, tilts, pans and zooms (so nothing
   needs a drag), and wherever 3D cannot be drawn (no WebGL, the page's one
   context held by another stage, the context lost, a colour role that cannot be read, nothing
   in the model that can be drawn) the `fallback` shows instead: pass the 2D plan.

     <PlanScene model={model} floorId="ground" label="Ground floor in 3D"
       fallback={<PlanView model={model} floorId="ground" label="Ground floor" />} />

   The engine (scene/) is fetched when the scene first draws, never on the server. */
import { cssVar, type Role } from '@glassyard/colors';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Toolbar, type ToolbarItem } from '../components/toolbar';
import { computedColors, parseCssColor } from '../effects/cssColor';
import { isLowPower, judgePower, readPowerSignals } from '../effects/lowPower';
import { useReducedMotion } from '../effects/useReducedMotion';
import { useWebGlClaim, useWebGlOwner } from '../effects/webglGuard';
import { cn } from '../lib/cn';
import { COARSE_POINTER } from '../lib/touch';
import { screenArea } from './cluster';
import { areaWords, glowHues } from './live';
import { lockDoors, placeLocks, solidOver } from './locks';
import { PlanCallouts } from './PlanCallouts';
import { PlanLocks } from './PlanDrawing';
import { PlanMarkers } from './PlanMarkers';
import type { MarkerSpot } from './park';
import type { Command } from './scene/controls';
import type { PlanSceneEngine, Rgba } from './scene/engine';
import { drawableModel, hasSomething } from './scene/finite';
import type { Orbit } from './scene/math';
import { PALETTE_ROLES } from './scene/palette';
import type {
  PlanCallout,
  PlanMarker,
  PlanModel,
  PlanOpening,
  PlanPoint,
  PlanScan,
  PlanScanFallback,
} from './types';

export interface PlanSceneProps {
  model: PlanModel;
  floorId: string;
  label: string;
  /** 'focus' (default): this floor and those below it, faded. 'all': every floor, spread apart. */
  stack?: 'focus' | 'all';
  /** Cut walls at 1.5 m, to see into the rooms. Default true. */
  cut?: boolean;
  onMarkerPress?: (id: string) => void;
  selectedMarkerId?: string | null;
  /** What a count of markers counts, plural: "devices". */
  countNoun?: string;
  /** Cards pinned to markers; at most six are drawn, in this order. */
  callouts?: readonly PlanCallout[];
  /** A splat scan of one floor, drawn under that floor's plan in place of its floor and walls.
      Its code is fetched only when this is given. Keep `data` the same object between renders:
      a new one is loaded afresh. */
  scan?: PlanScan | null;
  /** The scan cannot be drawn; the plan is drawn as usual. */
  onScanFallback?: (why: PlanScanFallback) => void;
  /** Shown until the scene has drawn, and whenever it cannot: the 2D plan. */
  fallback: ReactNode;
  onFallback?: (why: PlanSceneFallback) => void;
  className?: string;
}

export type PlanSceneFallback =
  | 'no_webgl'
  | 'context_busy'
  | 'context_lost'
  | 'no_colours'
  | 'nothing_to_draw';

type Project = (marker: PlanMarker) => MarkerSpot | null;
interface Frame {
  project: Project;
  locate: (marker: PlanMarker) => PlanPoint | null;
}

const TOOLS: readonly (ToolbarItem & { id: Command | 'reset' })[] = [
  { type: 'button', id: 'turn-left', label: 'Turn left', icon: 'rotate-ccw' },
  { type: 'button', id: 'turn-right', label: 'Turn right', icon: 'rotate-cw' },
  { type: 'button', id: 'tilt-up', label: 'Tilt up', icon: 'chevron-up' },
  { type: 'button', id: 'tilt-down', label: 'Tilt down', icon: 'chevron-down' },
  { type: 'button', id: 'pan-left', label: 'Pan left', icon: 'arrow-left' },
  { type: 'button', id: 'pan-right', label: 'Pan right', icon: 'arrow-right' },
  { type: 'button', id: 'pan-up', label: 'Pan up', icon: 'arrow-up' },
  { type: 'button', id: 'pan-down', label: 'Pan down', icon: 'arrow-down' },
  { type: 'button', id: 'zoom-in', label: 'Zoom in', icon: 'zoom-in' },
  { type: 'button', id: 'zoom-out', label: 'Zoom out', icon: 'zoom-out' },
  { type: 'button', id: 'reset', label: 'Reset view', icon: 'maximize' },
];

const coarsePointer = () =>
  typeof window.matchMedia === 'function' && window.matchMedia(COARSE_POINTER).matches;

/** The kit calls every touch screen low power. Here a touch screen has its own, gentler cap, so
    it counts as low power only when something else about it does. */
function weakDevice(coarse: boolean): boolean {
  if (!isLowPower()) return false;
  return !coarse || judgePower({ ...readPowerSignals(), coarsePointer: false });
}

/** The opacity of a computed colour: `rgba(r, g, b, a)` or `color(srgb r g b / a)`. */
function opacityOf(computed: string): number {
  const found = /(?:^rgba\([^,]+,[^,]+,[^,]+,|\/)\s*([\d.]+)(%?)\s*\)$/.exec(computed.trim());
  return found ? Number(found[1]) / (found[2] ? 100 : 1) : 1;
}

/** Each role as numbers with its opacity; null for one that cannot be read. */
function readRoles(roles: readonly Role[], host: Element): (Rgba | null)[] {
  return computedColors(
    roles.map((role) => cssVar(role)),
    host,
  ).map((computed) => {
    const rgb = parseCssColor(computed);
    return rgb && [...rgb, opacityOf(computed)];
  });
}

/** Each slot's role as numbers, or null when one cannot be read: then there is no scene. */
function readColours(host: Element): Rgba[] | null {
  const read = readRoles(PALETTE_ROLES, host);
  return read.every((colour) => colour !== null) ? read : null;
}

/** The colours of the hues the markers glow in; one that cannot be read does not glow. */
function readGlows(hues: readonly Role[], host: Element): Map<Role, Rgba> {
  const read = readRoles(hues, host);
  return new Map(
    hues.flatMap((hue, i) => {
      const colour = read[i];
      return colour ? [[hue, colour] as const] : [];
    }),
  );
}

/** Whether the element is on screen. Without an observer it always is. */
function useVisible(element: Element | null): boolean {
  const [visible, setVisible] = useState(() => typeof IntersectionObserver !== 'function');
  useEffect(() => {
    if (!element || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) setVisible(last.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return visible;
}

export function PlanScene({
  model,
  floorId,
  label,
  stack = 'focus',
  cut = true,
  onMarkerPress,
  selectedMarkerId,
  countNoun,
  callouts,
  scan = null,
  onScanFallback,
  fallback,
  onFallback,
  className,
}: PlanSceneProps) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  // the camera as last left, and the floor and stack it was looking at: stale for any other
  const kept = useRef<{ view: string; orbit: Orbit | null }>({ view: '', orbit: null });
  const viewRef = useRef('');
  const reducedRef = useRef(true);
  const reduced = useReducedMotion();
  const [engine, setEngine] = useState<PlanSceneEngine | null>(null);
  const [failure, setFailure] = useState<PlanSceneFallback | null>(null);
  const [project, setProject] = useState<Frame | null>(null);
  const [epoch, setEpoch] = useState(0);
  const description = useId();
  // the scan in hand, and one that was in hand when the context was lost
  const scanData = useRef<ArrayBuffer | null>(null);
  const spent = useRef<ArrayBuffer | null>(null);

  const visible = useVisible(root);
  const drawable = useMemo(() => drawableModel(model), [model]);
  const empty = !hasSomething(drawable, floorId, stack);
  // a scene that cannot draw gives the context back to whoever else wants it
  const hopeless = empty || failure === 'no_webgl' || failure === 'no_colours';
  const owned = useWebGlClaim('stage', visible && !hopeless);
  const owner = useWebGlOwner();
  // our claim goes ahead of the backdrop's, so only another stage can keep the context from us
  const busy = visible && !hopeless && !owned && owner?.kind === 'stage';
  const why = empty ? 'nothing_to_draw' : (failure ?? (busy ? 'context_busy' : null));
  // once drawn, the box stays while scrolled away, so nothing on the page moves
  const shown = project !== null && why === null;

  useEffect(() => {
    reducedRef.current = reduced;
  }, [reduced]);

  const report = useRef(onFallback);
  useEffect(() => {
    report.current = onFallback;
  }, [onFallback]);
  useEffect(() => {
    if (why) report.current?.(why);
  }, [why]);

  const scanReport = useRef(onScanFallback);
  useEffect(() => {
    scanReport.current = onScanFallback;
  }, [onScanFallback]);
  // a scene that falls back takes its scan with it
  const scanned = scan !== null;
  useEffect(() => {
    if (!scanned) return;
    if (why === 'no_webgl') scanReport.current?.('no_webgl2');
    else if (why && why !== 'nothing_to_draw') scanReport.current?.(why);
  }, [why, scanned]);

  // the glows' hues, and a way for a theme switch to read them again
  const hues = glowHues(drawable.markers).join(' ');
  const [theme, setTheme] = useState(0);
  // where the marker buttons are, for the locks and cards to keep off
  const [buttons, setButtons] = useState<{ at: PlanPoint[]; half: number }>();

  // the engine: a fresh canvas each time (a lost or released context is not reused)
  useEffect(() => {
    const slot = slotRef.current;
    if (!owned || !slot) return;
    // which canvas this is: a restored context bumps it, to ask for a new one
    slot.dataset.canvas = String(epoch);
    setFailure((was) => (was === 'context_lost' ? null : was));
    let gone = false;
    let teardown: (() => void) | undefined;
    import('./scene/engine').then(
      ({ mountPlanScene }) => {
        if (gone) return;
        const coarse = coarsePointer();
        const next = mountPlanScene({
          slot,
          coarse,
          lowPower: weakDevice(coarse),
          reducedMotion: () => reducedRef.current,
          orbit: kept.current.view === viewRef.current ? kept.current.orbit : null,
          onFrame: (project, locate) => setProject({ project, locate }),
          onLost: () => {
            // the scan may be what cost the context: it is not tried again by itself
            spent.current = scanData.current;
            setFailure('context_lost');
          },
          onScanFallback: (why) => scanReport.current?.(why),
          onRestored: () => {
            setFailure(null);
            setEpoch((n) => n + 1);
          },
        });
        if (!next) {
          setFailure('no_webgl');
          return;
        }
        const colours = readColours(slot);
        if (!colours) {
          next.destroy();
          setFailure('no_colours');
          return;
        }
        next.setPalette(colours);
        // a theme or skin switch: read the roles again
        const recolour = () => {
          const read = readColours(slot);
          if (read) next.setPalette(read);
          else setFailure('no_colours');
          setTheme((n) => n + 1);
        };
        const watcher = new MutationObserver(recolour);
        watcher.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-theme', 'data-skin', 'class', 'style'],
        });
        const scheme = window.matchMedia?.('(prefers-color-scheme: dark)');
        scheme?.addEventListener?.('change', recolour);
        setEngine(next);
        teardown = () => {
          watcher.disconnect();
          scheme?.removeEventListener?.('change', recolour);
          kept.current = { view: viewRef.current, orbit: next.orbit() };
          next.destroy();
          setEngine(null);
        };
      },
      () => {
        if (!gone) setFailure('no_webgl');
      },
    );
    return () => {
      gone = true;
      teardown?.();
    };
  }, [owned, epoch]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `theme` asks for the same hues to be read again
  useEffect(() => {
    const slot = slotRef.current;
    if (engine && slot) engine.setGlows(readGlows(hues ? (hues.split(' ') as Role[]) : [], slot));
  }, [engine, hues, theme]);

  useEffect(() => {
    viewRef.current = `${stack} ${floorId}`;
    engine?.setScene(drawable, { floorId, stack, cut });
  }, [engine, drawable, floorId, stack, cut]);

  // after the scene, which the scan's floor is part of
  useEffect(() => {
    scanData.current = scan?.data ?? null;
    engine?.setScan(scan && scan.data !== spent.current ? scan : null);
  }, [engine, scan]);

  const floor = drawable.floors.find((f) => f.id === floorId);
  // what the picture shows by colour or an edge
  const said = (floor?.areas ?? [])
    .flatMap((a) => {
      const words = [a.highlight || a.outlined ? a.note : undefined, ...areaWords(a)].filter(
        Boolean,
      );
      return words.length ? [` ${a.label}: ${words.join(', ')}.`] : [];
    })
    .join('');
  const onDoor = (o: PlanOpening, p: PlanPoint) =>
    project?.locate({
      id: o.id,
      floorId,
      label: '',
      icon: 'lock',
      ...p,
      z: o.sill + (cut ? Math.min(o.height, 1400) : o.height) / 2,
    }) ?? null;
  const locks = floor ? placeLocks(floor, onDoor, buttons) : [];
  const doors = floor ? lockDoors(floor, onDoor) : [];
  return (
    <div ref={setRoot} className={cn('ui-plan-scene relative', className)}>
      {!hopeless && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; this is a picture with its buttons
        <div
          role="group"
          aria-label={label}
          aria-describedby={description}
          className={
            shown
              ? 'flex flex-col items-start gap-2'
              : 'invisible absolute inset-x-0 top-0 h-0 overflow-hidden'
          }
        >
          <span id={description} className="sr-only">
            3D view{floor ? ` of ${floor.label}` : ''}.{said} Turn, tilt, pan and zoom with the
            buttons below, or drag the picture.
          </span>
          {/* a finger on the picture turns it, so on a touch screen the box leaves page to scroll by */}
          <div className="relative aspect-4/3 max-h-[70dvh] min-h-40 w-full pointer-coarse:max-h-[60dvh] overflow-hidden rounded-lg border border-solid border-border-subtle bg-surface">
            <div
              ref={slotRef}
              aria-hidden="true"
              className="ui-plan-slot absolute inset-0 cursor-grab touch-none active:cursor-grabbing"
            />
            {project && (
              <PlanMarkers
                markers={drawable.markers}
                project={project.project}
                // an area's corners, projected at the marker's own height
                areaOf={(m) =>
                  screenArea(m, floor?.areas ?? [], (p) => project.locate({ ...m, ...p }))
                }
                label={`${label}: markers`}
                onLayout={setButtons}
                // a lock is drawn on its door's middle: no button lies there
                keepOff={doors}
                onMarkerPress={onMarkerPress}
                selectedMarkerId={selectedMarkerId}
                countNoun={countNoun}
                buttonProps={(marker) => ({
                  // keyboard focus only: a press must not move the button from under the pointer
                  onFocus: (e) => {
                    if (e.currentTarget.matches(':focus-visible')) engine?.reveal(marker);
                  },
                })}
              />
            )}
            {project && <PlanLocks locks={locks} named />}
            {project && callouts && (
              <PlanCallouts
                callouts={callouts}
                markers={drawable.markers}
                project={project.project}
                keepClear={solidOver(buttons, locks)}
              />
            )}
          </div>
          <Toolbar
            label={`${label}: view`}
            items={TOOLS}
            onAction={(id) => engine?.command(id as Command | 'reset')}
          />
        </div>
      )}
      {!shown && fallback}
    </div>
  );
}
