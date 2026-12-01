/* Adapted from BoardUI's notification-center (MIT, Mertcan Dundar Esmergul): header, list and
   footer of a notification panel. Rebuilt as a popover on our Popover, roles and icons.
   See THIRD_PARTY_NOTICES.md. */
import { forwardRef, type ReactNode, useEffect, useState } from 'react';
import { Button } from '../components/button';
import { ErrorState } from '../components/error-state';
import { Popover } from '../components/popover';
import { Skeleton } from '../components/skeleton';
import { Icon } from '../icons/Icon';
import { cn } from '../lib/cn';
import type { TimeInput } from '../lib/relative-time';
import { type NotificationEntry, NotificationList } from './NotificationList';

/* NotificationBell — an icon button with an unread count, opening a panel of notifications.

   The button's name carries the count ("Notifications, 3 unread"); the badge is a picture of it
   (9+ from ten, gone at zero). A polite status line announces a rise in the count, and, unless
   `pulse` is false, the badge rings once (a CSS keyframe that reduced motion removes). The
   panel is the kit's Popover: Esc closes it and returns focus to the bell; inside, Tab visits
   the controls and the arrow keys walk the rows (NotificationList). Props only: the page owns
   the data, the fetching and what a click does. */
export interface NotificationBellProps<T extends NotificationEntry = NotificationEntry> {
  items: readonly T[];
  unreadCount: number;
  onOpenChange?: (open: boolean) => void;
  onMarkRead?: (id: string) => void;
  onMarkAllRead?: () => void;
  onSelect?: (item: T) => void;
  /** Where "View all" goes. */
  viewAllHref?: string;
  /** Where "Settings" goes (the notification settings), beside "View all". */
  settingsHref?: string;
  /** Draw "View all" with your router's link. Receives the className to apply. */
  renderLink?: (props: { href: string; className: string; children: ReactNode }) => ReactNode;
  loading?: boolean;
  /** A failed load; `onRetry` adds the Retry button. */
  error?: unknown;
  onRetry?: () => void;
  /** Ring the badge when the count rises (default true). Set false to never animate. */
  pulse?: boolean;
  group?: boolean;
  now?: TimeInput;
  /** Open on first render (showcase, tests). */
  defaultOpen?: boolean;
  open?: boolean;
  title?: string;
  className?: string;
}

const badgeText = (n: number) => (n > 9 ? '9+' : String(n));

const BellButton = forwardRef<
  HTMLButtonElement,
  { unreadCount: number; ringing: boolean; className?: string }
>(function BellButton({ unreadCount, ringing, className, ...props }, ref) {
  return (
    <Button
      ref={ref}
      variant="ghost"
      size="icon"
      aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
      className={cn('ui-bell relative min-h-8 min-w-8', className)}
      {...props}
    >
      <Icon name="bell" size={18} />
      {unreadCount > 0 && (
        <span
          aria-hidden="true"
          data-testid="bell-badge"
          className="absolute -top-0.5 -right-0.5 inline-flex min-w-4 items-center justify-center"
        >
          {ringing && (
            <span className="absolute inset-0 rounded-pill bg-danger-solid motion-safe:animate-[ui-bell-ping_1s_var(--ease-out)_2] motion-reduce:hidden" />
          )}
          <span className="relative inline-flex h-4 min-w-4 items-center justify-center rounded-pill bg-danger-solid px-1 font-sans text-[10px] font-semibold leading-none text-on-danger tabular-nums forced-colors:border forced-colors:border-[CanvasText]">
            {badgeText(unreadCount)}
          </span>
        </span>
      )}
    </Button>
  );
});

const linkClass =
  'inline-flex min-h-6 pointer-coarse:min-h-12 pointer-coarse:min-w-12 pointer-coarse:justify-center items-center rounded-sm text-link underline-offset-2 hover:underline focus-visible:outline-none focus-visible:[box-shadow:var(--ring)] [font:var(--t-small)]';

function PanelFooter({
  viewAllHref,
  settingsHref,
  renderLink,
}: Pick<NotificationBellProps, 'viewAllHref' | 'settingsHref' | 'renderLink'>) {
  const footerLink = (href: string | undefined, text: string) => {
    if (!href) return null;
    if (renderLink) return renderLink({ href, className: linkClass, children: text });
    return (
      <a href={href} className={linkClass}>
        {text}
      </a>
    );
  };
  const viewAll = footerLink(viewAllHref, 'View all');
  const settings = footerLink(settingsHref, 'Settings');
  if (!viewAll && !settings) return null;
  return (
    <div
      className={cn(
        'flex items-center gap-2 border-0 border-t border-solid border-border-subtle px-3 py-2',
        viewAll && settings ? 'justify-between' : 'justify-center',
      )}
    >
      {viewAll}
      {settings}
    </div>
  );
}

function PanelBody<T extends NotificationEntry>({
  loading,
  error,
  onRetry,
  label,
  ...list
}: Pick<
  NotificationBellProps<T>,
  'loading' | 'error' | 'onRetry' | 'items' | 'group' | 'now' | 'onSelect' | 'onMarkRead'
> & { label: string }) {
  if (loading)
    return (
      <div role="status" aria-busy="true" className="flex flex-col gap-3 p-3">
        <span className="ui-sr-only">Loading notifications…</span>
        {[0, 1, 2].map((n) => (
          <Skeleton key={n} height={44} />
        ))}
      </div>
    );
  if (error)
    return (
      <div className="p-3">
        <ErrorState what="notifications" error={error} onRetry={onRetry} />
      </div>
    );
  return <NotificationList {...list} label={label} />;
}

export function NotificationBell<T extends NotificationEntry = NotificationEntry>({
  items,
  unreadCount,
  onOpenChange,
  onMarkRead,
  onMarkAllRead,
  onSelect,
  viewAllHref,
  settingsHref,
  renderLink,
  loading,
  error,
  onRetry,
  pulse = true,
  group,
  now,
  defaultOpen,
  open,
  title = 'Notifications',
  className,
}: NotificationBellProps<T>) {
  const [seen, setSeen] = useState(unreadCount);
  const [ringing, setRinging] = useState(false);
  const [announce, setAnnounce] = useState('');

  // a rise in the count rings the badge once and is announced (state adjusted while rendering)
  if (unreadCount !== seen) {
    setSeen(unreadCount);
    if (unreadCount > seen) {
      setAnnounce(`${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}`);
      if (pulse) setRinging(true);
    }
  }
  useEffect(() => {
    if (!ringing) return;
    const timer = setTimeout(() => setRinging(false), 2200);
    return () => clearTimeout(timer);
  }, [ringing]);

  return (
    <>
      <Popover
        label={title}
        align="end"
        defaultOpen={defaultOpen}
        open={open}
        onOpenChange={onOpenChange}
        contentClassName="w-[min(24rem,calc(100vw-1rem))] p-0"
        customTrigger={
          <BellButton unreadCount={unreadCount} ringing={ringing} className={className} />
        }
      >
        <div className="flex flex-col">
          <div className="flex items-center justify-between gap-2 border-0 border-b border-solid border-border-subtle px-3 py-2">
            <h2 className="m-0 text-fg [font:var(--t-body)]">
              <span className="font-semibold">{title}</span>
            </h2>
            <Button
              variant="link"
              size="sm"
              aria-disabled={unreadCount === 0 || undefined}
              onClick={() => {
                if (unreadCount > 0) onMarkAllRead?.();
              }}
            >
              Mark all as read
            </Button>
          </div>
          <div className="max-h-96 overflow-y-auto">
            <PanelBody
              loading={loading}
              error={error}
              onRetry={onRetry}
              items={items}
              group={group}
              now={now}
              onSelect={onSelect}
              onMarkRead={onMarkRead}
              label={title}
            />
          </div>
          <PanelFooter
            viewAllHref={viewAllHref}
            settingsHref={settingsHref}
            renderLink={renderLink}
          />
        </div>
      </Popover>
      <span role="status" className="ui-sr-only">
        {announce}
      </span>
    </>
  );
}
