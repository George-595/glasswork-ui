import { TabsList as TabsListPart, TabsPanel, Tabs as TabsRoot, TabsTab } from '@ui-sdk/react/tabs';
import * as React from 'react';
import { cn } from '../../lib/cn';

/* Vercel's UI SDK tabs on our tokens: a sunken track with a raised pill on the active
   tab. In the glass skin the tokens make the track the glass material
   (blur, --glass-rim) and the pill a lifted glass chip (--raised fill,
   rim, highlight); enterprise keeps the calm look. The active tab is
   told apart by the pill's >= 3:1 outline and a heavier weight, not colour
   alone. */
const Tabs: typeof TabsRoot = TabsRoot;

const TabsList: React.ForwardRefExoticComponent<
  React.ComponentPropsWithoutRef<typeof TabsListPart> & React.RefAttributes<HTMLDivElement>
> = React.forwardRef(({ className, ...props }, ref) => (
  <TabsListPart
    ref={ref}
    className={cn(
      'inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-solid border-border bg-sunken p-[3px] [box-shadow:var(--elev-0)] forced-colors:border-[CanvasText]',
      className,
    )}
    {...props}
  />
));
TabsList.displayName = 'TabsList';

const TabsTrigger: React.ForwardRefExoticComponent<
  React.ComponentPropsWithoutRef<typeof TabsTab> & React.RefAttributes<HTMLButtonElement>
> = React.forwardRef(({ className, ...props }, ref) => (
  <TabsTab
    ref={ref}
    className={cn(
      'inline-flex min-h-7 shrink-0 pointer-coarse:min-h-12 pointer-coarse:min-w-12 cursor-pointer items-center justify-center whitespace-nowrap rounded-md border border-solid border-transparent bg-transparent px-3 py-1 font-sans text-[13px] font-semibold text-fg-muted transition-[color,background-color,box-shadow] duration-(--dur-fast) ease-(--ease-out) hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:[box-shadow:var(--ring-inset)] active:bg-pressed disabled:pointer-events-none disabled:text-disabled-fg data-disabled:text-disabled-fg motion-reduce:transition-none',
      'data-selected:border-brand data-selected:bg-selected data-selected:font-semibold data-selected:text-fg',
      'forced-colors:data-selected:[outline:2px_solid_Highlight]',
      className,
    )}
    {...props}
  />
));
TabsTrigger.displayName = 'TabsTrigger';

const TabsContent: React.ForwardRefExoticComponent<
  React.ComponentPropsWithoutRef<typeof TabsPanel> & React.RefAttributes<HTMLDivElement>
> = React.forwardRef(({ className, ...props }, ref) => (
  <TabsPanel
    ref={ref}
    className={cn(
      'rounded-sm pt-4 focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]',
      className,
    )}
    {...props}
  />
));
TabsContent.displayName = 'TabsContent';

export { Tabs, TabsContent, TabsList, TabsTrigger };
