import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../lib/cn';

/* HighlightedText — a line of text with the parts the app understood marked in place, the way
   highlight-input.vercel.app echoes a question: a named thing as a small chip, a value (a date,
   a count) underlined, a good or a cautionary term tinted. The app decides what is marked (its
   own records, a parser, a model); this component only draws it. Marks are <mark> elements, so a
   screen reader reads the sentence once, in order; each mark's `title` names what it was read as.
   `marksFrom` finds marks from a list of rules, first rule wins, no overlaps. */

export type MarkTone = 'entity' | 'value' | 'positive' | 'caution';

export interface TextMark {
  start: number;
  end: number;
  tone?: MarkTone;
  /** What the part was understood as, e.g. "Menu item: Flat white". */
  title?: string;
}

export interface MarkRule {
  match: RegExp | string;
  tone?: MarkTone;
  /** Shown as the mark's title; `$&` is replaced by the matched text. */
  title?: string;
}

export const MARK_TONES: Record<MarkTone, string> = {
  entity: 'rounded-md border border-border bg-raised px-1.5 py-0.5 font-semibold text-fg',
  value:
    'rounded-sm bg-selected px-0.5 text-fg underline decoration-primary decoration-2 underline-offset-4',
  positive: 'rounded-sm bg-success-soft px-0.5 text-fg',
  caution: 'rounded-sm bg-warning-soft px-0.5 text-fg',
};

/** Marks for every rule's first match in `text`, in reading order, never overlapping. */
export function marksFrom(text: string, rules: readonly MarkRule[]): TextMark[] {
  const marks: TextMark[] = [];
  for (const rule of rules) {
    const re =
      typeof rule.match === 'string'
        ? new RegExp(rule.match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
        : new RegExp(rule.match.source, rule.match.flags.replace('g', ''));
    const m = re.exec(text);
    if (!m || m[0] === '') continue;
    const start = m.index;
    const end = start + m[0].length;
    if (marks.some((k) => start < k.end && end > k.start)) continue;
    marks.push({
      start,
      end,
      tone: rule.tone ?? 'entity',
      ...(rule.title ? { title: rule.title.replace('$&', m[0]) } : {}),
    });
  }
  return marks.sort((a, b) => a.start - b.start);
}

export interface HighlightedTextProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  text: string;
  marks: readonly TextMark[];
}

export function HighlightedText({ text, marks, className, ...props }: HighlightedTextProps) {
  const parts: ReactNode[] = [];
  let at = 0;
  const ordered = [...marks].sort((a, b) => a.start - b.start);
  for (const m of ordered) {
    // out of range or overlapping an earlier mark: leave that part plain
    if (m.start < at || m.end > text.length || m.end <= m.start) continue;
    if (m.start > at) parts.push(text.slice(at, m.start));
    parts.push(
      <mark
        key={m.start}
        title={m.title}
        data-tone={m.tone ?? 'entity'}
        className={cn('bg-transparent', MARK_TONES[m.tone ?? 'entity'])}
      >
        {text.slice(m.start, m.end)}
      </mark>,
    );
    at = m.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return (
    <span {...props} className={cn('ui-highlighted-text', className)}>
      {parts}
    </span>
  );
}

export interface RecognisedTermsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** The understood terms, in reading order. Nothing renders when empty. */
  terms: readonly { key: string; label: string; tone?: MarkTone }[];
  /** The lead-in word. Default "Understood". */
  label?: string;
}

/** The live row above an input: what the app has understood so far, announced politely. */
export function RecognisedTerms({
  terms,
  label = 'Understood',
  className,
  ...props
}: RecognisedTermsProps) {
  return (
    <div
      {...props}
      aria-live="polite"
      className={cn('flex flex-wrap items-center gap-1.5 text-[13px] text-fg-muted', className)}
    >
      {terms.length > 0 && <span>{label}:</span>}
      {terms.map((t) => (
        <mark
          key={t.key}
          data-tone={t.tone ?? 'entity'}
          className={cn('bg-transparent', MARK_TONES[t.tone ?? 'entity'])}
        >
          {t.label}
        </mark>
      ))}
    </div>
  );
}
