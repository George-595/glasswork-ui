import { describe, expect, it, vi } from 'vitest';

// The stream code is loaded on first use; a chunk that fails to load (offline, or replaced by a
// deploy) must reach the page as the same network ApiError a failed fetch gives.
vi.mock('./stream', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

describe('stream chunk that fails to load', () => {
  it('is a network ApiError', async () => {
    const { api } = await import('./endpoints');
    await expect(api.llmStream({ messages: [] } as never, {} as never)).rejects.toMatchObject({
      name: 'ApiError',
      status: 0,
      code: 'network',
    });
  });

  it('is an AbortError when the caller already stopped it', async () => {
    const { api } = await import('./endpoints');
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(
      api.llmStream({ messages: [] } as never, { signal: ctrl.signal } as never),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
