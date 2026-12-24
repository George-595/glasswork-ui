/* The rules are the kit's and tested there (packages/ui/tests/chunk-recovery.test.ts). This is the
   app's wiring: which links are its own, and what it reloads with. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  installPreloadRecovery,
  isLeaving,
  reloadForNewVersion,
  resetChunkRecovery,
} from './chunk-errors';
import { reloadApp } from './reload';

vi.mock('./reload', () => ({ reloadApp: vi.fn<() => void>() }));

let remove = () => {};
beforeEach(() => {
  sessionStorage.clear();
  vi.mocked(reloadApp).mockClear();
  remove = installPreloadRecovery();
});
afterEach(() => {
  remove();
  resetChunkRecovery();
  document.body.innerHTML = '';
});

function tap(href: string): void {
  document.body.innerHTML = `<a href="${href}">Go</a>`;
  document
    .querySelector('a')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

it('a file that is gone reloads the app once and remembers when', () => {
  tap('/table'); // a page of this app: nobody is leaving
  expect(isLeaving()).toBe(false);
  expect(reloadForNewVersion()).toBe(true);
  expect(reloadApp).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem('app-chunk-reload-at')).not.toBeNull();
});

it('a tap on a link out of the app is not reloaded over', () => {
  tap('https://other.example.test/');
  expect(isLeaving()).toBe(true);
  expect(reloadForNewVersion()).toBe(true);
  expect(reloadApp).not.toHaveBeenCalled();
});
