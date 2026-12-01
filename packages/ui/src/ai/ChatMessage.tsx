import { type HTMLAttributes, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Avatar } from '../components/avatar';
import { Button } from '../components/button';
import { Icon } from '../icons/Icon';
import { cn } from '../lib/cn';
import { useHydrated } from '../lib/use-hydrated';
import { BranchGlyph, CopyGlyph } from './icons';
import { Markdown } from './Markdown';

/* Adapted from Arc Library's chat-thread and BoardUI's agent-chat-message (both MIT); see
   THIRD_PARTY_NOTICES.md.
   ChatMessage — one turn in a conversation. `from` picks the look:
     user       the person: right-aligned, in a sunken bubble;
     assistant  the model: left-aligned with its avatar, no bubble (long replies read as text);
                on a phone the avatar goes and the reply takes the full width;
                `children` may also hold Thinking, ToolChip and ApprovalCard;
     system     a centred, muted note ("Conversation started", "Switched model").
   Text is plain, never markdown: a string child keeps its line breaks and runs of spaces.
   The article is named by its author and time (aria-labelledby), the timestamp is a real
   <time>, and the copy action is a ghost icon button that copies the text (a string child, or
   `copyText` when the content is rich) and says "Copied" in a polite status. Put messages in a
   ChatThread: its `log` role is what announces a new one. */
export type ChatRole = 'user' | 'assistant' | 'system';

export interface ChatMessageProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  from?: ChatRole;
  /** Author's display name. Default "You" / "Assistant". */
  name?: string;
  timestamp?: Date | string | number;
  children?: ReactNode;
  /** The text the copy button copies, when `children` is not a plain string. */
  copyText?: string;
  /** Show the copy action (default true when there is text to copy). */
  copyable?: boolean;
  /** Called after a successful copy. */
  onCopied?: (text: string) => void;
  /** The reply is still arriving: a caret blinks after the last word. */
  streaming?: boolean;
  /** Draw a string child as Markdown (headings, lists, code blocks, tables). Default true for
      the assistant, false for the person. */
  markdown?: boolean;
  /** Shows "Retry" in the actions (assistant replies). */
  onRetry?: () => void;
  /** Shows "Branch from here" in the actions. */
  onBranch?: () => void;
}

/* The time is in the reader's own zone. A server cannot know it, so a server render (and the
   browser's hydration of it) writes UTC and the browser's own follows the moment it has hydrated. */
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const TIME_UTC = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});

function toDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value);
}

export function ChatMessage({
  from = 'assistant',
  children,
  className,
  ...rest
}: ChatMessageProps) {
  if (from === 'system') {
    const {
      name: _name,
      timestamp: _timestamp,
      copyText: _copyText,
      copyable: _copyable,
      onCopied: _onCopied,
      streaming: _streaming,
      markdown: _markdown,
      onRetry: _onRetry,
      onBranch: _onBranch,
      ...props
    } = rest;
    return (
      <div
        role="note"
        {...(props as HTMLAttributes<HTMLDivElement>)}
        data-role="system"
        className={cn(
          'ui-chat-message mx-auto max-w-prose text-center font-sans text-[13px] leading-normal text-fg-muted',
          className,
        )}
      >
        {children}
      </div>
    );
  }
  return (
    <Turn from={from} className={className} {...rest}>
      {children}
    </Turn>
  );
}

/** The text the copy button copies: `copyText`, or a plain string child. */
function textOf(copyText: string | undefined, children: ReactNode): string | undefined {
  if (copyText !== undefined) return copyText;
  return typeof children === 'string' ? children : undefined;
}

function Turn({
  from,
  name,
  timestamp,
  children,
  copyText,
  copyable = true,
  onCopied,
  streaming = false,
  markdown,
  onRetry,
  onBranch,
  className,
  ...props
}: ChatMessageProps & { from: 'user' | 'assistant' }) {
  const labelId = useId();
  const mine = from === 'user';
  const author = name ?? (mine ? 'You' : 'Assistant');
  const text = textOf(copyText, children);
  const showCopy = copyable && !streaming && Boolean(text);
  const { copied, copy } = useCopy(text, onCopied);
  const showActions = showCopy || (Boolean(onRetry || onBranch) && !streaming);

  return (
    <article
      {...props}
      aria-labelledby={labelId}
      aria-busy={streaming || undefined}
      data-role={from}
      className={cn(
        'ui-chat-message group/msg flex min-w-0 items-start gap-2.5',
        mine && 'flex-row-reverse',
        className,
      )}
    >
      {/* On a phone the assistant's avatar gives its width to the reply (cards, tables), which
          then runs the full width; the person's own bubble keeps its inset. */}
      <Avatar
        name={author}
        size="sm"
        aria-hidden="true"
        className={cn('mt-0.5', !mine && 'max-sm:hidden')}
      />
      <div className={cn('flex min-w-0 flex-col gap-1', SIDE[from].column)}>
        <MessageHeader labelId={labelId} author={author} timestamp={timestamp} />
        <div
          className={cn(
            'flex min-w-0 flex-col items-start gap-2 font-sans text-[15px] leading-normal text-fg',
            SIDE[from].body,
          )}
        >
          {typeof children === 'string' ? (
            <MessageText text={children} markdown={markdown ?? !mine} streaming={streaming} />
          ) : (
            children
          )}
        </div>
        {showActions && (
          <MessageActions
            mine={mine}
            onRetry={onRetry}
            onBranch={onBranch}
            onCopy={showCopy ? copy : undefined}
            copied={copied}
          />
        )}
      </div>
    </article>
  );
}

const SIDE = {
  user: {
    column: 'max-w-[85%] items-end',
    body: 'rounded-lg rounded-se-xs border border-solid border-border-subtle bg-sunken px-3 py-2',
  },
  assistant: { column: 'max-w-full sm:max-w-[85%]', body: 'py-0.5' },
} as const;

type CopyState = 'idle' | 'copied' | 'failed';

/** Copies the text and says so for two seconds. */
function useCopy(text: string | undefined, onCopied?: (text: string) => void) {
  const [copied, setCopied] = useState<CopyState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (text === undefined) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied('copied');
      onCopied?.(text);
    } catch {
      setCopied('failed');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied('idle'), 2000);
  };
  return { copied, copy };
}

function MessageHeader({
  labelId,
  author,
  timestamp,
}: {
  labelId: string;
  author: string;
  timestamp: Date | string | number | undefined;
}) {
  const hydrated = useHydrated();
  const when = timestamp === undefined ? undefined : toDate(timestamp);
  return (
    <p
      id={labelId}
      className="m-0 flex items-baseline gap-2 font-sans text-[13px] leading-[1.3] text-fg-muted"
    >
      <span className="font-semibold text-fg">{author}</span>
      {when && !Number.isNaN(when.getTime()) && (
        <time dateTime={when.toISOString()}>{(hydrated ? TIME : TIME_UTC).format(when)}</time>
      )}
    </p>
  );
}

function MessageText({
  text,
  markdown,
  streaming,
}: {
  text: string;
  markdown: boolean;
  streaming: boolean;
}) {
  if (markdown) return <Markdown streaming={streaming}>{text}</Markdown>;
  return (
    <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
      {text}
      {streaming && (
        <span
          aria-hidden="true"
          className="ui-md-caret ms-0.5 inline-block h-[1.05em] w-[0.5em] translate-y-[0.15em] rounded-[1px] bg-brand"
        />
      )}
    </span>
  );
}

const COPY_SAID: Record<CopyState, string> = {
  idle: '',
  copied: 'Copied',
  failed: 'Could not copy',
};

function MessageActions({
  mine,
  onRetry,
  onBranch,
  onCopy,
  copied,
}: {
  mine: boolean;
  onRetry?: () => void;
  onBranch?: () => void;
  onCopy?: () => void;
  copied: CopyState;
}) {
  return (
    <div className="ui-chat-actions flex items-center gap-0.5 transition-opacity duration-(--dur-fast) motion-reduce:transition-none pointer-fine:opacity-0 pointer-fine:group-hover/msg:opacity-100 pointer-fine:group-focus-within/msg:opacity-100 pointer-fine:group-last/msg:opacity-100">
      {onRetry && (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Retry reply"
          onClick={onRetry}
          className="px-1.5"
        >
          <Icon name="rotate-ccw" size={14} />
        </Button>
      )}
      {onBranch && (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Branch from here"
          onClick={onBranch}
          className="px-1.5"
        >
          <BranchGlyph size={14} />
        </Button>
      )}
      {onCopy && (
        <Button
          variant="ghost"
          size="sm"
          aria-label={mine ? 'Copy your message' : 'Copy reply'}
          onClick={onCopy}
          className="px-1.5"
        >
          {copied === 'copied' ? <Icon name="check" size={14} /> : <CopyGlyph size={14} />}
        </Button>
      )}
      <span role="status" className="sr-only">
        {COPY_SAID[copied]}
      </span>
    </div>
  );
}
