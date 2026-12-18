// @vitest-environment jsdom
/* TreeView: folders closed unless asked, and `expanded` controls them from outside. */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TreeNode, TreeView } from '../src';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ITEMS: readonly TreeNode[] = [
  { id: 'all', label: 'All' },
  { id: 'g-a', label: 'Group A', children: [{ id: 'a1', label: 'A one' }] },
  { id: 'g-b', label: 'Group B', children: [{ id: 'b1', label: 'B one' }] },
];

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
});

const open = (label: string) =>
  [...host.querySelectorAll('[role="treeitem"]')]
    .find((el) => el.getAttribute('aria-label') === label || el.textContent?.startsWith(label))
    ?.getAttribute('aria-expanded');

describe('TreeView', () => {
  it('starts with every folder closed when nothing is expanded', () => {
    act(() => root.render(<TreeView label="Types" items={ITEMS} />));
    expect(open('Group A')).toBe('false');
    expect(open('Group B')).toBe('false');
  });

  it('owns the child group without naming the parent after its children and preserves keyboard travel', async () => {
    const actions: string[] = [];
    await act(async () =>
      root.render(
        <TreeView
          items={ITEMS}
          label="Types"
          defaultExpanded={['g-a']}
          checkable
          onAction={(id) => actions.push(id)}
        />,
      ),
    );
    const rows = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const byName = (name: string) =>
      rows.find(
        (el) =>
          document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent === name,
      );
    const parent = byName('Group A');
    const child = byName('A one');
    if (!parent || !child) throw new Error('missing tree rows');
    const group = document.getElementById(parent.getAttribute('aria-owns') ?? '');
    expect(group?.getAttribute('role')).toBe('group');
    expect(group?.contains(child)).toBe(true);
    expect(parent.contains(child)).toBe(false);
    expect(child.getAttribute('aria-level')).toBe('2');
    const key = (el: HTMLElement, k: string) =>
      act(() => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      });
    act(() => parent.focus());
    key(parent, 'ArrowRight');
    expect(document.activeElement).toBe(child);
    key(child, 'Enter');
    expect(actions).toEqual(['a1']);
    expect(child.getAttribute('aria-selected')).toBe('true');
    key(child, ' ');
    expect(child.getAttribute('aria-checked')).toBe('true');
    key(child, 'ArrowLeft');
    expect(document.activeElement).toBe(parent);
    key(parent, 'ArrowLeft');
    expect(parent.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens and closes folders from outside with `expanded`', () => {
    let setOpen: (ids: string[]) => void = () => {};
    function Harness() {
      const [ids, set] = useState<string[]>([]);
      setOpen = set;
      return <TreeView label="Types" items={ITEMS} expanded={ids} onExpandedChange={set} />;
    }
    act(() => root.render(<Harness />));
    expect(open('Group B')).toBe('false');
    act(() => setOpen(['g-b']));
    expect(open('Group B')).toBe('true');
    expect(open('Group A')).toBe('false');
    act(() => setOpen([]));
    expect(open('Group B')).toBe('false');
  });
});
