import type { HTMLAttributes } from 'react';
import { Icon } from '../icons/Icon';
import { cn } from '../lib/cn';

/* FollowUps — the row of next questions under an answer (highlight-input.vercel.app ends every
   answer this way). Each is a real button that sends its text through `onPick`; the pills wrap
   onto new lines on a phone, never scroll sideways. Offer only questions the app can answer. */
export interface FollowUpsProps
  extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onSelect'> {
  items: readonly string[];
  onPick: (question: string) => void;
  /** The group's accessible name. Default "Suggested questions". */
  label?: string;
  disabled?: boolean;
}

export function FollowUps({
  items,
  onPick,
  label = 'Suggested questions',
  disabled = false,
  className,
  ...props
}: FollowUpsProps) {
  if (!items.length) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled row of buttons, not a form fieldset
    <div
      {...props}
      role="group"
      aria-label={label}
      className={cn('flex flex-wrap gap-2', className)}
    >
      {items.map((q) => (
        <button
          key={q}
          type="button"
          disabled={disabled}
          onClick={() => onPick(q)}
          className={cn(
            'inline-flex min-h-8 pointer-coarse:min-h-12 items-center gap-1.5 rounded-full border border-border-subtle bg-surface px-3 py-1 text-left font-sans text-[13px] leading-snug text-fg',
            'hover:bg-ghost-hover active:bg-ghost-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
            'disabled:cursor-not-allowed disabled:text-fg-disabled',
          )}
        >
          <Icon name="sparkles" size={13} className="shrink-0 text-primary" />
          <span>{q}</span>
        </button>
      ))}
    </div>
  );
}
