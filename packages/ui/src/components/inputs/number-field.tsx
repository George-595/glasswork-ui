/* Adapted from Arc's number-field (MIT, Elia Kuratli); see THIRD_PARTY_NOTICES.md. The stepper
   buttons and the key model, rewritten on the ARIA spinbutton with Intl formatting. */
import {
  forwardRef,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Icon } from '../../icons/Icon';
import { cn } from '../../lib/cn';
import { useMergedRef } from '../useMergedRef';
import { Glyph } from './glyph';
import { shell } from './shell';

/* NumberField — a number with a unit, steppers and the locale's own format.

   The text box is an ARIA spinbutton (`aria-valuenow` / `min` / `max` / `valuetext`): Up and
   Down add or take away `step`, PageUp and PageDown `largeStep`, Home and End jump to `min` and
   `max`. A native type=number would show 1234.5 in every locale and let the wheel change the
   value by accident; this shows "1,234.5" (en-GB) and parses what was typed, group separators
   and all. Typing updates the value as soon as the text is a number inside [min, max]; on
   blur or Enter the text is tidied (clamped, rounded to the decimals of the step or of the
   format, whichever is finer, and re-formatted).
   The − and + buttons are for the pointer; they are outside the tab order because the keys on
   the text box do the same, and they go aria-disabled (not disabled) at a limit. Wrap it in a
   FormField for the label, help and error. */
export interface NumberFieldProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    'value' | 'defaultValue' | 'onChange' | 'type' | 'min' | 'max' | 'step' | 'prefix' | 'size'
  > {
  value: number | null;
  onValueChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  /** The PageUp / PageDown step. Default ten steps. */
  largeStep?: number;
  /** BCP 47 locale. Default en-GB. */
  locale?: string;
  /** Intl.NumberFormat options: a currency, a percent (the value is the fraction), decimals. */
  formatOptions?: Intl.NumberFormatOptions;
  /** A unit or symbol before the number ("£"); decorative, so put the unit in the label too. */
  prefix?: ReactNode;
  /** A unit after the number ("years"). */
  suffix?: ReactNode;
  /** Show the − and + buttons. Default true. */
  steppers?: boolean;
  /** Names for the stepper buttons. */
  decrementLabel?: string;
  incrementLabel?: string;
}

const decimalsOf = (n: number) => {
  const s = String(n);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Number(e[1]);
  return s.includes('.') ? (s.split('.')[1]?.length ?? 0) : 0;
};

const round = (n: number, places: number) => Number(n.toFixed(Math.min(places, 20)));

/** One step up or down from `from`, kept inside [min, max] and rounded to the decimals of the
    step and of the starting figure, so 0.1 + 0.2 comes out 0.3 and not 0.30000000000000004. */
export function stepValue(
  from: number,
  direction: 1 | -1,
  size: number,
  limits: { min?: number; max?: number } = {},
): number {
  const next = from + direction * size;
  const clamped = Math.min(
    limits.max ?? Number.POSITIVE_INFINITY,
    Math.max(limits.min ?? Number.NEGATIVE_INFINITY, next),
  );
  return round(clamped, Math.max(decimalsOf(size), decimalsOf(from)));
}

const within = (n: number, min?: number, max?: number) =>
  (min === undefined || n >= min) && (max === undefined || n <= max);
const clampTo = (n: number, min?: number, max?: number) =>
  Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, n));
/* Whether the value sits on its lower and upper bound. */
const atBounds = (value: number | null, min?: number, max?: number): [boolean, boolean] => [
  value !== null && min !== undefined && value <= min,
  value !== null && max !== undefined && value >= max,
];

/* Reads what a person typed in this locale ("1,234.5", "12 %"): null when it is not a number. */
function useNumberParser(locale: string, percent: boolean) {
  const seps = useMemo(() => {
    const parts = new Intl.NumberFormat(locale).formatToParts(11111.1);
    return {
      group: parts.find((p) => p.type === 'group')?.value ?? ',',
      decimal: parts.find((p) => p.type === 'decimal')?.value ?? '.',
    };
  }, [locale]);
  return (text: string): number | null => {
    const cleaned = text
      .split(seps.group)
      .join('')
      .replace(seps.decimal, '.')
      .replace(/[^0-9.\-−]/g, '')
      .replace('−', '-');
    if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
    const n = Number(cleaned);
    if (!Number.isFinite(n)) return null;
    return percent ? n / 100 : n;
  };
}

/* What a key does: step by an amount, jump to a bound, or nothing (null). */
function keyTarget(
  key: string,
  { step, big, min, max }: { step: number; big: number; min?: number; max?: number },
): { by: number } | { to: number } | null {
  if (key === 'ArrowUp') return { by: step };
  if (key === 'ArrowDown') return { by: -step };
  if (key === 'PageUp') return { by: big };
  if (key === 'PageDown') return { by: -big };
  if (key === 'Home' && min !== undefined) return { to: min };
  if (key === 'End' && max !== undefined) return { to: max };
  return null;
}

function StepButton({
  direction,
  label,
  off,
  onStep,
}: {
  direction: 1 | -1;
  label: string;
  off: boolean;
  onStep: () => void;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      aria-disabled={off || undefined}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (!off) onStep();
      }}
      className={cn(
        'inline-grid size-7 pointer-coarse:size-12 shrink-0 cursor-pointer place-items-center rounded-xs border-0 bg-transparent text-fg-muted',
        'transition-colors duration-(--dur-fast) hover:bg-hover hover:text-fg motion-reduce:transition-none',
        'aria-disabled:cursor-not-allowed aria-disabled:text-disabled-fg aria-disabled:hover:bg-transparent',
      )}
    >
      {direction === 1 ? <Icon name="plus" size={14} /> : <Glyph name="minus" size={14} />}
    </button>
  );
}

export const NumberField = forwardRef<HTMLInputElement, NumberFieldProps>(function NumberField(
  {
    value,
    onValueChange,
    min,
    max,
    step = 1,
    largeStep,
    locale = 'en-GB',
    formatOptions,
    prefix,
    suffix,
    steppers = true,
    decrementLabel = 'Decrease',
    incrementLabel = 'Increase',
    disabled,
    readOnly,
    className,
    onBlur,
    ...rest
  },
  ref,
) {
  const input = useRef<HTMLInputElement>(null);
  const setRef = useMergedRef<HTMLInputElement>(input, ref);
  const [draft, setDraft] = useState<string | null>(null);

  const fmt = useMemo(() => new Intl.NumberFormat(locale, formatOptions), [locale, formatOptions]);
  const percent = formatOptions?.style === 'percent';
  // the decimals kept are the ones shown: a currency has its own (pence) without being asked for
  const shows =
    formatOptions?.style === 'currency' || formatOptions?.minimumFractionDigits !== undefined
      ? (fmt.resolvedOptions().maximumFractionDigits ?? 0)
      : (formatOptions?.maximumFractionDigits ?? 0);
  const places = Math.max(decimalsOf(step), shows);
  const parse = useNumberParser(locale, percent);

  const shown = draft ?? (value === null ? '' : fmt.format(value));
  const commit = (n: number | null) => {
    setDraft(null);
    onValueChange(n === null ? null : round(clampTo(n, min, max), places + (percent ? 2 : 0)));
  };
  const stepBy = (direction: 1 | -1, size: number) => {
    if (disabled || readOnly) return;
    const base = value ?? (min !== undefined && direction === 1 ? min - size : 0);
    commit(base + direction * size);
  };

  const [atMin, atMax] = atBounds(value, min, max);
  const stepButton = (direction: 1 | -1) => (
    <StepButton
      direction={direction}
      label={direction === 1 ? incrementLabel : decrementLabel}
      off={Boolean(disabled || readOnly || (direction === 1 ? atMax : atMin))}
      onStep={() => {
        stepBy(direction, step);
        input.current?.focus();
      }}
    />
  );
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const target = keyTarget(e.key, { step, big: largeStep ?? step * 10, min, max });
    if (target === null) {
      if (e.key !== 'Enter') return;
      const n = draft === null ? null : parse(draft);
      if (n !== null) commit(n);
      return;
    }
    e.preventDefault();
    if ('to' in target) commit(target.to);
    else stepBy(target.by > 0 ? 1 : -1, Math.abs(target.by));
  };

  return (
    <div className={cn(shell, 'ui-number-field flex-nowrap pointer-coarse:p-0', className)}>
      {steppers && stepButton(-1)}
      {prefix && (
        <span aria-hidden="true" className="text-[13px] text-fg-muted">
          {prefix}
        </span>
      )}
      <input
        {...rest}
        ref={setRef}
        type="text"
        role="spinbutton"
        inputMode={places > 0 || (min !== undefined && min < 0) ? 'decimal' : 'numeric'}
        autoComplete="off"
        disabled={disabled}
        readOnly={readOnly}
        value={shown}
        aria-valuenow={value ?? undefined}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuetext={value === null ? undefined : fmt.format(value)}
        className="min-w-0 flex-1 border-0 bg-transparent px-1 py-1 text-center font-sans text-[13px] pointer-coarse:text-[16px] leading-[1.3] tabular-nums text-fg outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed"
        onChange={(e) => {
          setDraft(e.target.value);
          const n = parse(e.target.value);
          if (e.target.value.trim() === '') onValueChange(null);
          else if (n !== null && within(n, min, max)) onValueChange(n);
        }}
        onBlur={(e) => {
          onBlur?.(e);
          if (draft === null) return;
          const n = parse(draft);
          if (n === null) {
            setDraft(null);
            if (draft.trim() === '') onValueChange(null);
          } else commit(n);
        }}
        onKeyDown={onKey}
      />
      {suffix && (
        <span aria-hidden="true" className="pe-1 text-[13px] text-fg-muted">
          {suffix}
        </span>
      )}
      {steppers && stepButton(1)}
    </div>
  );
});
