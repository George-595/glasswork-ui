// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachGlass, resetGlass } from '../src/glass/engine/engine';

const OPTIONS = {
  bend: false,
  refraction: 60,
  frost: 2.5,
  bezel: 18,
  rimFill: 0.65,
  band: 14,
  lite: true,
};
let resize: (entries: { target: Element }[]) => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'ImageData',
    function ImageData(this: object, data: Uint8ClampedArray, width: number, height: number) {
      Object.assign(this, { data, width, height });
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    function IntersectionObserver(this: object, report: (entries: unknown[]) => void) {
      Object.assign(this, {
        observe: (target: Element) => report([{ target, isIntersecting: true }]),
        unobserve() {},
        disconnect() {},
      });
    },
  );
  vi.stubGlobal('ResizeObserver', function ResizeObserver(this: object, report: typeof resize) {
    resize = report;
    Object.assign(this, { observe() {}, unobserve() {}, disconnect() {} });
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    putImageData() {},
  } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  resetGlass();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('glass above the size limit', () => {
  it('clears the old map when the surface grows past it, and paints again when it shrinks back', () => {
    const encode = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,AAAA');
    const size = { width: 300, height: 200 };
    const element = document.createElement('div');
    Object.defineProperty(element, 'offsetWidth', { get: () => size.width });
    Object.defineProperty(element, 'offsetHeight', { get: () => size.height });
    document.body.append(element);
    const settle = () => {
      resize([{ target: element }]);
      vi.advanceTimersByTime(500);
    };
    const painted = () => [
      element.getAttribute('data-lg-lens'),
      element.style.getPropertyValue('--lg-rim') !== '',
      element.style.getPropertyValue('--lg-fill-mask') !== '',
    ];

    const glass = attachGlass(element, OPTIONS);
    vi.advanceTimersByTime(500);
    expect(painted()).toEqual(['rim', true, true]);

    size.height = 6000;
    const before = encode.mock.calls.length;
    settle();
    expect(painted()).toEqual([null, false, false]);
    expect(encode.mock.calls.length).toBe(before);

    size.height = 200;
    settle();
    expect(painted()).toEqual(['rim', true, true]);
    glass.stop();
    element.remove();
  });
});
