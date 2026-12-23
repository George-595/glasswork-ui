/* The glass engine: fits lens maps and filters to the kit's glass surfaces, and keeps them fitted.

   Loaded only once some surface is glass (LiquidGlass imports it lazily), so enterprise pages,
   phones and the server never download it.

   How it stays cheap:
   - Event driven, no loop. A surface is fitted when it's first seen, and again only when its
     size settles after changing (ResizeObserver, then 140 ms of stillness). Nothing runs on a
     still page, and nothing runs per scrolled frame: the browser moves a backdrop filter with
     its element by itself.
   - One map per size. Maps are cached by size, rounded to 2 px, so a list of same-size cards
     shares one set of pictures and one SVG filter.
   - A frame budget. Fitting is queued and done a few milliseconds a frame, surfaces in view
     first; surfaces out of view wait until they are seen (IntersectionObserver).
   - Big surfaces only frost. Bending a backdrop costs in proportion to its area, so glass over
     HUGE square px keeps the rim and the frost and is not bent.
   - While a surface is being resized (a drawer opening, a card growing), it frosts only, then
     gets its new lens once it stops. */

import { type LensPixels, renderLens } from './lens';

export interface GlassOptions {
  /** Bend the backdrop (Chromium only); false keeps frost and rim. */
  bend: boolean;
  /** Most sideways travel at the rim, CSS px. */
  refraction: number;
  /** Frost under the bend, CSS px of blur. */
  frost: number;
  /** Rim band that bends, CSS px. */
  bezel: number;
  /** Fill left at the very edge, 0..1. */
  rimFill: number;
  /** How far in the fill reaches full strength, CSS px. */
  band: number;
  /** A phone or low-power device: rim and fill only, no backdrop filter of the engine's own
      (the surface keeps whatever its CSS already gives it). */
  lite?: boolean;
}

export interface Glass {
  update(options: GlassOptions): void;
  stop(): void;
}

/** Above this area (CSS px squared) a surface is not bent, and no rim or fill picture is painted for it: the
    pictures are as big as the surface, so a tall card costs megapixels of encoding. It keeps its own CSS. */
const HUGE = 240_000;
const SETTLE_MS = 140;
const BUDGET_MS = 5;
const CACHE = 48;
const NS = 'http://www.w3.org/2000/svg';

interface Pictures {
  key: string;
  displacement: string;
  rim: string;
  fill: string;
  width: number;
  height: number;
}

/* ---- pictures ------------------------------------------------------------------------------ */

const pictures = new Map<string, Pictures>();

function encode(width: number, height: number, rgba: Uint8ClampedArray): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return '';
  context.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return canvas.toDataURL('image/png');
}

function picturesFor(
  width: number,
  height: number,
  radius: number,
  o: GlassOptions,
): Pictures | null {
  const key = `${width}x${height}r${radius}b${o.bezel}f${o.rimFill}w${o.band}`;
  const hit = pictures.get(key);
  if (hit) {
    pictures.delete(key);
    pictures.set(key, hit);
    return hit;
  }
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  // the bend is smooth, half resolution is plenty; the rim is a crisp line, so full
  const smooth: LensPixels = renderLens(
    { width, height, radius, bezel: o.bezel },
    0.5,
    o.rimFill,
    o.band,
  );
  const sharp: LensPixels = renderLens(
    { width, height, radius, bezel: o.bezel },
    dpr,
    o.rimFill,
    o.band,
  );
  const made: Pictures = {
    key,
    width,
    height,
    displacement: encode(smooth.width, smooth.height, smooth.displacement),
    rim: encode(sharp.width, sharp.height, sharp.rim),
    fill: encode(sharp.width, sharp.height, sharp.fill),
  };
  if (!made.displacement) return null;
  pictures.set(key, made);
  while (pictures.size > CACHE) {
    const oldest = pictures.keys().next().value;
    if (oldest === undefined) break;
    pictures.delete(oldest);
    dropFilter(oldest);
  }
  return made;
}

/* ---- filters: one per size and strength, shared --------------------------------------------- */

let defs: SVGSVGElement | null = null;
const filters = new Map<string, { id: string; uses: number }>();
let made = 0;

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  return element;
}

function container(): SVGSVGElement {
  if (defs?.isConnected) return defs;
  defs = svg('svg', { width: 0, height: 0, 'aria-hidden': 'true', focusable: 'false' });
  defs.setAttribute('class', 'ui-lg-defs');
  document.body.append(defs);
  return defs;
}

/* Frost, then the bend three times with slightly different strengths, one per colour, laid back
   together: the rim splits white light a touch, as thick glass does. Then a little more colour. */
function filterFor(p: Pictures, refraction: number, frost: number): string {
  const key = `${p.key}|${refraction}|${frost}`;
  const known = filters.get(key);
  if (known) {
    known.uses++;
    return known.id;
  }
  const id = `ui-lg-lens-${++made}`;
  const filter = svg('filter', {
    id,
    x: 0,
    y: 0,
    width: p.width,
    height: p.height,
    filterUnits: 'userSpaceOnUse',
    'color-interpolation-filters': 'sRGB',
  });
  filter.dataset.key = key;
  filter.append(
    svg('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: frost, result: 'frost' }),
    svg('feImage', {
      href: p.displacement,
      x: 0,
      y: 0,
      width: p.width,
      height: p.height,
      preserveAspectRatio: 'none',
      result: 'map',
    }),
  );
  const channels: [string, number, string][] = [
    ['r', 1, '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0'],
    ['g', 0.94, '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0'],
    ['b', 0.88, '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0'],
  ];
  for (const [name, share, matrix] of channels) {
    filter.append(
      svg('feDisplacementMap', {
        in: 'frost',
        in2: 'map',
        scale: Math.round(refraction * 2 * share * 100) / 100,
        xChannelSelector: 'R',
        yChannelSelector: 'G',
        result: `bent-${name}`,
      }),
      svg('feColorMatrix', { in: `bent-${name}`, type: 'matrix', values: matrix, result: name }),
    );
  }
  filter.append(
    svg('feBlend', { in: 'r', in2: 'g', mode: 'screen', result: 'rg' }),
    svg('feBlend', { in: 'rg', in2: 'b', mode: 'screen', result: 'rgb' }),
    svg('feColorMatrix', { in: 'rgb', type: 'saturate', values: 1.35 }),
  );
  container().append(filter);
  filters.set(key, { id, uses: 1 });
  return id;
}

function releaseFilter(id: string): void {
  for (const [key, entry] of filters) {
    if (entry.id !== id) continue;
    entry.uses--;
    if (entry.uses <= 0) {
      filters.delete(key);
      document.getElementById(id)?.remove();
    }
    return;
  }
}

function dropFilter(picturesKey: string): void {
  for (const [key, entry] of filters) {
    if (!key.startsWith(`${picturesKey}|`) || entry.uses > 0) continue;
    filters.delete(key);
    document.getElementById(entry.id)?.remove();
  }
}

/* ---- the queue ------------------------------------------------------------------------------ */

interface Surface {
  element: HTMLElement;
  options: GlassOptions;
  seen: boolean;
  queued: boolean;
  filter: string | null;
  fitted: string;
  timer: ReturnType<typeof setTimeout> | undefined;
}

const queue = new Set<Surface>();
let frame = 0;

function schedule(surface: Surface): void {
  if (!surface.seen || surface.queued) return;
  surface.queued = true;
  queue.add(surface);
  if (!frame) frame = requestAnimationFrame(drain);
}

function drain(): void {
  frame = 0;
  const start = performance.now();
  for (const surface of queue) {
    queue.delete(surface);
    surface.queued = false;
    if (surface.element.isConnected) fit(surface);
    if (performance.now() - start > BUDGET_MS) break;
  }
  if (queue.size) frame = requestAnimationFrame(drain);
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Takes everything a fit put on the element back off: a map left behind is stretched over the new size. */
function clear(surface: Surface): void {
  if (surface.filter) releaseFilter(surface.filter);
  surface.filter = null;
  for (const name of ['--lg-rim', '--lg-fill-mask', '--lg-lens'])
    surface.element.style.removeProperty(name);
  surface.element.removeAttribute('data-lg-lens');
}

function fit(surface: Surface): void {
  const { element, options } = surface;
  const width = even(element.offsetWidth);
  const height = even(element.offsetHeight);
  const radius = Math.round(Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0);
  const state = `${width}|${height}|${radius}|${JSON.stringify(options)}`;
  if (state === surface.fitted) return;
  if (width * height > HUGE) {
    // marked as fitted, so that a later resize is seen and a smaller surface is painted again
    surface.fitted = state;
    clear(surface);
    return;
  }
  const p = picturesFor(width, height, radius, options);
  if (!p) return;
  surface.fitted = state;
  element.style.setProperty('--lg-rim', `url("${p.rim}")`);
  element.style.setProperty('--lg-fill-mask', `url("${p.fill}")`);
  const bend = options.bend && !options.lite;
  const next = bend ? filterFor(p, options.refraction, options.frost) : null;
  if (surface.filter) releaseFilter(surface.filter);
  surface.filter = next;
  if (next) element.style.setProperty('--lg-lens', `url("#${next}")`);
  else element.style.removeProperty('--lg-lens');
  element.setAttribute('data-lg-lens', next ? 'bend' : options.lite ? 'rim' : 'frost');
}

/* ---- watching ------------------------------------------------------------------------------- */

const surfaces = new WeakMap<Element, Surface>();
let sized: ResizeObserver | null = null;
let seen: IntersectionObserver | null = null;

function onSized(entries: ResizeObserverEntry[]): void {
  for (const entry of entries) {
    const surface = surfaces.get(entry.target);
    if (!surface?.fitted) continue;
    // moving: frost only until it settles
    surface.element.setAttribute('data-lg-moving', '');
    clearTimeout(surface.timer);
    surface.timer = setTimeout(() => {
      surface.element.removeAttribute('data-lg-moving');
      schedule(surface);
    }, SETTLE_MS);
  }
}

function onSeen(entries: IntersectionObserverEntry[]): void {
  for (const entry of entries) {
    const surface = surfaces.get(entry.target);
    if (!surface) continue;
    surface.seen = entry.isIntersecting;
    if (surface.seen) schedule(surface);
  }
}

/** Starts fitting glass to `element`. */
export function attachGlass(element: HTMLElement, options: GlassOptions): Glass {
  sized ??= new ResizeObserver(onSized);
  seen ??= new IntersectionObserver(onSeen, { rootMargin: '200px' });
  const surface: Surface = {
    element,
    options,
    seen: false,
    queued: false,
    filter: null,
    fitted: '',
    timer: undefined,
  };
  surfaces.set(element, surface);
  sized.observe(element);
  seen.observe(element);
  return {
    update(next) {
      surface.options = next;
      schedule(surface);
    },
    stop() {
      sized?.unobserve(element);
      seen?.unobserve(element);
      queue.delete(surface);
      clearTimeout(surface.timer);
      surfaces.delete(element);
      clear(surface);
      element.removeAttribute('data-lg-moving');
    },
  };
}

/** Forgets every cached picture and filter (tests, or after a big DPR change). */
export function resetGlass(): void {
  pictures.clear();
  for (const entry of filters.values()) document.getElementById(entry.id)?.remove();
  filters.clear();
}
