import { cssVar } from '@apps/colors';
import {
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLowPower } from '../effects/lowPower';
import { type GlassMode, useGlassEnvironment } from './environment';

/* LiquidGlass: the kit's Liquid Glass on one element, drawn by the glass engine (engine/).

   In the glass skin the element gets three things, none of which touch its content:
   - its backdrop bent through a squircle rim by Snell's law, each colour a little further than
     the last, over a light frost (Chromium: an SVG filter in backdrop-filter);
   - the light its rim catches, a picture painted once per size, in the `lens-light` effect;
   - its fill, thinned only across the outer rim band so the bend shows at the edge.
   Safari and Firefox can't run an SVG filter on a backdrop: they get the frost and the rim.
   A phone or any low-power device gets the rim light and the thinned fill (`rim`): pictures
   painted once per size, with no backdrop filter added, so scrolling costs what it did before.

   Colour: roles only. The fill is a surface role (surface, raised, overlay, bar); the rim and
   the shade are the lens-* effects (liquid-glass.css). AA: the fill is whole further in than
   `band` px; keep text inside that (card padding is 16px). */

export type GlassFill = 'surface' | 'raised' | 'overlay' | 'bar';
export type GlassMaterialName = 'regular' | 'clear';

export interface LiquidGlassOptions {
  /** Most sideways travel at the rim, CSS px. Default 60. */
  refraction?: number;
  /** `regular` frosts the backdrop more; `clear` bends it nearly unblurred, the strongest look. */
  material?: GlassMaterialName;
  /** The fill token drawn under the content. */
  fill?: GlassFill;
  /** Rim band, CSS px, across which the fill thins so the bend shows. */
  band?: number;
  /** Fill left at the very rim, 0..1 of the token fill. */
  rimFill?: number;
  /** Bend at all. Default true. False keeps the frost and the rim: for a surface that scrolls
      in a long list. */
  lens?: boolean;
}

export interface LiquidGlassBinding<T extends HTMLElement> {
  /** Attach to the glass element. */
  ref: (element: T | null) => void;
  mode: GlassMode;
  /** Spread on the glass element (merge className and style with your own). */
  props: { className: string; 'data-lg': GlassMode; style?: CSSProperties };
  /** Render as children of the glass element (anywhere; they sit beneath the content). */
  layers: ReactNode;
}

/** `materials.regular.refraction` (optics.ts), kept here so the hook does not import the optics. A test holds them equal. */
export const DEFAULT_REFRACTION = 60;

type Engine = typeof import('./engine/engine');
let engine: Engine | null = null;
let loading: Promise<Engine> | null = null;
function loadEngine(): Promise<Engine> {
  loading ??= import('./engine/engine').then(
    (m) => {
      engine = m;
      return m;
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

const useLayout = typeof document === 'undefined' ? useEffect : useLayoutEffect;

export function useLiquidGlass<T extends HTMLElement = HTMLElement>(
  options: LiquidGlassOptions = {},
): LiquidGlassBinding<T> {
  const {
    refraction = DEFAULT_REFRACTION,
    material = 'clear',
    fill = 'surface',
    band = 14,
    rimFill = 0.65,
    lens = true,
  } = options;
  const env = useGlassEnvironment();
  const lowPower = useLowPower();
  // refract: Chromium on a capable desktop. blur: Safari or Firefox, frost and rim.
  // A phone or low-power device: rim and fill only (lite), never a backdrop filter of our own.
  const glass = env.mode === 'refract' || env.mode === 'blur';
  const bend = env.mode === 'refract' && lens && !lowPower;
  const [element, setElement] = useState<T | null>(null);
  const live = useRef<import('./engine/engine').Glass | null>(null);
  const frost = material === 'regular' ? 8 : 2.5;
  // one object per distinct set of settings (no JSON per render: a page of glass cards re-renders often)
  const settings = useMemo(
    () => ({ bend, refraction, frost, bezel: 18, rimFill, band, lite: lowPower }),
    [bend, refraction, frost, rimFill, band, lowPower],
  );

  useLayout(() => {
    if (!glass || !element) return;
    let gone = false;
    const start = (m: Engine) => {
      if (gone || typeof IntersectionObserver === 'undefined') return;
      live.current = m.attachGlass(element, settings);
    };
    if (engine) start(engine);
    else loadEngine().then(start, () => {});
    return () => {
      gone = true;
      live.current?.stop();
      live.current = null;
    };
    // settings changes go through update() below, without starting over
  }, [glass, element]);
  useEffect(() => {
    live.current?.update(settings);
  }, [settings]);

  const ref = useCallback((node: T | null) => setElement(node), []);
  const mode: GlassMode = env.mode === 'refract' && !lens ? 'blur' : env.mode;
  if (!glass) return { ref, mode, props: { className: 'ui-lg', 'data-lg': mode }, layers: null };
  return {
    ref,
    mode,
    props: {
      className: 'ui-lg',
      'data-lg': mode,
      style: { ['--lg-fill' as string]: cssVar(fill) },
    },
    layers: (
      <>
        <span className="ui-lg-layer ui-lg-fill" aria-hidden="true" />
        <span className="ui-lg-layer ui-lg-light" aria-hidden="true" />
      </>
    ),
  };
}

type GlassTag = 'div' | 'section' | 'aside' | 'header' | 'nav' | 'article' | 'footer' | 'main';

export interface LiquidGlassProps extends HTMLAttributes<HTMLElement>, LiquidGlassOptions {
  as?: GlassTag;
  ref?: Ref<HTMLElement>;
}

/** An element with the Liquid Glass backdrop; a plain element outside the
    glass skin. Give it the surface class it replaces (e.g. ui-card). */
export function LiquidGlass({
  as: Tag = 'div',
  refraction,
  material,
  fill,
  band,
  rimFill,
  lens,
  className,
  style,
  children,
  ref,
  ...rest
}: LiquidGlassProps) {
  const glass = useLiquidGlass<HTMLElement>({ refraction, material, fill, band, rimFill, lens });
  const setRef = glass.ref;
  const merged = useCallback(
    (node: HTMLElement | null) => {
      setRef(node);
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [setRef, ref],
  );
  return (
    <Tag
      {...rest}
      ref={merged}
      data-lg={glass.props['data-lg']}
      className={className ? `${glass.props.className} ${className}` : glass.props.className}
      style={glass.props.style ? { ...style, ...glass.props.style } : style}
    >
      {glass.layers}
      {children}
    </Tag>
  );
}
