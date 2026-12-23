/* The splat layer of the 3D plan: the scan in one texture, an order in one buffer, a worker that
   sorts. The engine fetches this with import() only when there is a scan, and draws it first. */
import type { PlanScan, PlanScanFallback } from '../types';
import { eyeOf, lookAt, type Mat4, multiply, type Orbit, perspectiveOf, type Vec3 } from './math';
import type { SortRequest } from './splat.worker';
import { maxSplats, positionsOf, readScan, thin } from './splat-format';
import { SPLAT_FRAGMENT, SPLAT_VERTEX } from './splat-shaders';
import { depthWeights } from './splat-sort';

/** A new order is asked for when the view has turned this many degrees, or moved this far. */
const TURNED = Math.cos(Math.PI / 180);
const MOVED = 0.05;
const ROW = 1024;

export interface SplatOptions {
  gl: WebGL2RenderingContext;
  scan: PlanScan;
  coarse: boolean;
  lowPower: boolean;
  /** An order has arrived: draw again. */
  onOrder: () => void;
  onFail: (why: PlanScanFallback) => void;
}

export interface SplatLayer {
  /** Whether there is an order to draw by. */
  ready: () => boolean;
  /** Draws under everything else, leaving depth untouched. `lift` is the floor's height and
      `cut` the height above which nothing shows, both in world metres. The caller puts its own
      program back. */
  draw: (orbit: Orbit, width: number, height: number, lift: number, cut: number) => void;
  destroy: () => void;
}

/** Scan coordinates to world metres: the scan's matrix gives plan millimetres, z up. */
function toScene(matrix: Float32Array, lift: number): Mat4 {
  const plan = new Float32Array([0.001, 0, 0, 0, 0, 0, -0.001, 0, 0, 0.001, 0, 0, 0, lift, 0, 1]);
  return multiply(plan, matrix);
}

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, SPLAT_VERTEX],
    [gl.FRAGMENT_SHADER, SPLAT_FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    // goes with the program
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : null;
}

/** The scan ready to draw, or the reason there is none. */
export function createSplatLayer(options: SplatOptions): SplatLayer | PlanScanFallback {
  const { gl, scan, onOrder, onFail } = options;
  const read = readScan(scan.data);
  if (typeof read === 'string') return read;
  if (scan.matrix.length !== 16 || !scan.matrix.every(Number.isFinite)) return 'bad_data';
  const splats = thin(read, maxSplats(options.coarse, options.lowPower));
  const { count, min, max, words } = splats;

  const program = link(gl);
  if (!program) return 'no_webgl2';

  const texture = gl.createTexture();
  gl.getError();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, ROW, Math.ceil(count / ROW));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  // whole rows, then what is left of the last one: the words go up as they are, uncopied
  const rows = Math.floor(count / ROW);
  const rest = count - rows * ROW;
  const put = (row: number, width: number, height: number) =>
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      row,
      width,
      height,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      words,
      row * ROW * 4,
    );
  if (rows) put(0, ROW, rows);
  if (rest) put(rows, rest, 1);

  const vertices = gl.createVertexArray();
  const indices = gl.createBuffer();
  gl.bindVertexArray(vertices);
  gl.bindBuffer(gl.ARRAY_BUFFER, indices);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.bindVertexArray(null);

  const at = (name: string) => gl.getUniformLocation(program, name);
  const uniforms = {
    model: at('uModel'),
    view: at('uView'),
    projection: at('uProjection'),
    viewport: at('uViewport'),
    min: at('uMin'),
    range: at('uRange'),
    log: at('uLog'),
    cut: at('uCut'),
  };

  let ordered = false;
  let flying = false;
  let gone = false;
  // the view last asked about, and one waiting for the worker to be free
  let asked: { forward: Vec3; eye: Vec3; lift: number } | null = null;
  let waiting: SortRequest | null = null;

  let worker: Worker | null = null;
  const send = (request: SortRequest) => {
    flying = true;
    worker?.postMessage(request);
  };
  const destroy = () => {
    if (gone) return;
    gone = true;
    worker?.terminate();
    gl.deleteTexture(texture);
    gl.deleteBuffer(indices);
    gl.deleteVertexArray(vertices);
    gl.deleteProgram(program);
  };
  const fail = (why: PlanScanFallback) => {
    if (gone) return;
    destroy();
    onFail(why);
  };

  if (gl.getError() === gl.OUT_OF_MEMORY) {
    destroy();
    return 'too_big';
  }

  // started last, so a driver that throws above leaves no thread running
  try {
    worker = new Worker(new URL('./splat.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    destroy();
    return 'no_worker';
  }
  worker.onerror = () => fail('no_worker');
  worker.onmessage = (event: MessageEvent<Uint32Array<ArrayBuffer>>) => {
    if (gone) return;
    flying = false;
    gl.bindBuffer(gl.ARRAY_BUFFER, indices);
    gl.bufferData(gl.ARRAY_BUFFER, event.data, gl.DYNAMIC_DRAW);
    ordered = true;
    if (waiting) send(waiting);
    waiting = null;
    onOrder();
  };
  const positions = positionsOf(splats);
  worker.postMessage({ positions } satisfies SortRequest, [positions.buffer]);

  /* Ask for an order if this view differs enough from the last asked about. */
  const ask = (orbit: Orbit, lift: number) => {
    const eye = eyeOf(orbit);
    const d: Vec3 = [orbit.target[0] - eye[0], orbit.target[1] - eye[1], orbit.target[2] - eye[2]];
    const length = Math.hypot(...d) || 1;
    const forward: Vec3 = [d[0] / length, d[1] / length, d[2] / length];
    if (
      asked &&
      asked.lift === lift &&
      forward[0] * asked.forward[0] +
        forward[1] * asked.forward[1] +
        forward[2] * asked.forward[2] >
        TURNED &&
      Math.hypot(eye[0] - asked.eye[0], eye[1] - asked.eye[1], eye[2] - asked.eye[2]) < MOVED
    )
      return;
    asked = { forward, eye, lift };
    const request = { weights: depthWeights(forward, toScene(scan.matrix, lift), min, max) };
    // one in flight at most; the latest wins
    if (flying) waiting = request;
    else send(request);
  };

  return {
    ready: () => ordered,
    draw(orbit, width, height, lift, cut) {
      if (gone) return;
      ask(orbit, lift);
      if (!ordered) return;
      // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
      gl.useProgram(program);
      gl.uniformMatrix4fv(uniforms.model, false, toScene(scan.matrix, lift));
      gl.uniformMatrix4fv(uniforms.view, false, lookAt(eyeOf(orbit), orbit.target, [0, 1, 0]));
      gl.uniformMatrix4fv(uniforms.projection, false, perspectiveOf(width, height));
      gl.uniform2f(uniforms.viewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.uniform3f(uniforms.min, ...min);
      gl.uniform3f(uniforms.range, max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      // the scales are in scan units: the model matrix takes them to the world
      gl.uniform2f(uniforms.log, splats.logMin, splats.logMax - splats.logMin);
      gl.uniform1f(uniforms.cut, cut);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(vertices);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      gl.bindVertexArray(null);
      gl.enable(gl.DEPTH_TEST);
    },
    destroy,
  };
}
