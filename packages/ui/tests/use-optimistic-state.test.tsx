// @vitest-environment jsdom
/* useOptimisticState: the shown value moves at once, keeps up with the confirmed value while an
   action is in flight, and falls back to the truth when the action fails. */
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type OptimisticState, useOptimisticState } from '../src';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const add = (n: number, by: number) => n + by;

let root: Root;
let host: HTMLDivElement;
let api: OptimisticState<number, number>;
let setConfirmed: (n: number) => void;

function Probe({
  expose,
}: {
  expose: (s: OptimisticState<number, number>, set: (n: number) => void) => void;
}) {
  const [confirmed, set] = useState(10);
  const state = useOptimisticState(confirmed, add);
  useEffect(() => expose(state, set), [expose, state]);
  return (
    <output>
      {state.value}
      {state.pending ? ' pending' : ''}
    </output>
  );
}

function deferred() {
  let resolve!: (v: string) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const shown = () => host.textContent;

beforeEach(async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <Probe
        expose={(s, set) => {
          api = s;
          setConfirmed = set;
        }}
      />,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('useOptimisticState', () => {
  it('shows the change at once and keeps the server answer after it lands', async () => {
    const d = deferred();
    let done!: Promise<string>;
    await act(async () => {
      done = api.run(1, async () => {
        const r = await d.promise;
        setConfirmed(11);
        return r;
      });
    });
    expect(shown()).toBe('11 pending');
    await act(async () => {
      d.resolve('ok');
      await done;
    });
    expect(shown()).toBe('11');
  });

  it('rolls back when the action fails, and rethrows', async () => {
    const d = deferred();
    let done!: Promise<string>;
    await act(async () => {
      done = api.run(-3, () => d.promise);
    });
    expect(shown()).toBe('7 pending');
    await act(async () => {
      d.reject(new Error('no'));
      await expect(done).rejects.toThrow('no');
    });
    expect(shown()).toBe('10');
  });

  it('re-applies pending actions on top of a fresh confirmed value', async () => {
    const a = deferred();
    const b = deferred();
    await act(async () => {
      void api.run(1, () => a.promise);
      void api.run(2, () => b.promise).catch(() => {});
    });
    expect(shown()).toBe('13 pending');
    await act(async () => setConfirmed(20)); // a realtime refresh lands mid-flight
    expect(shown()).toBe('23 pending');
    await act(async () => {
      b.reject(new Error('lost'));
      await b.promise.catch(() => {});
    });
    expect(shown()).toBe('21 pending');
    await act(async () => {
      a.resolve('ok');
      await a.promise;
    });
    expect(shown()).toBe('20');
  });
});
