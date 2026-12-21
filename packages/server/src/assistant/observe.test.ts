import { describe, expect, it } from 'vitest';
import { defineAction } from '../actions/define.ts';
import { createActionRegistry } from '../actions/registry.ts';
import type { Principal } from '../http/types.ts';
import type { LlmStreamEvent } from '../llm/types.ts';
import { createTracer, memorySink } from '../trace/index.ts';
import { createAssistant } from './assistant.ts';
import { memoryAssistantStore } from './memory-store.ts';

/* Spans of the assistant's tool calls (SPEC HK2). */

const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;
const person: Principal = { id: 'u1', name: 'Ann', email: 'a@example.test', role: 'editor' };

const registry = createActionRegistry(
  [
    defineAction({
      name: 'list_notes',
      title: 'List notes',
      description: 'Lists.',
      effect: 'read',
      role: 'viewer',
      input: { type: 'object' },
      run: async () => ({ notes: [] }),
    }),
    defineAction({
      name: 'crash',
      title: 'Crash',
      description: 'Throws.',
      effect: 'read',
      role: 'viewer',
      input: { type: 'object' },
      run: async () => {
        throw new Error('secret stack detail');
      },
    }),
  ],
  { roleRank },
);

const done: LlmStreamEvent = {
  type: 'done',
  model: 'fake-1',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (id: string, name: string): LlmStreamEvent => ({
  type: 'tool_call',
  id,
  name,
  input: { q: 'secret@example.test' },
});

async function run(name: string) {
  const sink = memorySink();
  const tracer = createTracer({ service: { name: 't' }, sinks: [sink] });
  const captures: Record<string, unknown>[] = [];
  const turns: LlmStreamEvent[][] = [[call('c1', name)], [{ type: 'text', text: 'ok' }]];
  let i = 0;
  const assistant = createAssistant({
    registry,
    store: memoryAssistantStore(),
    llm: {
      stream() {
        const turn = turns[i++] ?? [];
        return {
          events: (async function* () {
            for (const e of turn) yield e;
            yield done;
          })(),
        };
      },
    },
    instructions: () => 'x',
    tracer,
    errors: { capture: (e) => void captures.push(e as unknown as Record<string, unknown>) },
  });
  await assistant.run(person, { message: 'hi' }, { async send() {} }, { ip: '127.0.0.1' });
  return { sink, captures };
}

describe('assistant spans', () => {
  it('a registered tool gets an action span with actor assistant, and no input on it', async () => {
    const { sink } = await run('list_notes');
    expect(sink.spans.map((s) => s.name)).toEqual(['action list_notes']);
    expect(sink.spans[0]?.attributes).toMatchObject({
      'app.actor': 'assistant',
      'app.action.name': 'list_notes',
      'app.action.outcome': 'ok',
    });
    expect(JSON.stringify(sink.spans)).not.toContain('secret@example.test');
  });

  it('an unregistered tool name gives `unknown`', async () => {
    const { sink, captures } = await run('a@b.example');
    expect(sink.spans.map((s) => s.name)).toEqual(['action unknown']);
    expect(sink.spans[0]?.attributes).toMatchObject({
      'app.action.name': 'unknown',
      'app.action.outcome': 'refused',
      'app.actor': 'assistant',
    });
    expect(JSON.stringify(sink.spans)).not.toContain('a@b.example');
    expect(captures).toHaveLength(0);
  });

  it('an unexpected failure is captured once under its registered name', async () => {
    const { sink, captures } = await run('crash');
    expect(sink.spans[0]?.attributes['app.action.outcome']).toBe('error');
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({ source: 'action', location: 'crash' });
    expect(JSON.stringify(sink.spans)).not.toContain('secret stack detail');
  });
});
