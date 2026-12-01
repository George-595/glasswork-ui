import { type HTMLAttributes, type ReactNode, useEffect, useState } from 'react';
import { cn } from '../lib/cn';
import { useHydrated } from '../lib/use-hydrated';

/* Instrument chrome: the page framed like a piece of lab kit. HudLabel is a mono, bracketed
   label ("[ INDEX ]"); HudFrame draws four corner ticks round the screen and two quiet
   readouts in the bottom corners, one of them a live clock. Decoration only: it is hidden from
   assistive tech, takes no clicks, and the readouts are left off on phones, where the bottom of
   the screen belongs to the thumb. The clock is written only after hydration (the server can't
   know the time the reader will see) and ticks once a second. */

export function HudLabel({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { children: ReactNode }) {
  return (
    <span
      {...props}
      className={cn(
        'font-mono text-[13px] font-semibold tracking-[0.14em] whitespace-nowrap text-fg-subtle uppercase',
        className,
      )}
    >
      [ {children} ]
    </span>
  );
}

const clockFormats = new Map<string, Intl.DateTimeFormat>();
function clockFormat(timeZone: string): Intl.DateTimeFormat {
  let f = clockFormats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    clockFormats.set(timeZone, f);
  }
  return f;
}

function useClock(timeZone: string): string | undefined {
  const hydrated = useHydrated();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  if (!hydrated) return undefined;
  return clockFormat(timeZone).format(now);
}

const tick = 'absolute size-[5px] bg-fg-subtle';

export interface HudFrameProps {
  /** Bottom-left readout ("george.agent · online"). */
  status?: ReactNode;
  /** The place the clock is for, as shown ("London"). */
  place: string;
  /** Its IANA time zone ("Europe/London"). */
  timeZone: string;
}

export function HudFrame({ status, place, timeZone }: HudFrameProps) {
  const time = useClock(timeZone);
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-2 z-40 sm:inset-3">
      <div className="absolute inset-0 border border-solid border-border opacity-60" />
      <span className={cn(tick, '-top-[2px] -left-[2px]')} />
      <span className={cn(tick, '-top-[2px] -right-[2px]')} />
      <span className={cn(tick, '-bottom-[2px] -left-[2px]')} />
      <span className={cn(tick, '-right-[2px] -bottom-[2px]')} />
      {status && (
        <span className="absolute bottom-3 left-4 hidden font-mono text-[13px] tracking-[0.12em] text-fg-subtle uppercase sm:block">
          {status}
        </span>
      )}
      <span className="absolute right-4 bottom-3 hidden font-mono text-[13px] tracking-[0.12em] text-fg-subtle uppercase tabular-nums sm:block">
        <span className="text-fg-muted">{time ?? '--:--:--'}</span> {place}
      </span>
    </div>
  );
}
