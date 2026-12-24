/* Liquid: glass controls for glass laid over a picture, as iOS 26 draws them. Each is a native
   control underneath (a checkbox with role="switch", a range input, radios, buttons), so the
   keyboard, screen readers and forms work as they always do; the glass is drawn over it.

   What makes them feel alive costs nothing per frame: the moving part is a LiquidGlass lens,
   moved with a transform on a spring curve (liquid-controls.css), and pressing it only changes
   an attribute, which scales the lens up into a magnifier. The engine fits each lens once per
   size; a transform never refits it. */

import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useRef,
  useState,
} from 'react';
import { type GlassMaterialName, useLiquidGlass } from '../LiquidGlass';

function cx(...names: (string | false | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

/** Held while a pointer is down on the element: the lens lifts. */
function usePressed(): [
  boolean,
  { onPointerDown(): void; onPointerUp(): void; onPointerCancel(): void; onPointerLeave(): void },
] {
  const [pressed, setPressed] = useState(false);
  const down = useCallback(() => setPressed(true), []);
  const up = useCallback(() => setPressed(false), []);
  return [
    pressed,
    { onPointerDown: down, onPointerUp: up, onPointerCancel: up, onPointerLeave: up },
  ];
}

type PressEvent = PointerEvent<HTMLButtonElement>;

/** Which item is the row's one tab stop: the chosen one, or the first when none is. */
const tabStop = (items: Choice[], value: string) =>
  Math.max(
    0,
    items.findIndex((item) => item.value === value),
  );

/* ---- Backdrop and Pane ------------------------------------------------------------------- */

export interface BackdropProps {
  /** The picture the glass sits over (decorative: give the page its own words). */
  src: string;
  /** CSS aspect ratio of the frame. Default 16 / 10. */
  ratio?: string;
  align?: 'center' | 'start' | 'end';
  className?: string;
  children?: ReactNode;
}

/** A framed picture with glass laid over it, centred in a column. */
export function Backdrop({
  src,
  ratio = '16 / 10',
  align = 'center',
  className,
  children,
}: BackdropProps) {
  return (
    <div className={cx('ui-lq-backdrop', className)} style={{ aspectRatio: ratio }}>
      <img className="ui-lq-picture" src={src} alt="" decoding="async" draggable={false} />
      <div className="ui-lq-over" data-align={align}>
        {children}
      </div>
    </div>
  );
}

export interface PaneProps {
  /** `regular` frosts what is behind, `clear` lets it through. */
  variant?: GlassMaterialName;
  padding?: 'sm' | 'md' | 'lg';
  /** Lifts a little under the pointer. */
  interactive?: boolean;
  className?: string;
  children?: ReactNode;
}

/** A free-standing piece of glass. */
export function Pane({
  variant = 'regular',
  padding = 'md',
  interactive,
  className,
  children,
}: PaneProps) {
  const {
    ref: bind,
    props: lg,
    layers,
  } = useLiquidGlass<HTMLDivElement>({
    material: variant,
    fill: 'surface',
    rimFill: 0.2,
    band: 10,
  });
  return (
    <div
      ref={bind}
      data-lg={lg['data-lg']}
      data-variant={variant}
      data-padding={padding}
      data-interactive={interactive ? '' : undefined}
      className={cx(lg.className, 'ui-lq-pane', className)}
      style={lg.style}
    >
      {layers}
      {children}
    </div>
  );
}

/* ---- the lens: the moving glass part ----------------------------------------------------- */

function Lens({ className, style }: { className: string; style?: CSSProperties }) {
  const {
    ref: bind,
    props: lg,
    layers,
  } = useLiquidGlass<HTMLSpanElement>({
    material: 'clear',
    fill: 'surface',
    rimFill: 0.05,
    band: 6,
    refraction: 24,
  });
  return (
    <span
      ref={bind}
      aria-hidden="true"
      data-lg={lg['data-lg']}
      className={cx(lg.className, 'ui-lq-lens', className)}
      style={lg.style ? { ...style, ...lg.style } : style}
    >
      {layers}
    </span>
  );
}

/* ---- Button ------------------------------------------------------------------------------ */

export interface LiquidButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: GlassMaterialName;
}

export function Button({
  variant = 'regular',
  className,
  children,
  type = 'button',
  style,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  onPointerLeave,
  ...rest
}: LiquidButtonProps) {
  const {
    ref: bind,
    props: lg,
    layers,
  } = useLiquidGlass<HTMLButtonElement>({
    material: variant,
    fill: 'raised',
    rimFill: 0.3,
    band: 8,
    refraction: 30,
  });
  const [pressed, press] = usePressed();
  return (
    <button
      {...rest}
      onPointerDown={(e: PressEvent) => {
        press.onPointerDown();
        onPointerDown?.(e);
      }}
      onPointerUp={(e: PressEvent) => {
        press.onPointerUp();
        onPointerUp?.(e);
      }}
      onPointerCancel={(e: PressEvent) => {
        press.onPointerCancel();
        onPointerCancel?.(e);
      }}
      onPointerLeave={(e: PressEvent) => {
        press.onPointerLeave();
        onPointerLeave?.(e);
      }}
      type={type}
      ref={bind}
      data-lg={lg['data-lg']}
      data-pressed={pressed ? '' : undefined}
      data-variant={variant}
      className={cx(lg.className, 'ui-lq-button', className)}
      style={style ? { ...style, ...lg.style } : lg.style}
    >
      {layers}
      <span className="ui-lq-label">{children}</span>
    </button>
  );
}

/* ---- Switch ------------------------------------------------------------------------------ */

export interface SwitchProps {
  checked: boolean;
  onCheckedChange(checked: boolean): void;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  className?: string;
}

export function Switch({ checked, onCheckedChange, disabled, className, ...aria }: SwitchProps) {
  const [pressed, press] = usePressed();
  return (
    <span
      className={cx('ui-lq-switch', className)}
      data-checked={checked ? '' : undefined}
      data-pressed={pressed ? '' : undefined}
      data-disabled={disabled ? '' : undefined}
    >
      <input
        {...press}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        className="ui-lq-native"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onCheckedChange(event.currentTarget.checked)}
        {...aria}
      />
      <span className="ui-lq-track" aria-hidden="true" />
      <Lens className="ui-lq-knob" />
    </span>
  );
}

/* ---- Slider ------------------------------------------------------------------------------ */

export interface SliderProps {
  value: number;
  onValueChange(value: number): void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  className?: string;
}

export function Slider({
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  disabled,
  className,
  ...aria
}: SliderProps) {
  const [pressed, press] = usePressed();
  const at = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  return (
    <span
      className={cx('ui-lq-slider', className)}
      data-pressed={pressed ? '' : undefined}
      data-disabled={disabled ? '' : undefined}
      style={{ '--lq-at': at } as CSSProperties}
    >
      <span className="ui-lq-rail" aria-hidden="true">
        <span className="ui-lq-run" />
      </span>
      <Lens className="ui-lq-thumb" />
      <input
        {...press}
        type="range"
        className="ui-lq-native"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onValueChange(Number(event.currentTarget.value))}
        {...aria}
      />
    </span>
  );
}

/* ---- SegmentedControl and TabBar: a row of choices with a lens over the chosen one ------- */

export interface Choice {
  value: string;
  label: string;
  icon?: ReactNode;
}

function useRovingKeys(items: Choice[], value: string, onValueChange: (value: string) => void) {
  const row = useRef<HTMLDivElement | null>(null);
  const setRow = useCallback((node: HTMLDivElement | null) => {
    row.current = node;
  }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const edge = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
    if (step === undefined && edge < 0) return;
    event.preventDefault();
    const now = items.findIndex((item) => item.value === value);
    // with nothing chosen, on goes to the first and back to the last
    const from = now < 0 && step === -1 ? 0 : now;
    const next = edge >= 0 ? edge : (from + (step ?? 0) + items.length) % items.length;
    const item = items[next];
    if (!item) return;
    onValueChange(item.value);
    row.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };
  return { setRow, onKeyDown };
}

export interface SegmentedControlProps {
  items: Choice[];
  value: string;
  onValueChange(value: string): void;
  'aria-label': string;
  className?: string;
}

/** One of a few, as radios: arrow keys move the choice, the lens follows on a spring. */
export function SegmentedControl({
  items,
  value,
  onValueChange,
  className,
  ...aria
}: SegmentedControlProps) {
  const index = tabStop(items, value);
  const [pressed, press] = usePressed();
  const { setRow, onKeyDown } = useRovingKeys(items, value, onValueChange);
  const {
    ref: bind,
    props: lg,
    layers,
  } = useLiquidGlass<HTMLDivElement>({
    material: 'regular',
    fill: 'surface',
    rimFill: 0.3,
    band: 8,
    lens: false,
  });
  const both = useCallback(
    (node: HTMLDivElement | null) => {
      setRow(node);
      bind(node);
    },
    [setRow, bind],
  );
  return (
    <div
      ref={both}
      role="radiogroup"
      tabIndex={-1}
      {...aria}
      data-lg={lg['data-lg']}
      data-pressed={pressed ? '' : undefined}
      className={cx(lg.className, 'ui-lq-segments', className)}
      style={{ ...lg.style, '--lq-count': items.length, '--lq-index': index } as CSSProperties}
      onKeyDown={onKeyDown}
      {...press}
    >
      {layers}
      <Lens className="ui-lq-chosen" />
      {items.map((item, i) => (
        // biome-ignore lint/a11y/useSemanticElements: a radio drawn as a button, so the lens can slide under it; arrow keys move the choice
        <button
          key={item.value}
          type="button"
          role="radio"
          aria-checked={item.value === value}
          tabIndex={i === index ? 0 : -1}
          className="ui-lq-choice"
          onClick={() => onValueChange(item.value)}
        >
          {item.icon}
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
}

export interface TabBarProps {
  items: (Choice & { icon: ReactNode })[];
  value: string;
  onValueChange(value: string): void;
  'aria-label': string;
  className?: string;
}

/** The floating bar of a phone app: icons with labels, the current one under a lens. */
export function TabBar({ items, value, onValueChange, className, ...aria }: TabBarProps) {
  const index = tabStop(items, value);
  const [pressed, press] = usePressed();
  const { setRow, onKeyDown } = useRovingKeys(items, value, onValueChange);
  const {
    ref: bind,
    props: lg,
    layers,
  } = useLiquidGlass<HTMLDivElement>({
    material: 'regular',
    fill: 'bar',
    rimFill: 0.3,
    band: 10,
  });
  const both = useCallback(
    (node: HTMLDivElement | null) => {
      setRow(node);
      bind(node);
    },
    [setRow, bind],
  );
  return (
    <nav {...aria} className={cx('ui-lq-tabbar-wrap', className)}>
      <div
        ref={both}
        data-lg={lg['data-lg']}
        data-pressed={pressed ? '' : undefined}
        role="toolbar"
        tabIndex={-1}
        className={cx(lg.className, 'ui-lq-tabbar')}
        style={{ ...lg.style, '--lq-count': items.length, '--lq-index': index } as CSSProperties}
        onKeyDown={onKeyDown}
        {...press}
      >
        {layers}
        <Lens className="ui-lq-chosen" />
        {items.map((item, i) => (
          <button
            key={item.value}
            type="button"
            aria-current={item.value === value ? 'page' : undefined}
            tabIndex={i === index ? 0 : -1}
            className="ui-lq-tab"
            onClick={() => onValueChange(item.value)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}
