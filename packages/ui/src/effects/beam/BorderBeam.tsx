import { type HTMLAttributes, useEffect, useRef } from 'react';
import { cn } from '../../lib/cn';
import { useReducedMotion } from '../useReducedMotion';
import { type ReaderMood, useReaderMood } from './mood';

/* BorderBeam — a dotted light that runs round a surface's edge while it is working.

   For the moments something is being made for the reader: an answer being written, a report
   being built, a graph being drawn. The beam says "busy, here" without covering the content,
   and stops the moment the work does. It is not decoration: switch it on only while `active`
   work is under way (TASTE.md #8, motion that explains a change of state).

   How it is drawn (the kit's own; nothing copied):
   - one layer on the edge, `.ui-beam`, masked twice: to a ring as wide as the border, and to a
     grid of dots, so the light reads as a dotted, dithered line instead of a glowing stroke;
   - inside it one square of conic gradient, `.ui-beam-light`, a bright head with a fading tail,
     sized to the surface's diagonal and turned by the Web Animations API. Only `rotate` moves,
     so the browser composites it without repainting: cheap enough for a phone;
   - it pauses while off screen (IntersectionObserver) and in a hidden tab (the browser does
     that already);
   - the colour is a role (`primary` by default; `color` takes another, as `var(--role)`).

   Reduced motion: no turning. The ring of dots shows still and faint, and aria-busy carries the
   meaning. Forced colours: hidden (effects.css). Before hydration the ring is still too.

   Mood (opt-in, off by default): `sense` asks the on-device mood sensor (./mood.ts) whether the
   reader seems frustrated (rage clicks, scrolling back and forth, repeated errors). When it
   thinks so, the beam slows to under half speed, dims and drops to the muted text colour, so a
   working state stops shouting at someone already annoyed. `mood` sets it by hand instead.
   No camera, nothing stored, nothing sent. */
export interface BorderBeamProps extends HTMLAttributes<HTMLDivElement> {
  /** The work is under way: the beam runs. Default true. Sets aria-busy. */
  active?: boolean;
  /** Seconds for one lap. Default 3.2. */
  duration?: number;
  /** The beam's colour, as a role: `var(--primary)` (default), `var(--fg-muted)`… */
  color?: string;
  /** Paint the card surface (fill, border, radius, elevation), as Card does. */
  surface?: boolean;
  /** Inner padding, from the spacing scale: `sm` 12px, `md` 16px. Default none. */
  pad?: 'none' | 'sm' | 'md';
  /** Opt-in: sense the reader's mood on this device and calm the beam when they seem
      frustrated. Default false. */
  sense?: boolean;
  /** Set the mood by hand (wins over `sense`). */
  mood?: ReaderMood;
}

/** Card's surface: fill, border, radius and elevation, from the roles. */
const SURFACE =
  'ui-card rounded-lg border border-solid border-border bg-surface text-fg [box-shadow:var(--elev-card)]';

const PAD = { none: '', sm: 'p-3', md: 'p-4' } as const;

/** How much slower the beam runs when the reader seems strained. */
export const BEAM_CALM_RATE = 0.4;

/** Play or pause the lap, at the speed the mood asks for (eased, so the beam never jumps). */
function steer(lap: Animation | null, running: boolean, mood: ReaderMood) {
  if (!lap) return;
  const rate = mood === 'strained' ? BEAM_CALM_RATE : 1;
  if (typeof lap.updatePlaybackRate === 'function') lap.updatePlaybackRate(rate);
  else lap.playbackRate = rate;
  if (running) lap.play();
  else lap.pause();
}

export function BorderBeam({
  active = true,
  duration = 3.2,
  color,
  surface = false,
  pad = 'none',
  sense = false,
  mood: moodProp,
  className,
  style,
  children,
  ...props
}: BorderBeamProps) {
  const reduced = useReducedMotion();
  const sensed = useReaderMood(sense && moodProp === undefined);
  const mood = moodProp ?? sensed;
  const host = useRef<HTMLDivElement>(null);
  const light = useRef<HTMLSpanElement>(null);
  const run = useRef<Animation | null>(null);
  const onScreen = useRef(true);
  // the latest wishes, for the effects that outlive a render
  const want = useRef({ active, mood });
  useEffect(() => {
    want.current = { active, mood };
  });

  // size the light to the diagonal, so its square always covers the whole edge
  useEffect(() => {
    const el = host.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const size = () => {
      const { width, height } = el.getBoundingClientRect();
      el.style.setProperty('--beam-d', `${Math.ceil(Math.hypot(width, height)) + 8}px`);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // the lap: one infinite rotation, created once per duration, never restarted by a mood change
  useEffect(() => {
    const el = light.current;
    if (!el || reduced || typeof el.animate !== 'function') return;
    const lap = el.animate([{ rotate: '0turn' }, { rotate: '1turn' }], {
      duration: duration * 1000,
      iterations: Number.POSITIVE_INFINITY,
    });
    run.current = lap;
    steer(lap, want.current.active && onScreen.current, want.current.mood);
    return () => {
      lap.cancel();
      run.current = null;
    };
  }, [duration, reduced]);

  // run only while active and on screen; ease the speed when the mood changes (no jump)
  useEffect(() => {
    steer(run.current, active && onScreen.current, mood);
  }, [active, mood]);

  useEffect(() => {
    const el = host.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([entry]) => {
      onScreen.current = entry?.isIntersecting ?? true;
      steer(run.current, want.current.active && onScreen.current, want.current.mood);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div
      {...props}
      ref={host}
      aria-busy={active || undefined}
      data-beam={active ? 'on' : 'off'}
      data-mood={mood === 'strained' ? 'calm' : undefined}
      data-motion={reduced ? 'off' : undefined}
      className={cn('ui-beam-host', surface && SURFACE, PAD[pad], className)}
      style={color ? { ...style, ['--beam-c' as string]: color } : style}
    >
      {children}
      <span aria-hidden="true" className="ui-beam">
        <span ref={light} className="ui-beam-light" />
      </span>
    </div>
  );
}
