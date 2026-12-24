/* The fake WebGL context the plan's scene tests draw on (jsdom has none): `calls` are the ones a
   test watches, every other call makes something and every constant is a number. */
import { vi } from 'vitest';

export function fakeGl(calls: Record<string, unknown>, target: object = {}) {
  const known: Record<string, unknown> = Object.assign(target, {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getAttribLocation: () => 0,
    getExtension: () => ({ loseContext: () => {} }),
    drawingBufferWidth: 800,
    drawingBufferHeight: 600,
    ...calls,
  });
  return new Proxy(known, {
    get: (t, name: string) => (name in t ? t[name] : /^[A-Z0-9_]+$/.test(name) ? 1 : () => ({})),
  });
}

/** Every canvas gets a context from `make`, in an 800 by 600 box. */
export function mockWebGl(make: () => object): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => make() as unknown as null,
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
}
