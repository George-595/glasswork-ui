// @vitest-environment jsdom
/* Behaviour of the second set: keyboard patterns and state the axe gate
   cannot see (sorting, paging, selection, persistence). Menu, Tabs, Tooltip
   and Switch are the UI SDK underneath; charts live in charts.test.tsx. */
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferredModule } from '../src/components/deferred';
import { createDeferredMenu } from '../src/components/deferred-menu';
import * as menuModule from '../src/components/menu';
import {
  AppShell,
  type Column,
  DataTable,
  Menu,
  Sidebar,
  Switch,
  Tabs,
  Tooltip,
  Topbar,
} from '../src/index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* What the UI SDK needs from a browser that jsdom lacks: ResizeObserver (Popper
   measures its anchor), pointer capture and scrollIntoView. */
beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const g = globalThis as { ResizeObserver?: unknown };
  g.ResizeObserver ??= ResizeObserverStub;
  const proto = Element.prototype as Partial<{
    hasPointerCapture: (id: number) => boolean;
    releasePointerCapture: (id: number) => void;
    setPointerCapture: (id: number) => void;
    scrollIntoView: () => void;
  }>;
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => {};
  proto.setPointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

function render(node: ReactNode) {
  act(() => root.render(node));
  return host;
}
const $ = <E extends Element = HTMLElement>(sel: string) => host.querySelector(sel) as E;
const $$ = (sel: string) => Array.from(host.querySelectorAll<HTMLElement>(sel));
/* popups are looked up in the whole document */
const $doc = <E extends Element = HTMLElement>(sel: string) => document.querySelector<E>(sel);
const $$doc = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
function key(el: Element, k: string, init: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
    );
  });
}
const click = (el: HTMLElement) => act(() => el.click());
/** A primary-button press. */
const press = (el: Element) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
  });
/** Run the UI SDK's deferred work (roving focus, focus return, outside listeners). */
const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  });
const active = () => document.activeElement as HTMLElement;

describe('Switch', () => {
  it('is a role="switch" control named by its label and described by its description', () => {
    const spy = vi.fn<(checked: boolean) => void>();
    render(<Switch checked={false} onCheckedChange={spy} label="Alerts" description="By email" />);
    const sw = $('[role="switch"]');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    const named = sw.getAttribute('aria-labelledby') ?? '';
    expect(document.getElementById(named)?.textContent).toBe('Alerts');
    expect(document.getElementById(sw.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'By email',
    );
    click(sw);
    expect(spy).toHaveBeenCalledWith(true);
  });

  it('does not toggle when disabled', () => {
    const spy = vi.fn<(checked: boolean) => void>();
    render(<Switch checked onCheckedChange={spy} label="Beta" disabled />);
    const sw = $<HTMLButtonElement>('[role="switch"]');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(sw.disabled).toBe(true);
    click(sw);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Tabs', () => {
  const TABS = [
    { id: 'a', label: 'Alpha', content: 'A body' },
    { id: 'b', label: 'Beta', content: 'B body' },
    { id: 'c', label: 'Gamma', content: 'C body' },
  ];
  it('holds a count slot from the first paint, so a count arriving never widens the tab', () => {
    render(
      <Tabs
        tabs={[
          { id: 'a', label: 'Open', count: null, content: 'x' },
          { id: 'b', label: 'Drafts', count: 1234, content: 'y' },
        ]}
        label="Demo"
      />,
    );
    const slots = $$('.ui-tab-count');
    expect(slots).toHaveLength(2);
    for (const s of slots) expect(s.className).toContain('min-w-[3ch]');
    expect(slots[0]?.textContent).toBe('');
    expect(slots[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(slots[1]?.textContent).toBe('99+');
    expect($$('[role="tab"]')[1]?.textContent).toBe('Drafts 99+');
  });

  it('is a 48 px target both ways on a touch screen, even for a short label', () => {
    render(<Tabs tabs={[{ id: 'a', label: 'All', content: 'x' }]} label="Demo" />);
    const cls = $('[role="tab"]').className;
    expect(cls).toContain('pointer-coarse:min-h-12');
    expect(cls).toContain('pointer-coarse:min-w-12');
  });

  it('keeps one tab in the tab order and moves with the arrow keys, Home and End', async () => {
    render(<Tabs tabs={TABS} label="Demo" />);
    const tabs = $$('[role="tab"]');
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    expect($('[role="tablist"]').hasAttribute('tabindex')).toBe(false); // the tab is the stop
    expect($('[role="tablist"]').getAttribute('aria-label')).toBe('Demo');
    act(() => tabs[0]?.focus());
    key(tabs[0] as HTMLElement, 'ArrowLeft'); // wraps to the end
    await flush();
    expect(active().textContent).toBe('Gamma');
    expect($('[aria-selected="true"]').textContent).toBe('Gamma');
    expect($$('[role="tab"]').map((t) => t.tabIndex)).toEqual([-1, -1, 0]);
    key(active(), 'Home');
    await flush();
    expect(active().textContent).toBe('Alpha');
    key(active(), 'End');
    await flush();
    expect(active().textContent).toBe('Gamma');
    key(active(), 'ArrowRight'); // wraps to the start
    await flush();
    key(active(), 'ArrowRight');
    await flush();
    const panels = $$('[role="tabpanel"]');
    expect(panels).toHaveLength(3); // every panel stays rendered
    const panel = panels.find((p) => !p.hidden);
    expect(panel?.textContent).toBe('B body');
    expect(panel?.getAttribute('aria-labelledby')).toBe(tabs[1]?.id);
    expect(tabs[1]?.getAttribute('aria-controls')).toBe(panel?.id);
    expect(panel?.tabIndex).toBe(0);
  });

  it('is controlled through value and onValueChange', () => {
    const spy = vi.fn<(id: string) => void>();
    render(<Tabs tabs={TABS} label="Demo" value="b" onValueChange={spy} />);
    expect($('[aria-selected="true"]').textContent).toBe('Beta');
    act(() => {
      $$('[role="tab"]')[2]?.click();
    });
    expect(spy).toHaveBeenCalledWith('c');
    expect($('[aria-selected="true"]').textContent).toBe('Beta'); // the parent decides
  });
});

/* The same behaviour tests run against Menu and against DeferredMenu once the menu module has arrived (primed below). How it
   behaves before arrival is in deferred.test.tsx. */
const arrivedMenu = deferredModule(async () => menuModule);
const MENU_IMPLS = [
  ['Menu', Menu],
  ['DeferredMenu, arrived', createDeferredMenu(arrivedMenu)],
] as const;
beforeAll(async () => {
  await arrivedMenu.load();
});

const ITEMS = (signOut: () => void) => [
  { id: 'u', label: 'Users', href: '#/users' },
  { separator: true as const },
  { id: 's', label: 'Sign out', onSelect: signOut, danger: true },
];

describe.each(MENU_IMPLS)('%s', (_name, MenuX) => {
  it('opens on the first item, wraps, and Esc closes back to the trigger', async () => {
    const signOut = vi.fn<() => void>();
    render(<MenuX label="Admin" items={ITEMS(signOut)} />);
    const trigger = $('button');
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    act(() => trigger.focus());
    key(trigger, 'ArrowDown');
    await flush();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect($doc('[role="menu"]')?.getAttribute('aria-labelledby')).toBe(trigger.id);
    expect(active().textContent).toBe('Users');
    key(active(), 'ArrowUp');
    await flush();
    expect(active().textContent).toBe('Sign out');
    key(active(), 'Escape');
    await flush();
    expect($doc('[role="menu"]')).toBeNull();
    expect(active()).toBe(trigger);

    press(trigger);
    await flush();
    click($$doc('[role="menuitem"]')[1] as HTMLElement);
    await flush();
    expect(signOut).toHaveBeenCalledOnce();
    expect($doc('[role="menu"]')).toBeNull();
    expect(active()).toBe(trigger); // focus returns to the trigger
  });

  it('opens on the last item with ArrowUp, and on a bare click (assistive tech)', async () => {
    render(<MenuX label="Admin" items={ITEMS(() => {})} />);
    const trigger = $('button');
    act(() => trigger.focus());
    key(trigger, 'ArrowUp');
    await flush();
    expect(active().textContent).toBe('Sign out');
    key(active(), 'Escape');
    await flush();
    click(trigger);
    await flush();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  it('leaves browser shortcuts alone, closes as Tab leaves, and Space follows a link item', async () => {
    render(
      <>
        <MenuX
          label="Admin"
          items={[
            { id: 'u', label: 'Users', href: '#/users' },
            { id: 'r', label: 'Reports' },
          ]}
        />
        <button type="button">After</button>
      </>,
    );
    const trigger = $('button');
    act(() => trigger.focus());
    key(trigger, 'ArrowDown');
    await flush();
    const item = active();
    expect(item.textContent).toBe('Users');
    const ctrlR = new KeyboardEvent('keydown', {
      key: 'r',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      item.dispatchEvent(ctrlR);
    });
    await flush();
    expect(ctrlR.defaultPrevented).toBe(false);
    expect(active()).toBe(item); // no type-ahead jump to Reports

    /* Tab closes the menu: the SDK puts focus back on the trigger and leaves the Tab to the browser, which moves on
       to the control after it (Shift+Tab, the one before). jsdom moves no focus on Tab. */
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => {
      item.dispatchEvent(tab);
    });
    await flush();
    expect($doc('[role="menu"]')).toBeNull();
    expect(tab.defaultPrevented).toBe(false);

    act(() => trigger.focus());
    key(trigger, 'ArrowDown');
    await flush();
    const link = active() as HTMLAnchorElement;
    expect(link.tagName).toBe('A');
    const follow = vi.fn<(e: Event) => void>();
    link.addEventListener('click', follow);
    key(link, ' ');
    await flush();
    expect(follow).toHaveBeenCalledOnce();
    expect(window.location.hash).toBe('#/users'); // the link was followed
    expect($doc('[role="menu"]')).toBeNull();
    window.location.hash = '';
  });

  it('opens from defaultOpen without taking focus, and closes on a press outside', async () => {
    render(<MenuX label="More" items={[{ id: 'a', label: 'A' }]} defaultOpen />);
    await flush();
    expect($doc('[role="menu"]')).not.toBeNull();
    expect(active()).toBe(document.body);
    act(() => {
      document.body.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    await flush();
    expect($doc('[role="menu"]')).toBeNull();
  });
});

describe('Menu', () => {
  it('server-renders a defaultOpen menu open, in place (the a11y gate scans it)', () => {
    const html = renderToStaticMarkup(
      <Menu label="Admin" items={ITEMS(() => {})} align="end" defaultOpen />,
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const menu = doc.querySelector('.ui-menu-wrap [role="menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.hasAttribute('data-static')).toBe(true);
    expect(Array.from(doc.querySelectorAll('[role="menuitem"]')).map((m) => m.textContent)).toEqual(
      ['Users', 'Sign out'],
    );
    expect(doc.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('Tooltip', () => {
  it('describes its child while shown and is dismissed by Esc', async () => {
    render(
      <Tooltip content="Copies a link" defaultOpen>
        <button type="button">Share</button>
      </Tooltip>,
    );
    await flush();
    const tip = $doc('[role="tooltip"]:not([hidden])');
    expect(tip?.textContent).toBe('Copies a link');
    expect($('button').getAttribute('aria-describedby')).toBe(tip?.id);
    key(document.body, 'Escape');
    await flush();
    expect($doc('[role="tooltip"]:not([hidden])')).toBeNull();
    expect($('button').getAttribute('aria-describedby')).toBe(tip?.id); // the SDK keeps the hint wired up while hidden
  });

  it('shows on keyboard focus', async () => {
    render(
      <Tooltip content="Copies a link">
        <button type="button">Share</button>
      </Tooltip>,
    );
    expect($doc('[role="tooltip"]:not([hidden])')).toBeNull();
    act(() => $('button').focus());
    await flush();
    expect($doc('[role="tooltip"]:not([hidden])')?.textContent).toBe('Copies a link');
  });

  it('server-renders a defaultOpen tip in place', () => {
    const html = renderToStaticMarkup(
      <Tooltip content="Copies a link" defaultOpen>
        <button type="button">Share</button>
      </Tooltip>,
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tip = doc.querySelector('.ui-tooltip-wrap [role="tooltip"]');
    expect(tip?.textContent).toBe('Copies a link');
    expect(doc.querySelector('button')?.getAttribute('aria-describedby')).toBe(tip?.id);
  });
});

interface Row {
  id: string;
  name: string;
  n: number;
}
const ROWS: Row[] = Array.from({ length: 12 }, (_, i) => ({
  id: `r${i}`,
  name: `Item ${i}`,
  n: (i * 7) % 12,
}));
const COLS: Column<Row>[] = [
  { key: 'name', header: 'Name', sortable: true },
  { key: 'n', header: 'Count', align: 'end', sortable: true },
];

/* The row checkboxes, native or headless: either way checked / mixed read the same. */
const boxes = () => $$('input[type="checkbox"], [role="checkbox"]');
const isChecked = (el: HTMLElement | undefined) =>
  el instanceof HTMLInputElement ? el.checked : el?.getAttribute('aria-checked') === 'true';
const isMixed = (el: HTMLElement | undefined) =>
  el instanceof HTMLInputElement ? el.indeterminate : el?.getAttribute('aria-checked') === 'mixed';

function Harness() {
  const [sel, setSel] = useState(new Set<string>());
  return (
    <DataTable
      caption="Items"
      columns={COLS}
      rows={ROWS}
      rowKey={(r) => r.id}
      pageSize={0}
      selectable
      selected={sel}
      onSelectedChange={setSel}
    />
  );
}

describe('DataTable', () => {
  it('sorts with aria-sort, pages, and resets to page 1 on a new sort', () => {
    render(
      <DataTable caption="Items" columns={COLS} rows={ROWS} rowKey={(r) => r.id} pageSize={5} />,
    );
    expect($('table caption').textContent).toBe('Items');
    expect($('section').getAttribute('aria-labelledby')).toBe($('caption').id);
    expect($('[aria-live]').textContent).toBe('Page 1 of 3');
    click($$('nav[aria-label="Pagination"] button')[1] as HTMLElement);
    expect($('[aria-live]').textContent).toBe('Page 2 of 3');

    const countSort = $$('th button')[1] as HTMLElement;
    click(countSort);
    expect(countSort.closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    expect($('[aria-live]').textContent).toBe('Page 1 of 3');
    expect($$('tbody td:last-child').map((td) => td.textContent)).toEqual([
      '0',
      '1',
      '2',
      '3',
      '4',
    ]);
    click(countSort);
    expect(countSort.closest('th')?.getAttribute('aria-sort')).toBe('descending');
    expect($$('tbody td:last-child')[0]?.textContent).toBe('11');
  });

  it('selects rows, names each checkbox, and goes mixed in the header', () => {
    render(<Harness />);
    expect(boxes()[0]?.getAttribute('aria-label')).toBe('Select all 12 rows');
    expect(boxes()[1]?.getAttribute('aria-label')).toBe('Select Item 0');
    click(boxes()[1] as HTMLElement);
    expect(isMixed(boxes()[0])).toBe(true);
    expect($('tbody tr').getAttribute('data-state')).toBe('selected');
    click(boxes()[0] as HTMLElement);
    expect(boxes().every((b) => isChecked(b))).toBe(true);
    expect($('.ui-table-status').textContent).toContain('12 selected');
  });

  it('shows the empty text across every column', () => {
    render(<DataTable caption="None" columns={COLS} rows={[]} rowKey={(r) => r.id} selectable />);
    const td = $('tbody td');
    expect(td.textContent).toBe('No rows to show.');
    expect(td.getAttribute('colspan')).toBe('3');
  });

  it('starts again on page 1 and drops gone selections when the rows change', () => {
    const onSel = vi.fn<(s: Set<string>) => void>();
    const table = (rows: readonly Row[]) => (
      <DataTable
        caption="Items"
        columns={COLS}
        rows={rows}
        rowKey={(r) => r.id}
        pageSize={5}
        selectable
        selected={new Set(['r1', 'r11'])}
        onSelectedChange={onSel}
      />
    );
    render(table(ROWS));
    click($$('nav[aria-label="Pagination"] button')[1] as HTMLElement);
    click($$('nav[aria-label="Pagination"] button')[1] as HTMLElement);
    expect($('[aria-live]').textContent).toBe('Page 3 of 3');
    render(table([...ROWS])); // an equal array keeps the page
    expect($('[aria-live]').textContent).toBe('Page 3 of 3');
    expect(onSel).not.toHaveBeenCalled();
    render(table(ROWS.slice(0, 10)));
    expect($('[aria-live]').textContent).toBe('Page 1 of 2');
    expect(onSel).toHaveBeenLastCalledWith(new Set(['r1']));
    render(table(ROWS));
    expect($('[aria-live]').textContent).toBe('Page 1 of 3');
  });

  it('keeps focus on Next when it reaches the last page', () => {
    render(
      <DataTable caption="Items" columns={COLS} rows={ROWS} rowKey={(r) => r.id} pageSize={5} />,
    );
    const next = $$('nav[aria-label="Pagination"] button')[1] as HTMLButtonElement;
    act(() => next.focus());
    click(next);
    click(next);
    expect($('[aria-live]').textContent).toBe('Page 3 of 3');
    expect(next.disabled).toBe(false);
    expect(next.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(next);
    click(next); // a no-op on the last page
    expect($('[aria-live]').textContent).toBe('Page 3 of 3');
  });

  it('names a row by its key when the first column holds an object, and prints no object', () => {
    render(
      <DataTable
        caption="Objects"
        columns={[
          { key: 'meta', header: 'Meta', cell: () => 'x' },
          { key: 'extra', header: 'Extra' },
        ]}
        rows={[{ id: 'k1', meta: { a: 1 }, extra: { b: 2 } }]}
        rowKey={(r) => r.id}
        selectable
      />,
    );
    expect(boxes()[1]?.getAttribute('aria-label')).toBe('Select k1');
    expect($('tbody').textContent).not.toContain('[object Object]');
  });

  it('scrolls inside a focusable, labelled region', () => {
    render(<DataTable caption="Items" columns={COLS} rows={ROWS} rowKey={(r) => r.id} />);
    const region = $('section.ui-table-scroll');
    expect(region.tabIndex).toBe(0);
    expect(document.getElementById(region.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
      'Items',
    );
  });
});

function Shell() {
  return (
    <AppShell
      brand="App"
      sidebar={
        <Sidebar
          current="home"
          sections={[
            { items: [{ id: 'home', title: 'Home', href: '#/' }] },
            { label: 'Admin', items: [{ id: 'users', title: 'Users', href: '#/users' }] },
          ]}
        />
      }
      topbar={<Topbar title="Home" />}
    >
      <p>Body</p>
    </AppShell>
  );
}

describe('AppShell', () => {
  it('puts the banner between the top bar and main, never inside main', () => {
    render(
      <AppShell brand="App" sidebar={null} topbar={<Topbar title="Home" />} banner={<p>Notice</p>}>
        <h1>Page</h1>
      </AppShell>,
    );
    const banner = [...document.querySelectorAll('p')].find((p) => p.textContent === 'Notice');
    expect(banner?.closest('main')).toBeNull();
    expect(banner?.nextElementSibling).toBe($('main'));
  });

  it('has a skip link to main, labelled navs and a drawer button', () => {
    render(<Shell />);
    const skip = $<HTMLAnchorElement>('a.ui-skip-link');
    expect(skip.getAttribute('href')).toBe('#main');
    expect($('main').id).toBe('main');
    expect($$('nav').map((n) => n.getAttribute('aria-label'))).toEqual(['Main', 'Admin']);
    const menu = $('.ui-topbar-menu');
    expect(menu.getAttribute('aria-controls')).toBe($('aside').id);
    click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    expect($('.ui-shell-column').hasAttribute('inert')).toBe(true);
    key(document.body, 'Escape');
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(menu);
  });

  it('the skip link focuses main without touching the hash route', () => {
    window.location.hash = '#/users';
    render(<Shell />);
    click($('a.ui-skip-link'));
    expect(window.location.hash).toBe('#/users');
    expect(document.activeElement).toBe($('main'));
    window.location.hash = '';
  });

  it('opening the drawer focuses its first link, not the hidden collapse button', () => {
    render(<Shell />);
    click($('.ui-topbar-menu'));
    expect(document.activeElement?.textContent).toBe('Home');
  });

  it('closing the drawer refocuses the menu button only once the column is not inert', () => {
    render(<Shell />);
    const menu = $<HTMLButtonElement>('.ui-topbar-menu');
    click(menu);
    const column = $('.ui-shell-column');
    const inertAtFocus: boolean[] = [];
    const focus = menu.focus.bind(menu);
    menu.focus = () => {
      inertAtFocus.push(column.hasAttribute('inert'));
      focus();
    };
    click($('.ui-sidebar-close'));
    expect(inertAtFocus).toEqual([false]);
    expect(document.activeElement).toBe(menu);
  });

  it('collapsible={false} takes the desktop collapse button away and keeps a controlled rail', () => {
    render(
      <AppShell
        brand="App"
        sidebar={<p>Nav</p>}
        topbar={<Topbar title="Home" />}
        collapsed
        collapsible={false}
      >
        <p>Body</p>
      </AppShell>,
    );
    expect($('.ui-sidebar-collapse').className).toContain('md:hidden');
    expect($('.ui-shell').hasAttribute('data-collapsed')).toBe(true);
  });

  it('sidebar={null} draws no sidebar, no drawer scrim and no menu button, and keeps main', () => {
    render(
      <AppShell brand="App" sidebar={null} topbar={<Topbar title="Visitor" />}>
        <h1>Page</h1>
      </AppShell>,
    );
    expect(document.querySelector('.ui-sidebar')).toBeNull();
    expect(document.querySelector('.ui-drawer-scrim')).toBeNull();
    expect(document.querySelector('.ui-topbar-menu')).toBeNull();
    expect($('main#main').textContent).toBe('Page');
    expect($('.ui-shell').className).not.toContain('md:grid-cols-[var(--sidebar-w)');
  });

  it('railLabels keeps each title visible under its icon in the collapsed rail; without it the title is for screen readers only', () => {
    const rail = (labels: boolean) => (
      <AppShell
        brand="App"
        collapsed
        railLabels={labels}
        sidebar={
          <Sidebar
            current="home"
            sections={[{ items: [{ id: 'home', title: 'Home', href: '#/' }] }]}
          />
        }
        topbar={<Topbar title="Home" />}
      >
        <p>Body</p>
      </AppShell>
    );
    render(rail(true));
    expect($('.ui-nav-text').className).not.toContain('sr-only');
    act(() => root.unmount());
    root = createRoot(host);
    render(rail(false));
    expect($('.ui-nav-text').className).toContain('sr-only');
  });

  it('railSize="distance": a rail read from a distance has 15px labels, 24px icons, 64px items and a wider rail; the normal one is unchanged', () => {
    const rail = (size: 'normal' | 'distance') => (
      <AppShell
        brand="App"
        collapsed
        railLabels
        railSize={size}
        sidebar={
          <Sidebar
            current="home"
            sections={[
              { items: [{ id: 'home', title: 'Home', href: '#/', icon: 'home' as const }] },
            ]}
          />
        }
        topbar={<Topbar title="Home" />}
      >
        <p>Body</p>
      </AppShell>
    );
    render(rail('distance'));
    expect($('.ui-nav-text').className).toContain('md:text-[15px]');
    expect($('.ui-nav-text').className).not.toContain('text-[10px]');
    expect($('.ui-nav-link').className).toContain('md:min-h-16');
    expect($('.ui-nav-link').className).toContain('md:w-22');
    expect($('.ui-nav-link svg').getAttribute('width')).toBe('24');
    expect($('.ui-shell').className).toContain('[--sidebar-w:104px]');
    act(() => root.unmount());
    root = createRoot(host);
    render(rail('normal'));
    expect($('.ui-nav-text').className).toContain('text-[10px]');
    expect($('.ui-nav-text').className).not.toContain('text-[15px]');
    expect($('.ui-nav-link svg').getAttribute('width')).toBe('15');
    expect($('.ui-shell').className).toContain('[--sidebar-w:64px]');
  });

  it('remembers the collapsed sidebar', () => {
    render(<Shell />);
    const toggle = $('.ui-sidebar-collapse');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem('ui-sidebar-collapsed')).toBe('1');
    act(() => root.unmount());
    root = createRoot(host);
    render(<Shell />);
    expect($('.ui-shell').hasAttribute('data-collapsed')).toBe(true);
  });
});
