/* The 3D plan's engine: one canvas and context, the mesh in three buffers, one program, two
   passes (opaque, then see-through with depth writes off), the camera and its controls, and a
   frame only when something changed. PlanScene fetches it with import(), so none of this is in a
   server render or a first load. */
import type { PlanMarker, PlanModel, PlanPoint } from '../types';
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
  viewProjection,
} from './math';
import { buildMesh, type Mesh, type SceneView, shownFloors, viewBounds } from './mesh';
import { createSchedule, TOUCH_INTERVAL } from './schedule';
import { FRAGMENT_SHADER, VERTEX_SHADER } from './shaders';

/** A palette slot: red, green, blue and opacity, 0 to 1. */
export type Rgba = readonly [number, number, number, number];

/** How near the box's edge a focused marker may be before the view moves to it, CSS px. */
const REVEAL_MARGIN = 32;

const inside = (n: number, length: number) => n >= REVEAL_MARGIN && n <= length - REVEAL_MARGIN;

/** Half a marker's button: how far inside the box one that is out of view waits, CSS px. */
const PARKED = 16;

export interface MarkerSpot extends PlanPoint {
  /** Out of view: parked at the nearest edge, to be drawn unseen. */
  outside?: boolean;
}

/** A button left far outside the box would make the browser scroll the whole page after it when
    it is focused (and the scene, scrolled away, would give its context up). */
function park(at: PlanPoint | null, width: number, height: number): MarkerSpot | null {
  if (!at || (at.x >= 0 && at.x <= width && at.y >= 0 && at.y <= height)) return at;
  const within = (n: number, length: number) => Math.min(length - PARKED, Math.max(PARKED, n));
  return { x: within(at.x, width), y: within(at.y, height), outside: true };
}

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
  onFrame: (project: (marker: PlanMarker) => MarkerSpot | null) => void;
  onLost: () => void;
  onRestored: () => void;
}

export interface PlanSceneEngine {
  setScene: (model: PlanModel, view: SceneView) => void;
  setPalette: (colours: readonly Rgba[]) => void;
  command: (command: Command | 'reset') => void;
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

function paint(gl: Gl, parts: NonNullable<ReturnType<typeof setUp>>, mesh: Mesh, matrix: Mat4) {
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.clearColor(0, 0, 0, 0);
  gl.depthMask(true);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix4fv(parts.viewProjection, false, matrix);
  gl.disable(gl.BLEND);
  gl.uniform1f(parts.alpha, 1);
  if (mesh.opaqueCount > 0) gl.drawArrays(gl.TRIANGLES, 0, mesh.opaqueCount);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  for (const range of mesh.transparentRanges) {
    gl.uniform1f(parts.alpha, range.alpha);
    gl.drawArrays(gl.TRIANGLES, range.start, range.count);
  }
}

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
    paint(gl, parts, mesh, matrix);
    const spot = projector(matrix);
    const { width, height } = size;
    onFrame((marker) => park(spot(marker), width, height));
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

  const resize = () => {
    const width = slot.clientWidth;
    const height = slot.clientHeight;
    if (width === size.width && height === size.height) return;
    size = { width, height };
    const pixels = pixelSize(width, height, window.devicePixelRatio, { coarse, lowPower });
    canvas.width = pixels.width;
    canvas.height = pixels.height;
    if (!moved) orbit = fitted();
    schedule.invalidate();
  };
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  observer?.observe(slot);
  resize();

  const stopControls = bindControls(slot, (change) => {
    const next = applyChange(orbit, change, size.height, loose(viewBounds(model, view)));
    if (change.type === 'zoom' && next.distance === orbit.distance) return false;
    moved = true;
    ease = null;
    orbit = next;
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
    options.onLost();
  };
  const contextRestored = () => options.onRestored();
  canvas.addEventListener('webglcontextlost', contextLost);
  canvas.addEventListener('webglcontextrestored', contextRestored);

  return {
    setScene(nextModel, nextView) {
      const refit =
        mesh !== null && (nextView.floorId !== view.floorId || nextView.stack !== view.stack);
      model = nextModel;
      view = nextView;
      mesh = buildMesh(model, view);
      parts.upload(mesh);
      if (refit) {
        moved = false;
        go(fitted());
        return;
      }
      if (!moved) orbit = fitted();
      schedule.invalidate();
    },
    setPalette(colours) {
      gl.uniform4fv(parts.palette, new Float32Array(colours.flatMap((c) => [...c])));
      schedule.invalidate();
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
