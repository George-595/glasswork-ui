/* The 3D plan's engine: one canvas and context, the mesh in three buffers, one program, two
   passes (opaque, then see-through with depth writes off), the camera and its controls, and a
   frame only when something changed. PlanScene fetches it with import(), so none of this is in a
   server render or a first load. */

import { PLAN_PAINT } from '../paint';
import { type MarkerSpot, parkOutside } from '../park';
import type { PlanMarker, PlanModel, PlanPoint, PlanScan, PlanScanFallback } from '../types';
import { applyChange, applyCommand, bindControls, type Command } from './controls';
import {
  type Bounds3,
  clampOrbit,
  fitOrbit,
  type Mat4,
  mixOrbit,
  type Orbit,
  pixelSize,
  project,
  toWorld,
  turningPixels,
  viewProjection,
} from './math';
import { buildMesh, CUT_HEIGHT, type Mesh, type SceneView, shownFloors, viewBounds } from './mesh';
import { slot as paletteSlot } from './palette';
import { createSchedule, TOUCH_INTERVAL } from './schedule';
import { FRAGMENT_SHADER, VERTEX_SHADER } from './shaders';
import type { SplatLayer } from './splats';

/** A palette slot: red, green, blue and opacity, 0 to 1. */
export type Rgba = readonly [number, number, number, number];

/** How near the box's edge a focused marker may be before the view moves to it, CSS px. */
const REVEAL_MARGIN = 32;

const inside = (n: number, length: number) => n >= REVEAL_MARGIN && n <= length - REVEAL_MARGIN;

/** A drag that has been still this long is over. */
const STILL_MS = 150;

/** A toolbar button's change to the view, eased over this long (a jump under reduced motion). */
export const EASE_MS = 250;

export interface EngineOptions {
  /** The element the canvas fills; its size is the canvas's. */
  slot: HTMLElement;
  coarse: boolean;
  lowPower: boolean;
  reducedMotion: () => boolean;
  /** A view kept from an earlier mount, so scrolling away and back changes nothing. */
  orbit?: Orbit | null;
  /** After each frame: where a marker now is, in CSS px of the slot. */
  onFrame: (
    project: (marker: PlanMarker) => MarkerSpot | null,
    /** The same, but where it truly falls on screen, in view or not. */
    locate: (marker: PlanMarker) => PlanPoint | null,
  ) => void;
  onLost: () => void;
  onRestored: () => void;
  onScanFallback?: (why: PlanScanFallback) => void;
}

export interface PlanSceneEngine {
  setScene: (model: PlanModel, view: SceneView) => void;
  setPalette: (colours: readonly Rgba[]) => void;
  /** The colour of each hue a marker glows in. */
  setGlows: (colours: ReadonlyMap<string, Rgba>) => void;
  command: (command: Command | 'reset') => void;
  /** The scan to draw under the plan of its floor, or none. The same data and place again
      changes nothing. */
  setScan: (scan: PlanScan | null) => void;
  /** Bring a marker on the floor looked at into the box, if it is outside it. */
  reveal: (marker: PlanMarker) => void;
  /** The view the person has made, or null while it is still the fitted one. */
  orbit: () => Orbit | null;
  destroy: () => void;
}

type Gl = WebGLRenderingContext | WebGL2RenderingContext;

function context(canvas: HTMLCanvasElement, antialias: boolean): Gl | null {
  const attributes: WebGLContextAttributes = {
    alpha: true,
    premultipliedAlpha: true,
    antialias,
    depth: true,
    stencil: false,
    powerPreference: 'low-power',
  };
  try {
    return (
      (canvas.getContext('webgl2', attributes) as WebGL2RenderingContext | null) ??
      (canvas.getContext('webgl', attributes) as WebGLRenderingContext | null)
    );
  } catch {
    return null;
  }
}

function compile(gl: Gl, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
}

/** The program and its three buffers, or null when the driver will not take them. */
function setUp(gl: Gl) {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
  gl.useProgram(program);

  const attribute = (name: string, size: number, type: number) => {
    const buffer = gl.createBuffer();
    const at = gl.getAttribLocation(program, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, size, type, false, 0, 0);
    return (data: Float32Array | Uint8Array) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    };
  };
  const positions = attribute('aPosition', 3, gl.FLOAT);
  const normals = attribute('aNormal', 3, gl.FLOAT);
  const colours = attribute('aColour', 1, gl.UNSIGNED_BYTE);
  return {
    program,
    upload(mesh: Mesh) {
      positions(mesh.positions);
      normals(mesh.normals);
      colours(mesh.colours);
    },
    viewProjection: gl.getUniformLocation(program, 'uViewProjection'),
    alpha: gl.getUniformLocation(program, 'uAlpha'),
    palette: gl.getUniformLocation(program, 'uPalette[0]'),
  };
}

function paint(
  gl: Gl,
  parts: NonNullable<ReturnType<typeof setUp>>,
  mesh: Mesh,
  matrix: Mat4,
  /** The floor is dark, so a glow can add light; on a pale one it could only bleach it. */
  dark: boolean,
  /** Draws what lies under the plan, with a program of its own. */
  under: (() => void) | null,
) {
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.clearColor(0, 0, 0, 0);
  gl.depthMask(true);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (under) {
    under();
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
    gl.useProgram(parts.program);
    gl.depthMask(true);
  }
  gl.uniformMatrix4fv(parts.viewProjection, false, matrix);
  gl.disable(gl.BLEND);
  gl.uniform1f(parts.alpha, 1);
  if (mesh.opaqueCount > 0) gl.drawArrays(gl.TRIANGLES, 0, mesh.opaqueCount);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  for (const range of mesh.transparentRanges) {
    if (range.glow && dark) gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform1f(parts.alpha, range.alpha);
    gl.drawArrays(gl.TRIANGLES, range.start, range.count);
  }
}

const luminance = ([r, g, b]: Rgba) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** Room to pan past the building's edges, in metres. */
const loose = ({ min, max }: Bounds3): Bounds3 => ({
  min: [min[0] - 3, min[1] - 3, min[2] - 3],
  max: [max[0] + 3, max[1] + 3, max[2] + 3],
});

/** A canvas in the slot, or null without WebGL. */
export function mountPlanScene(options: EngineOptions): PlanSceneEngine | null {
  const { slot, coarse, lowPower, reducedMotion, onFrame } = options;
  const canvas = document.createElement('canvas');
  canvas.className = 'ui-plan-canvas absolute inset-0 size-full';
  const gl = context(canvas, !lowPower);
  if (!gl) return null;
  const parts = setUp(gl);
  if (!parts) {
    // a context nobody will draw with still counts against the browser's limit
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  }
  slot.append(canvas);

  let model: PlanModel = { floors: [], markers: [] };
  let view: SceneView = { floorId: '', stack: 'focus', cut: true };
  let mesh: Mesh | null = null;
  let size = { width: 0, height: 0 };
  let orbit: Orbit = options.orbit ?? fitOrbit(viewBounds(model, view));
  // once the person has moved the camera, a new size no longer refits it
  let moved = Boolean(options.orbit);
  let ease: { from: Orbit; to: Orbit; start: number | null } | null = null;
  let lost = false;
  let base: readonly Rgba[] = [];
  let glows: ReadonlyMap<string, Rgba> = new Map();
  let dark = false;

  let scan: PlanScan | null = null;
  let splats: SplatLayer | null = null;
  // bumped when the scan changes, so a layer still on its way is not used
  let asked = 0;
  // the view is being turned: frames are small until the fingers are up and it is still
  let turning = false;
  const held = new Set<number>();
  let sharpen: ReturnType<typeof setTimeout> | undefined;
  /** Whether the scan is what shows of the floor looked at. */
  const covering = () => Boolean(splats?.ready() && scan?.floorId === view.floorId);
  const build = () => {
    if (!mesh) return;
    const hues = mesh.glowRoles.join();
    mesh = buildMesh(model, { ...view, scanned: covering() });
    parts.upload(mesh);
    if (mesh.glowRoles.join() !== hues) dress();
    schedule.invalidate();
  };

  /* the fixed slots, then the mesh's glow hues; one with no colour is see-through */
  const dress = () => {
    if (base.length === 0) return;
    const hues = (mesh?.glowRoles ?? []).map((hue): Rgba => {
      const colour = glows.get(hue);
      return colour ? [colour[0], colour[1], colour[2], 1] : [0, 0, 0, 0];
    });
    gl.uniform4fv(parts.palette, new Float32Array([...base, ...hues].flatMap((c) => [...c])));
    schedule.invalidate();
  };

  const fitted = () =>
    fitOrbit(viewBounds(model, view), size.height > 0 ? size.width / size.height : 1);

  /** Where markers land under a camera, on the floor looked at. */
  const projector = (matrix: Mat4) => {
    const focus = shownFloors(model, view).find((s) => s.floor.id === view.floorId);
    const { width, height } = size;
    return (marker: PlanMarker): PlanPoint | null => {
      if (!focus || marker.floorId !== view.floorId) return null;
      const at = toWorld(marker.x, marker.y, marker.z, focus.lift);
      return project(matrix, at, width, height);
    };
  };

  const draw = (time: number): boolean => {
    if (lost || !mesh || size.width === 0 || size.height === 0) return false;
    let more = false;
    if (ease) {
      ease.start ??= time;
      const t = Math.min(1, (time - ease.start) / EASE_MS);
      orbit = mixOrbit(ease.from, ease.to, easeOut(t));
      if (t >= 1) ease = null;
      else more = true;
    }
    const matrix = viewProjection(orbit, size.width, size.height);
    const floor = splats && shownFloors(model, view).find((s) => s.floor.id === scan?.floorId);
    const layer = splats;
    const scanFloor = floor && scan?.floorId === view.floorId ? floor : null;
    // fewer pixels while a scan turns, then one sharper frame
    fitCanvas(covering() && (more || turning));
    if (turning) {
      // a wheel has no release: timed from the last small frame
      clearTimeout(sharpen);
      if (held.size === 0) sharpen = setTimeout(sharper, STILL_MS);
    }
    const cut = scanFloor && view.cut ? scanFloor.lift + CUT_HEIGHT / 1000 : 1e9;
    paint(
      gl,
      parts,
      mesh,
      matrix,
      // over a scan a glow keeps its colour: added light would wash the picture out
      dark && !covering(),
      layer && scanFloor
        ? () => layer.draw(orbit, size.width, size.height, scanFloor.lift, cut)
        : null,
    );
    const spot = projector(matrix);
    const { width, height } = size;
    const floorShown = shownFloors(model, view).some((s) => s.floor.id === view.floorId);
    // one on the floor looked at keeps its button, and its place in the tab order, even when it
    // is out of view or behind the camera
    onFrame(
      (marker) =>
        floorShown && marker.floorId === view.floorId
          ? parkOutside(spot(marker), width, height)
          : null,
      spot,
    );
    return more;
  };

  const schedule = createSchedule({
    request: (callback) => requestAnimationFrame(callback),
    cancel: (handle) => cancelAnimationFrame(handle),
    draw,
    minInterval: () => (coarse ? TOUCH_INTERVAL : 0),
  });

  const go = (to: Orbit) => {
    if (reducedMotion()) {
      ease = null;
      orbit = to;
    } else {
      ease = { from: orbit, to, start: null };
    }
    schedule.invalidate();
  };

  /* the canvas's own pixels; setting them clears it, so only when they change */
  const fitCanvas = (turning: boolean) => {
    const { width, height } = size;
    const dpr = window.devicePixelRatio;
    const pixels = turning
      ? turningPixels(width, height, dpr, lowPower)
      : pixelSize(width, height, dpr, { coarse, lowPower });
    if (canvas.width !== pixels.width) canvas.width = pixels.width;
    if (canvas.height !== pixels.height) canvas.height = pixels.height;
  };

  const resize = () => {
    const width = slot.clientWidth;
    const height = slot.clientHeight;
    if (width === size.width && height === size.height) return;
    size = { width, height };
    fitCanvas(false);
    if (!moved) orbit = fitted();
    schedule.invalidate();
  };
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  observer?.observe(slot);
  resize();

  const sharper = () => {
    if (!turning) return;
    turning = false;
    schedule.invalidate();
  };
  const press = (event: PointerEvent) => held.add(event.pointerId);
  const release = (event: PointerEvent) => {
    if (held.delete(event.pointerId) && held.size === 0) sharper();
  };
  slot.addEventListener('pointerdown', press);
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);

  const stopControls = bindControls(slot, (change) => {
    const next = applyChange(orbit, change, size.height, loose(viewBounds(model, view)));
    if (change.type === 'zoom' && next.distance === orbit.distance) return false;
    moved = true;
    ease = null;
    orbit = next;
    turning = covering();
    schedule.invalidate();
    return true;
  });

  const hidden = () => schedule.setVisible(!document.hidden);
  document.addEventListener('visibilitychange', hidden);
  hidden();

  const contextLost = (event: Event) => {
    // without this the browser never offers the context back
    event.preventDefault();
    lost = true;
    // what was on the context went with it; the worker goes too
    asked++;
    splats?.destroy();
    splats = null;
    options.onLost();
  };
  const contextRestored = () => options.onRestored();
  canvas.addEventListener('webglcontextlost', contextLost);
  canvas.addEventListener('webglcontextrestored', contextRestored);

  /* the scene as last handed over */
  let drawn = '';

  return {
    setScene(nextModel, nextView) {
      // a new object that says the same draws nothing
      const said = JSON.stringify([nextModel, nextView]);
      if (mesh !== null && said === drawn) return;
      drawn = said;
      const refit =
        mesh !== null && (nextView.floorId !== view.floorId || nextView.stack !== view.stack);
      model = nextModel;
      view = nextView;
      const hues = mesh?.glowRoles.join();
      mesh = buildMesh(model, { ...view, scanned: covering() });
      parts.upload(mesh);
      if (mesh.glowRoles.join() !== (hues ?? '')) dress();
      if (refit) {
        moved = false;
        go(fitted());
        return;
      }
      if (!moved) orbit = fitted();
      schedule.invalidate();
    },
    setPalette(colours) {
      base = colours;
      const under = colours[paletteSlot(PLAN_PAINT.under)];
      dark = Boolean(under) && luminance(under as Rgba) < 0.4;
      dress();
    },
    setGlows(colours) {
      if (colours.size === 0 && glows.size === 0) return;
      glows = colours;
      dress();
    },
    command(command) {
      if (command === 'reset') {
        moved = false;
        go(fitted());
        return;
      }
      moved = true;
      // a second press while easing builds on where the first was going
      go(applyCommand(ease?.to ?? orbit, command, loose(viewBounds(model, view))));
    },
    setScan(next) {
      if (
        next?.data === scan?.data &&
        next?.floorId === scan?.floorId &&
        next?.matrix.join() === scan?.matrix.join()
      )
        return;
      const had = covering();
      scan = next;
      const request = ++asked;
      splats?.destroy();
      splats = null;
      if (had) build();
      if (!next) return;
      if (typeof WebGL2RenderingContext !== 'function' || !(gl instanceof WebGL2RenderingContext)) {
        options.onScanFallback?.('no_webgl2');
        return;
      }
      const drop = (why: PlanScanFallback) => {
        splats = null;
        build();
        options.onScanFallback?.(why);
      };
      import('./splats').then(
        ({ createSplatLayer }) => {
          if (request !== asked || lost) return;
          let first = true;
          const start = () =>
            createSplatLayer({
              gl,
              scan: next,
              coarse,
              lowPower,
              onOrder: () => {
                // the first order: the plan gives way to the scan
                if (first) build();
                else schedule.invalidate();
                first = false;
              },
              onFail: drop,
            });
          let made: ReturnType<typeof createSplatLayer>;
          try {
            made = start();
          } catch {
            // a driver or a browser that throws where it should answer
            made = 'bad_data';
          }
          if (typeof made === 'string') {
            drop(made);
            return;
          }
          splats = made;
          // the next frame asks for the first order
          schedule.invalidate();
        },
        () => {
          // the code for it did not arrive
          if (request === asked && !lost) drop('no_worker');
        },
      );
    },
    reveal(marker) {
      const shownFloor = shownFloors(model, view).find((s) => s.floor.id === view.floorId);
      if (!shownFloor || marker.floorId !== view.floorId || size.width === 0) return;
      // judged where the view is going, not where an ease has got to
      const to = ease?.to ?? orbit;
      const at = projector(viewProjection(to, size.width, size.height))(marker);
      if (at && inside(at.x, size.width) && inside(at.y, size.height)) return;
      moved = true;
      const target = toWorld(marker.x, marker.y, marker.z, shownFloor.lift);
      go(clampOrbit({ ...to, target }, loose(viewBounds(model, view))));
    },
    orbit: () => (moved ? (ease?.to ?? orbit) : null),
    destroy() {
      schedule.dispose();
      asked++;
      clearTimeout(sharpen);
      splats?.destroy();
      slot.removeEventListener('pointerdown', press);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      observer?.disconnect();
      stopControls();
      document.removeEventListener('visibilitychange', hidden);
      canvas.removeEventListener('webglcontextlost', contextLost);
      canvas.removeEventListener('webglcontextrestored', contextRestored);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.remove();
    },
  };
}
