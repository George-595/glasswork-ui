import { describe, expect, it, vi } from 'vitest';
import { createSchedule, TOUCH_INTERVAL } from '../src/plan/scene/schedule';

/** A 60 Hz screen that runs only when told to, counting what is asked of it. */
function screen(interval = 0, more: () => boolean = () => false) {
  let queue = new Map<number, (time: number) => void>();
  let handle = 0;
  let time = 0;
  const request = vi.fn<(callback: (time: number) => void) => number>((callback) => {
    queue.set(++handle, callback);
    return handle;
  });
  const cancel = vi.fn<(id: number) => void>((id) => {
    queue.delete(id);
  });
  const draw = vi.fn<(time: number) => boolean>(() => more());
  const schedule = createSchedule({ request, cancel, draw, minInterval: () => interval });
  return {
    schedule,
    request,
    cancel,
    draw,
    pending: () => queue.size,
    /** Let `frames` screen refreshes pass. */
    run(frames: number) {
      for (let i = 0; i < frames; i++) {
        time += 1000 / 60;
        const due = queue;
        queue = new Map();
        for (const callback of due.values()) callback(time);
      }
    },
  };
}

describe('drawing on demand (I117)', () => {
  it('asks for no animation frame until something changes, and none once idle', () => {
    const s = screen();
    s.run(10);
    expect(s.request).not.toHaveBeenCalled();
    s.schedule.invalidate();
    s.run(1);
    expect(s.draw).toHaveBeenCalledTimes(1);
    expect(s.request).toHaveBeenCalledTimes(1);
    s.run(60);
    expect(s.request).toHaveBeenCalledTimes(1);
    expect(s.pending()).toBe(0);
  });

  it('draws once per animation frame however many changes arrive', () => {
    const s = screen();
    for (let i = 0; i < 20; i++) s.schedule.invalidate();
    expect(s.request).toHaveBeenCalledTimes(1);
    s.run(1);
    expect(s.draw).toHaveBeenCalledTimes(1);
  });

  it('caps at 30 a second on touch', () => {
    const s = screen(TOUCH_INTERVAL);
    for (let i = 0; i < 60; i++) {
      s.schedule.invalidate();
      s.run(1);
    }
    expect(s.draw.mock.calls.length).toBe(30);
    s.run(5);
    expect(s.pending()).toBe(0);
  });

  it('keeps going while a draw asks for more, then stops', () => {
    let left = 3;
    const s = screen(0, () => --left > 0);
    s.schedule.invalidate();
    s.run(20);
    expect(s.draw).toHaveBeenCalledTimes(3);
    expect(s.pending()).toBe(0);
  });

  it('draws nothing while hidden, and catches up when shown', () => {
    const s = screen();
    s.schedule.invalidate();
    s.schedule.setVisible(false);
    expect(s.cancel).toHaveBeenCalledTimes(1);
    s.schedule.invalidate();
    s.run(10);
    expect(s.draw).not.toHaveBeenCalled();
    expect(s.request).toHaveBeenCalledTimes(1);
    s.schedule.setVisible(true);
    s.run(1);
    expect(s.draw).toHaveBeenCalledTimes(1);
  });

  it('is silent after dispose', () => {
    const s = screen();
    s.schedule.invalidate();
    s.schedule.dispose();
    s.schedule.invalidate();
    s.run(5);
    expect(s.draw).not.toHaveBeenCalled();
    expect(s.pending()).toBe(0);
  });
});
