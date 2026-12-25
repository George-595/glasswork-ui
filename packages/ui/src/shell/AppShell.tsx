import {
  createContext,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { type BreadcrumbItem, Breadcrumbs } from '../components/breadcrumbs';
import { Button } from '../components/button';
import { useMergedRef } from '../components/useMergedRef';
import { AnimatedBackground } from '../effects/AnimatedBackground';
import { isShaderPreset } from '../effects/shaders/presets';
import { ShaderBackdrop } from '../effects/shaders/ShaderBackdrop';
import { type Backdrop, useBackdrop } from '../effects/useBackdrop';
import { useLiquidGlass } from '../glass/LiquidGlass';
import { Icon, type IconName } from '../icons/Icon';
import { cn } from '../lib/cn';
import { lockPageScroll } from '../lib/scroll-lock';
import { type SectionDef, SectionNav } from '../nav/SectionNav';
import { PullToRefresh } from '../patterns/PullToRefresh';
import { useDocumentSkin } from '../theme/useDocumentSkin';
import { BackToTop, FloatingRoot, FloatingStack } from './Floating';

/* AppShell + Sidebar + Topbar — the frame every app page sits in, ported
   from the design skill's strategies kit (ui_kits/strategies) with the a11y
   it lacked.

   - A "Skip to main content" link is the first stop in the tab order; it
     lands on <main id="main" tabIndex={-1}>.
   - From 768px up the sidebar is a column that collapses to an icon rail.
     Its toggle has aria-expanded + aria-controls; the choice is kept in
     localStorage (guarded: storage can be blocked), or owned by the app
     through `collapsed` / `onCollapsedChange` (so a keyboard shortcut can
     flip it). In the rail the link text is visually hidden, not removed, so
     every link keeps its name, and each icon gets a tooltip with it.
   - Under 768px the sidebar is an off-canvas drawer opened by the topbar's
     menu button. While it is open the rest of the page is inert, focus moves
     into it, and Esc, the close button, a scrim click or following a link
     closes it and puts focus back on the menu button.
   - Without a `sidebar` (a one-page app) there is no column, no drawer and no menu button; the
     Topbar shows the brand at every width.

   It also carries what every app needs, so no app hand-rolls it:
   - `home`: the way back to the hub, in the sidebar's foot and as the first breadcrumb (or a
     "‹ Hub" link at the top of the page when there are no breadcrumbs).
   - `breadcrumbs`: where you are, at the top of <main>.
   - `onRefresh`: pull to refresh on a phone, with a keyboard-reachable Refresh button.
   - The floating stack (./Floating): Back to top and the page's main action share one
     managed corner that never overlaps itself, the tab bar or the toasts. */
const COLLAPSE_KEY = 'ui-sidebar-collapsed';
const DESKTOP = '(min-width: 768px)';

/* Whether the sidebar is currently the icon rail: collapsed AND wide enough for the
   column (under 768px it is the drawer, whose links keep their full width). Without
   matchMedia (old environments) the column is assumed. */
function subscribeDesktop(onChange: () => void) {
  if (typeof window.matchMedia !== 'function') return () => {};
  const mq = window.matchMedia(DESKTOP);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}
const isDesktop = () =>
  typeof window.matchMedia !== 'function' || window.matchMedia(DESKTOP).matches;

interface ShellState {
  /** True while the sidebar shows only icons (collapsed, on the desktop layout). */
  rail: boolean;
  /** A bottom tab bar is present (phones): the topbar hides its drawer button. */
  /** The rail shows each title under its icon. */
  railLabels: boolean;
  railSize: 'normal' | 'distance';
  hasBottomNav: boolean;
  /** There is a sidebar at all (a one-page app has none: no menu button, brand always shown). */
  hasSidebar: boolean;
  sidebarId: string;
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  /** Callback ref for the topbar's menu button, so closing can refocus it. */
  registerMenuButton: (el: HTMLButtonElement | null) => void;
}

const ShellContext = createContext<ShellState | null>(null);

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeCollapsed(v: boolean) {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0');
  } catch {
    /* storage unavailable: the choice lasts for this page only */
  }
}

/** The way back to the hub (for a set of apps that all live under one). */
export interface ShellHome {
  href: string;
  /** Default "Hub". */
  label?: string;
}

export interface AppShellProps {
  /** Logo and name at the top of the sidebar. */
  brand: ReactNode;
  /** Usually a <Sidebar>. Leave unset for a one-page app: no column, no drawer. */
  sidebar?: ReactNode;
  /** Usually a <Topbar>. */
  topbar: ReactNode;
  /** A full-width announcement under the top bar, usually a <Banner> (maintenance mode, an
      outage). It sits outside <main>, so it never pushes against the page's heading. */
  banner?: ReactNode;
  children: ReactNode;
  /** Controlled collapse of the desktop sidebar to its icon rail. Leave unset and the
      shell keeps the choice itself (localStorage `ui-sidebar-collapsed`). */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** False takes the desktop collapse button away, for a rail that is always an icon rail (a wall
      screen where nobody is meant to widen it). Default true. */
  collapsible?: boolean;
  /** Keep each rail item's title visible under its icon (a touch screen has no tooltips). Default false. */
  railLabels?: boolean;
  /** `'distance'`: a rail read from a distance (a screen across a room): the labels 14px, the icons 24px, every item
      at least 64px square, the rail wider to hold them. Only with `railLabels`. Default `'normal'`. */
  railSize?: 'normal' | 'distance';
  /** The phone's bottom navigation, usually a <BottomTabBar> (UX K1). Shown under 768px only,
      fixed to the bottom above the safe area; <main> is padded so nothing hides behind it, and
      the topbar's drawer button is hidden while it is there (the tab bar's More is the way to
      everything else). From 768px the sidebar takes over. Leave unset on full-screen flows. */
  bottomNav?: ReactNode;
  /** The glass skin's animated backdrop: a kit scene ('tide', 'honeycomb'), a shader
      preset ('mesh', 'liquid-metal', 'aurora-noise', 'glass-caustics'), or false for none.
      Unset: the reader's saved choice (`useBackdrop()`), which defaults to 'tide'. */
  background?: Backdrop | false;
  /** The link back to the hub: in the sidebar's foot and first in the breadcrumbs. */
  home?: ShellHome;
  /** Where this page is, shown at the top of <main> (after the hub, when `home` is set). The
      last item is the current page. */
  breadcrumbs?: readonly BreadcrumbItem[];
  /** Fetch the page again: pull down on a phone, or the Refresh button a keyboard can reach. */
  onRefresh?: () => unknown;
  /** Items for the floating stack, usually a <Fab>. Pages can also add their own with
      <Floating> or <Fab> anywhere inside the shell. */
  floating?: ReactNode;
  /** Back to top in the floating stack after scrolling down. Default true; false for none, or
      a number for the scroll distance (px) at which it shows (default 600). */
  backToTop?: boolean | number;
  /** A live activity pill (usually a <LiveIsland>), centred under the top bar and kept there
      while the page scrolls. */
  live?: ReactNode;
}

/** The desktop sidebar's collapse: controlled, or kept by the shell in localStorage. */
function useCollapsed(
  collapsedProp: boolean | undefined,
  onCollapsedChange: ((collapsed: boolean) => void) | undefined,
) {
  // Expanded on the server and for hydration; the saved choice is read once mounted, so the
  // first client render matches the server's HTML.
  const [ownCollapsed, setOwnCollapsed] = useState(false);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the saved choice is read once mounted, so hydration matches
    if (readCollapsed()) setOwnCollapsed(true);
  }, []);
  const collapsed = collapsedProp ?? ownCollapsed;
  const toggle = () => {
    const next = !collapsed;
    if (collapsedProp === undefined) {
      writeCollapsed(next);
      setOwnCollapsed(next);
    }
    onCollapsedChange?.(next);
  };
  return [collapsed, toggle] as const;
}

/** The phone's navigation drawer: open, focus in and back out, and the ways it closes. */
function useDrawer() {
  const [drawerOpen, setDrawerOpenState] = useState(false);
  const aside = useRef<HTMLElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  // set when the drawer is closed by the user; focus goes back to the menu
  // button once the column is no longer inert (an inert button takes no focus)
  const refocusMenu = useRef(false);

  const setDrawerOpen = useCallback((open: boolean) => {
    setDrawerOpenState(open);
    if (!open) refocusMenu.current = true;
  }, []);

  useEffect(() => {
    if (drawerOpen || !refocusMenu.current) return;
    refocusMenu.current = false;
    // it is in the bar that sticks to the top: focusing it must not scroll the page
    menuButton.current?.focus({ preventScroll: true });
  }, [drawerOpen]);

  // drawer open: focus its first link (else the close button; the collapse
  // button is hidden in the drawer); Esc, a scrim click or a followed link close it
  useEffect(() => {
    const el = aside.current;
    if (!drawerOpen || !el) return;
    // the focus below scrolls nothing, so start a menu left scrolled down at its top again
    const body = el.querySelector('.ui-sidebar-body');
    if (body) body.scrollTop = 0;
    (
      el.querySelector<HTMLElement>('.ui-sidebar-body a[href]') ??
      el.querySelector<HTMLElement>('.ui-sidebar-close')
    )?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('a[href]')) setDrawerOpen(false);
    };
    const onScrim = () => setDrawerOpen(false);
    const s = scrim.current;
    document.addEventListener('keydown', onKey);
    el.addEventListener('click', onClick);
    s?.addEventListener('click', onScrim);
    return () => {
      document.removeEventListener('keydown', onKey);
      el.removeEventListener('click', onClick);
      s?.removeEventListener('click', onScrim);
    };
  }, [drawerOpen, setDrawerOpen]);

  // open over the page, the drawer holds it still: a swipe on the scrim scrolled what is behind
  useEffect(() => (drawerOpen ? lockPageScroll() : undefined), [drawerOpen]);

  // growing past the breakpoint turns the drawer back into the column
  useEffect(() => {
    if (!drawerOpen || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(DESKTOP);
    const onChange = () => {
      if (mq.matches) setDrawerOpenState(false);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [drawerOpen]);

  const registerMenuButton = useCallback((el: HTMLButtonElement | null) => {
    menuButton.current = el;
  }, []);
  return { drawerOpen, setDrawerOpen, aside, scrim, registerMenuButton };
}

function present(node: ReactNode): boolean {
  return node !== null && node !== undefined && node !== false;
}

function shellClass(hasSidebar: boolean, railLabels: boolean, railSize: 'normal' | 'distance') {
  return cn(
    'ui-shell group/shell relative isolate grid min-h-dvh overflow-clip grid-cols-[minmax(0,1fr)] [--bottom-nav-h:64px] [--sidebar-w:240px]',
    railLabels && railSize === 'distance'
      ? 'data-[collapsed]:md:[--sidebar-w:104px]'
      : 'data-[collapsed]:md:[--sidebar-w:64px]',
    hasSidebar && 'md:grid-cols-[var(--sidebar-w)_minmax(0,1fr)]',
  );
}

function mainClass(hasBottomNav: boolean, live: boolean) {
  return cn(
    // the end pads by the floating stack's height too, so the last row scrolls clear of it
    'ui-main min-w-0 flex-1 scroll-mt-14 p-4 pb-[calc(1rem_+_var(--ui-float-inset,0px))] outline-none md:p-6 md:pb-[calc(1.5rem_+_var(--ui-float-inset,0px))]',
    hasBottomNav &&
      'max-md:pb-[calc(var(--bottom-nav-h)_+_env(safe-area-inset-bottom)_+_16px_+_var(--ui-float-inset,0px))]',
    live && 'pt-14 md:pt-16',
  );
}

function ShellLive({ children }: { children: ReactNode }) {
  return (
    <div className="ui-shell-live pointer-events-none sticky top-[calc(3.5rem_+_env(safe-area-inset-top))] z-15 flex h-0 justify-center overflow-visible">
      <div className="pointer-events-auto pt-2">{children}</div>
    </div>
  );
}

function ShellPage({
  onRefresh,
  children,
}: {
  onRefresh: (() => unknown) | undefined;
  children: ReactNode;
}) {
  if (!onRefresh) return children;
  return (
    <PullToRefresh onRefresh={onRefresh} button="focus">
      {children}
    </PullToRefresh>
  );
}

function thresholdOf(backToTop: true | number) {
  return typeof backToTop === 'number' ? { threshold: backToTop } : {};
}

/** The glass skin's animated backdrop: what the glass refracts. */
function ShellBackdrop({ backdrop }: { backdrop: Backdrop | false }) {
  if (backdrop === false) return null;
  if (isShaderPreset(backdrop)) return <ShaderBackdrop preset={backdrop} />;
  return <AnimatedBackground variant={backdrop} />;
}

function SidebarPane({
  brand,
  sidebarId,
  collapsed,
  collapsible,
  onToggleCollapsed,
  onClose,
  home,
  homeLabel,
  children,
}: {
  brand: ReactNode;
  sidebarId: string;
  collapsed: boolean;
  collapsible: boolean;
  onToggleCollapsed: () => void;
  onClose: () => void;
  home: ShellHome | undefined;
  homeLabel: string;
  children: ReactNode;
}) {
  return (
    <>
      <div className="ui-sidebar-head box-border flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-solid border-border pt-[calc(0.25rem+env(safe-area-inset-top))] pr-2.5 pb-1 pl-[max(1rem,env(safe-area-inset-left))] group-data-[collapsed]/shell:md:justify-center group-data-[collapsed]/shell:md:px-2">
        <div className="ui-sidebar-brand flex min-w-0 items-center gap-2 text-[15px]/[1.2] font-semibold text-fg group-data-[collapsed]/shell:md:sr-only">
          {brand}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className={cn('ui-sidebar-collapse max-md:hidden', !collapsible && 'md:hidden')}
          aria-label="Full sidebar"
          aria-expanded={!collapsed}
          aria-controls={sidebarId}
          onClick={onToggleCollapsed}
        >
          <Icon name="panel-left" size={16} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="ui-sidebar-close md:hidden"
          aria-label="Close navigation"
          onClick={onClose}
        >
          <Icon name="x" size={16} />
        </Button>
      </div>
      <div className="ui-sidebar-body min-h-0 flex-1 overflow-y-auto max-md:overscroll-contain px-2.5 pt-2 pb-4 group-data-[collapsed]/shell:md:px-2">
        {children}
      </div>
      {home && (
        <div className="ui-sidebar-foot border-t border-solid border-border px-2.5 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] group-data-[collapsed]/shell:md:px-2">
          <a
            href={home.href}
            className="ui-sidebar-home flex min-h-10 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-semibold text-fg-muted no-underline hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:[box-shadow:var(--ring)] group-data-[collapsed]/shell:md:justify-center group-data-[collapsed]/shell:md:px-0"
          >
            <Icon name="chevron-left" size={16} />
            <span className="group-data-[collapsed]/shell:md:sr-only">Back to {homeLabel}</span>
          </a>
        </div>
      )}
    </>
  );
}

/** Where the page is (after the hub, when `home` is set), or just the way back to the hub. */
function ShellCrumbs({
  breadcrumbs,
  home,
  homeLabel,
}: {
  breadcrumbs: readonly BreadcrumbItem[] | undefined;
  home: ShellHome | undefined;
  homeLabel: string;
}) {
  if (breadcrumbs && breadcrumbs.length > 0) {
    const trail = home ? [{ label: homeLabel, href: home.href }, ...breadcrumbs] : breadcrumbs;
    return <Breadcrumbs items={trail} className="ui-shell-crumbs mb-3" />;
  }
  if (!home) return null;
  return (
    <a
      href={home.href}
      className="ui-shell-home mb-3 inline-flex min-h-6 items-center gap-1 rounded-xs text-[13px] font-semibold text-brand no-underline hover:underline focus-visible:outline-none focus-visible:[box-shadow:var(--ring)] pointer-coarse:min-h-11"
    >
      <Icon name="chevron-left" size={14} />
      {homeLabel}
    </a>
  );
}

export function AppShell({
  brand,
  sidebar,
  topbar,
  banner,
  bottomNav,
  children,
  background,
  collapsed: collapsedProp,
  onCollapsedChange,
  home,
  breadcrumbs,
  onRefresh,
  floating,
  backToTop = true,
  live,
  collapsible = true,
  railLabels = false,
  railSize = 'normal',
}: AppShellProps) {
  const skin = useDocumentSkin();
  const [preferred] = useBackdrop();
  const backdrop = background ?? preferred;
  const sidebarId = useId();
  const [collapsed, toggleCollapsed] = useCollapsed(collapsedProp, onCollapsedChange);
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktop, () => true);
  const { drawerOpen, setDrawerOpen, aside, scrim, registerMenuButton } = useDrawer();
  // In the glass skin from 768px the sidebar is a floating pane of Liquid Glass (iOS 26's sidebar).
  const sideGlass = useLiquidGlass<HTMLElement>({ fill: 'surface', band: 14, refraction: 40 });
  const sideRef = useMergedRef<HTMLElement>(aside, sideGlass.ref);
  const main = useRef<HTMLElement>(null);

  // the skip link moves focus itself: in a hash-routed app, following
  // href="#main" would change the route instead
  const skipToMain = (e: ReactMouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    main.current?.focus();
  };

  const hasSidebar = present(sidebar);
  const rail = hasSidebar && collapsed && desktop;
  const hasBottomNav = present(bottomNav);
  const ctx = useMemo(
    () => ({
      rail,
      railLabels,
      railSize,
      hasBottomNav,
      hasSidebar,
      sidebarId,
      drawerOpen,
      setDrawerOpen,
      registerMenuButton,
    }),
    [
      rail,
      railLabels,
      railSize,
      hasBottomNav,
      hasSidebar,
      sidebarId,
      drawerOpen,
      setDrawerOpen,
      registerMenuButton,
    ],
  );
  const homeLabel = home?.label ?? 'Hub';

  return (
    <ShellContext.Provider value={ctx}>
      <FloatingRoot>
        <div
          className={shellClass(hasSidebar, railLabels, railSize)}
          data-collapsed={(hasSidebar && collapsed) || undefined}
          data-drawer-open={drawerOpen || undefined}
          data-generate-host=""
        >
          {/* the glass skin's animated backdrop: what the glass refracts */}
          {skin === 'glass' && <ShellBackdrop backdrop={backdrop} />}
          {/* Visually hidden until a keyboard focuses it: moved off screen it still showed in iOS's
            pull-down overscroll and after a tap (George, 16 Nov 2026). */}
          {/* biome-ignore lint/a11y/useValidAnchor: a skip link is a link (and works without JS); the click handler only keeps a hash router from taking #main as a route */}
          <a
            className="ui-skip-link sr-only rounded-sm bg-primary text-[13px]/[1.3] font-semibold text-on-primary no-underline focus-visible:not-sr-only focus-visible:px-3.5 focus-visible:py-2 focus-visible:absolute focus-visible:top-2 focus-visible:left-2 focus-visible:z-100 focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]"
            href="#main"
            onClick={skipToMain}
          >
            Skip to main content
          </a>
          {/* One frame: the sidebar runs flush down the left and the top bar flush across the top,
            both Liquid Glass, their headers the same height and their bottom lines level, so the
            corner where they meet is one line, not two boxes. The top bar is frosted (regular)
            so nothing scrolled under it reads through it (George, 1 Dec 2026). */}
          {hasSidebar && (
            <aside
              ref={sideRef}
              id={sidebarId}
              data-lg={sideGlass.props['data-lg']}
              style={sideGlass.props.style}
              className={cn(
                sideGlass.props.className,
                'ui-sidebar glass-chrome sticky top-0 box-border flex h-dvh flex-col border-r border-solid border-border bg-surface [box-shadow:var(--glass-rim)]',
                // under 768px: an off-canvas drawer over the scrim
                'max-md:invisible max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:w-[min(280px,85vw)] max-md:-translate-x-full max-md:bg-surface-solid! max-md:[box-shadow:var(--shadow-lg)]',
                'group-data-[drawer-open]/shell:max-md:visible group-data-[drawer-open]/shell:max-md:translate-x-0',
                // the drawer slides on `translate` (Tailwind 4's translate utilities set that property,
                // not `transform`, which is why a transform transition never moved it): iOS's sheet
                // curve, 380ms in and 260ms out (George, 4 Dec 2026: "smooth and fast & premium")
                'max-md:[transition:translate_var(--dur-drawer-out)_var(--ease-drawer),visibility_var(--dur-drawer-out)]',
                'group-data-[drawer-open]/shell:max-md:[transition-duration:var(--dur-drawer-in)]',
              )}
              aria-label="Sidebar"
            >
              {sideGlass.layers}
              <SidebarPane
                brand={brand}
                sidebarId={sidebarId}
                collapsed={collapsed}
                collapsible={collapsible}
                onToggleCollapsed={toggleCollapsed}
                onClose={() => setDrawerOpen(false)}
                home={home}
                homeLabel={homeLabel}
              >
                {sidebar}
              </SidebarPane>
            </aside>
          )}
          {hasSidebar && (
            <div
              ref={scrim}
              // the dim fades with the drawer, on the same curve and timing, and never catches a tap
              // while closed
              className={cn(
                'ui-drawer-scrim hidden bg-scrim max-md:pointer-events-none max-md:invisible max-md:fixed max-md:inset-0 max-md:z-45 max-md:block max-md:opacity-0',
                'max-md:[transition:opacity_var(--dur-drawer-out)_var(--ease-drawer),visibility_var(--dur-drawer-out)]',
                'group-data-[drawer-open]/shell:max-md:pointer-events-auto group-data-[drawer-open]/shell:max-md:visible group-data-[drawer-open]/shell:max-md:opacity-100 group-data-[drawer-open]/shell:max-md:[transition-duration:var(--dur-drawer-in)]',
              )}
              aria-hidden="true"
            />
          )}
          <div
            className="ui-shell-column flex min-w-0 flex-col [background-image:radial-gradient(var(--grid-dot)_1px,transparent_1px)] [background-size:24px_24px]"
            inert={drawerOpen}
          >
            {topbar}
            {banner}
            {live && <ShellLive>{live}</ShellLive>}
            <main
              ref={main}
              id="main"
              className={mainClass(hasBottomNav, Boolean(live))}
              tabIndex={-1}
            >
              <ShellCrumbs breadcrumbs={breadcrumbs} home={home} homeLabel={homeLabel} />
              <ShellPage onRefresh={onRefresh}>{children}</ShellPage>
            </main>
            <FloatingStack>
              {backToTop !== false && <BackToTop {...thresholdOf(backToTop)} />}
              {floating}
            </FloatingStack>
            {hasBottomNav && bottomNav}
          </div>
        </div>
      </FloatingRoot>
    </ShellContext.Provider>
  );
}

/* Sidebar — the app's sections in labelled groups, each its own <nav>
   (the first is "Main" unless it is given a label). */
export interface SidebarGroup {
  label?: string;
  /** A small decorative icon before the label (the label stays the group's name). */
  icon?: IconName;
  items: readonly SectionDef[];
}

export interface SidebarProps {
  sections: readonly SidebarGroup[];
  /** id of the current section. */
  current: string;
  /** For client-side routers: called on a plain left click instead of navigating. */
  onNavigate?: (section: SectionDef) => void;
}

export function Sidebar({ sections, current, onNavigate }: SidebarProps) {
  const rail = useContext(ShellContext)?.rail ?? false;
  const railLabels = useContext(ShellContext)?.railLabels ?? false;
  const railSize = useContext(ShellContext)?.railSize ?? 'normal';
  return (
    <div className="ui-sidebar-groups flex flex-col gap-4.5">
      {sections.map((g, i) => (
        <div key={g.label ?? `group-${i}`} className="ui-sidebar-group">
          {g.label && (
            <p className="ui-sidebar-group-label m-0 mb-1.5 flex items-center gap-1.5 px-2.5 text-[13px]/[1.3] font-semibold text-fg-subtle group-data-[collapsed]/shell:md:sr-only">
              {g.icon && <Icon name={g.icon} size={12} />}
              {g.label}
            </p>
          )}
          <SectionNav
            sections={g.items}
            current={current}
            label={g.label ?? (i === 0 ? 'Main' : `Section group ${i + 1}`)}
            orientation="vertical"
            tooltips={rail && !railLabels}
            railLabels={railLabels}
            railSize={railSize}
            onNavigate={onNavigate}
          />
        </div>
      ))}
    </div>
  );
}

/* Topbar — the page's header bar: the drawer's menu button (small screens
   only), the page title and an actions slot (admin menu, theme controls).

   `variant="flow"` is the header of a full-screen task (a scan): no drawer button at any width,
   so the whole navigation is never one stray tap away mid-task, and a `leading` slot for the
   task's own way out ("‹ Cancel"). The actions never wrap: a crowded bar truncates its title,
   it does not grow a second row. The bar clears the notch, the status bar and the rounded
   corners of a phone (env(safe-area-inset-*), live once the page sets viewport-fit=cover). */
export interface TopbarProps {
  /** The page's name, or a short trail ("Admin / Users"). Plain text: the page's own
      <h1> is the heading, so this is a paragraph. */
  title: ReactNode;
  actions?: ReactNode;
  /** `flow`: a full-screen task's header (no drawer button; `leading` carries Cancel). */
  variant?: 'default' | 'flow';
  /** Before the title: a flow's "‹ Cancel". */
  leading?: ReactNode;
  /** The app's mark and name. Under 768px it takes the left of the bar in place of the title (the
      title stays for screen readers, and the page's own <h1> says where you are), so a phone's
      bar is never half empty. From 768px it is not shown: the sidebar carries the brand. */
  brand?: ReactNode;
}

export function Topbar({ title, actions, variant = 'default', leading, brand }: TopbarProps) {
  const shell = useContext(ShellContext);
  const menuButton = useRef<HTMLButtonElement>(null);
  const register = shell?.registerMenuButton;
  const {
    ref: setBar,
    props: barProps,
    layers: barLayers,
  } = useLiquidGlass<HTMLElement>({ fill: 'bar', material: 'regular', band: 12, refraction: 40 });
  useEffect(() => {
    register?.(menuButton.current);
    return () => register?.(null);
  }, [register]);
  const showMenu = Boolean(shell?.hasSidebar && !shell.hasBottomNav && variant !== 'flow');
  const [titleEl, setTitleEl] = useState<HTMLParagraphElement | null>(null);
  const clipped = useClipped(titleEl);
  const titleText = (
    <p
      ref={setTitleEl}
      className={cn(
        'ui-topbar-title m-0 min-w-0 flex-1 truncate text-[15px]/[1.3] font-semibold text-fg',
        brand && 'max-md:sr-only',
      )}
    >
      {title}
    </p>
  );
  return (
    <header
      ref={setBar}
      data-lg={barProps['data-lg']}
      style={barProps.style}
      className={cn(
        barProps.className,
        // never shrinks: in an app that scrolls a column of a fixed height, min-h-14 (which counts the
        // safe area) let the bar shrink and the page slide under its controls (George, 24 Dec 2026)
        'ui-topbar glass-chrome sticky top-0 z-20 box-border flex min-h-14 shrink-0 items-center gap-3 max-[359px]:gap-2 border-b border-solid border-border bg-bar pt-[calc(0.25rem+env(safe-area-inset-top))] pr-[max(0.75rem,env(safe-area-inset-right))] pb-1 pl-[max(0.75rem,env(safe-area-inset-left))] md:pr-[max(1.25rem,env(safe-area-inset-right))] md:pl-[max(1.25rem,env(safe-area-inset-left))] [box-shadow:var(--glass-rim)]',
      )}
      data-variant={variant}
    >
      {barLayers}
      {(showMenu || leading) && (
        <TopbarGlass slot="start">
          {showMenu && shell && (
            <Button
              ref={menuButton}
              variant="ghost"
              size="icon"
              className="ui-topbar-menu shrink-0 md:hidden"
              aria-label="Navigation"
              aria-expanded={shell.drawerOpen}
              aria-controls={shell.sidebarId}
              onClick={() => shell.setDrawerOpen(!shell.drawerOpen)}
            >
              <Icon name="menu" size={18} />
            </Button>
          )}
          {leading && <div className="ui-topbar-leading flex shrink-0 items-center">{leading}</div>}
        </TopbarGlass>
      )}
      {brand && (
        <TopbarGlass slot="middle">
          <div
            className={cn(
              'ui-topbar-brand flex min-w-0 items-center',
              shell?.hasSidebar === false ? 'shrink-0 max-md:flex-1' : 'flex-1 md:hidden',
            )}
          >
            {brand}
          </div>
        </TopbarGlass>
      )}
      {brand ? (
        titleText
      ) : (
        <TopbarGlass slot="middle" pill clipped={clipped}>
          {titleText}
        </TopbarGlass>
      )}
      {actions && (
        <TopbarGlass slot="end">
          <div
            className={cn(
              'ui-topbar-actions flex shrink-0 flex-nowrap items-center justify-end gap-2',
              // one size for every icon button on a phone (a 44px target at least; 48px with a touch
              // screen, which this descendant rule would otherwise shrink the buttons' own 48px to)
              'max-md:gap-1 max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11',
              // ...except on the narrowest phones (320px, and WCAG's reflow width), where six 48px
              // buttons do not fit beside the title: 44px there, still above every target minimum
              'min-[360px]:max-md:pointer-coarse:[&_button]:min-h-12 min-[360px]:max-md:pointer-coarse:[&_button]:min-w-12',
              'max-[359px]:pointer-coarse:[&_button]:size-11',
            )}
          >
            {actions}
          </div>
        </TopbarGlass>
      )}
    </header>
  );
}

/* TopbarGlass — on a phone in the glass skin the top bar is not a bar: it is iOS 26's floating
   controls (George, 4 Dec 2026, after the Claude app: "properly done like a iOS app"). The menu
   and leading controls, the brand or title, and the actions each float in their own solid pebble
   or capsule over the page, with nothing blurred behind them (components.css, "the floating top
   bar"). Everywhere else (enterprise, and from 768px, where the bar is flush with the
   sidebar) the wrapper is display: contents and its glass layers are hidden, so the bar's layout is
   exactly what it was. */
/* Whether a one-line, truncating element is cut short (its text wider than its box). */
function useClipped(el: HTMLElement | null) {
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    if (!el) return;
    const measure = () => setClipped(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return clipped;
}

function TopbarGlass({
  slot,
  pill,
  clipped,
  children,
}: {
  slot: 'start' | 'middle' | 'end';
  pill?: boolean;
  /** The title inside is cut short: on a phone the pebble steps aside (the page's own heading
      names the page), rather than float a "T…" (12 Dec 2026, George's iPhone). */
  clipped?: boolean;
  children: ReactNode;
}) {
  const { ref, props, layers } = useLiquidGlass<HTMLDivElement>({
    fill: 'bar',
    material: 'regular',
    band: 8,
    refraction: 24,
  });
  return (
    <div
      ref={ref}
      data-lg={props['data-lg']}
      data-slot={slot}
      data-pill={pill ? '' : undefined}
      data-clipped={clipped ? '' : undefined}
      style={props.style}
      className={cn(props.className, 'ui-topbar-glass')}
    >
      {layers}
      {children}
    </div>
  );
}
