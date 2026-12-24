import { describe, expect, it } from 'vitest';
import { defineAction } from '../actions/define.ts';
import { ActionError, type ActionRegistry, createActionRegistry } from '../actions/registry.ts';
import { HttpError } from '../http/errors.ts';
import type { Principal } from '../http/types.ts';
import type { LlmCompleteRequest, LlmStreamEvent } from '../llm/types.ts';
import { AssistantError, createAssistant } from './assistant.ts';
import { memoryAssistantStore } from './memory-store.ts';
import type { AssistantSink } from './types.ts';

/* The loop against an in-memory store and a scripted model: what is stored, what the page is
   sent, and that every tool call goes through the registry it was given and the app's gate. */

const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;
const person: Principal = { id: 'u1', name: 'Ann', email: 'a@example.test', role: 'editor' };
const other: Principal = { id: 'u2', name: 'Bob', email: 'b@example.test', role: 'editor' };

class AppError extends Error {}

function build() {
  const ran: string[] = [];
  const actions = [
    defineAction({
      name: 'list_notes',
      title: 'List notes',
      description: 'Lists notes.',
      effect: 'read',
      role: 'viewer',
      input: { type: 'object' },
      run: async () => {
        ran.push('list_notes');
        return { notes: ['a'] };
      },
      summary: () => '1 note',
    }),
    defineAction({
      name: 'show_chart',
      title: 'Show a chart',
      description: 'Draws.',
      effect: 'visual',
      role: 'viewer',
      input: { type: 'object', properties: { title: { type: 'string' } } },
      run: async () => ({}),
      visual: () => ({ kind: 'link', label: 'x', path: '/x' }),
    }),
    defineAction({
      name: 'secret_report',
      title: 'Secret report',
      description: 'Hidden from the assistant by the app.',
      effect: 'read',
      role: 'viewer',
      input: { type: 'object' },
      run: async () => {
        ran.push('secret_report');
        return {};
      },
    }),
    defineAction({
      name: 'broken',
      title: 'Broken',
      description: 'Throws the app error.',
      effect: 'read',
      role: 'viewer',
      input: { type: 'object' },
      run: async () => {
        throw new AppError('Your words, shown.');
      },
    }),
    defineAction({
      name: 'crash',
      title: 'Crash',
      description: 'Throws something unknown.',
      effect: 'read',
      role: 'viewer',
      input: { type: 'object' },
      run: async () => {
        throw new Error('secret stack detail');
      },
    }),
    defineAction({
      name: 'delete_note',
      title: 'Delete a note',
      description: 'Deletes.',
      effect: 'write',
      role: 'editor',
      confirm: true,
      destructive: true,
      input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      run: async (_c, i) => {
        ran.push(`delete_note:${i.id}`);
        return { id: i.id };
      },
      describe: (i) => ({ title: 'Delete a note', details: [{ term: 'Note', detail: i.id }] }),
    }),
  ];
  const base = createActionRegistry(actions, { roleRank });
  // an app's own filter: it overrides list, find and run only, as george595.dev's does
  const hidden = new Set(['secret_report']);
  const registry: ActionRegistry = {
    ...base,
    list: (u) => base.list(u).filter((a) => !hidden.has(a.name)),
    find(u, name) {
      if (hidden.has(name))
        throw new ActionError('not_found', 'unknown_action', `There is no action "${name}".`);
      return base.find(u, name);
    },
    run: (c, name, raw) => {
      if (hidden.has(name)) throw new ActionError('not_found', 'unknown_action', 'no');
      return base.run(c, name, raw);
    },
  };
  return { ran, registry };
}

const done: LlmStreamEvent = {
  type: 'done',
  model: 'fake-1',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (id: string, name: string, input: Record<string, unknown> = {}): LlmStreamEvent => ({
  type: 'tool_call',
  id,
  name,
  input,
});

function setup(
  turns: LlmStreamEvent[][],
  extra: Partial<Parameters<typeof createAssistant>[0]> = {},
) {
  const { ran, registry } = build();
  const store = memoryAssistantStore();
  const seen: LlmCompleteRequest[] = [];
  let i = 0;
  const assistant = createAssistant({
    registry,
    store,
    llm: {
      stream(req) {
        seen.push(req);
        const turn = turns[i++] ?? [{ type: 'text', text: 'Done.' }];
        return {
          events: (async function* () {
            for (const e of turn) yield e;
            yield done;
          })(),
        };
      },
    },
    instructions: ({ user }) => `You help ${user.name}.`,
    visuals: ['show_chart'],
    messageOf: (err) => (err instanceof AppError ? err.message : undefined),
    ...extra,
  });
  type Data = { status?: string; text?: string; [key: string]: unknown };
  const events: { event: string; data: Data }[] = [];
  const sink: AssistantSink = {
    async send(event, data) {
      events.push({ event, data: data as Data });
    },
  };
  const of = (name: string) => events.filter((e) => e.event === name).map((e) => e.data);
  const run = (input: Parameters<typeof assistant.run>[1], user = person) =>
    assistant.run(user, input, sink, { ip: '127.0.0.1' });
  return { assistant, store, seen, ran, events, of, run };
}

const blocksOf = (store: ReturnType<typeof memoryAssistantStore>) =>
  store.messages.map((m) => ({ role: m.role, blocks: JSON.parse(m.content) }));

describe('the loop', () => {
  it('saves the message, runs the tool as the person and stores what the page showed', async () => {
    const t = setup([[call('c1', 'list_notes')], [{ type: 'text', text: 'One note.' }]]);
    await t.run({ message: 'What notes?' });
    expect(t.ran).toEqual(['list_notes']);
    expect(t.seen[0]?.system).toBe('You help Ann.');
    expect(t.seen[0]?.tools?.map((x) => x.name)).not.toContain('secret_report');
    expect(t.of('conversation')[0]).toMatchObject({ title: 'What notes?' });
    expect(t.of('tool').map((x) => x.status)).toEqual(['running', 'done']);
    expect(t.of('delta')).toEqual([{ text: 'One note.' }]);
    expect(t.of('done')[0]).toMatchObject({ pending: false, model: 'fake-1' });
    const stored = blocksOf(t.store);
    expect(stored.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(stored[2]?.blocks[0]).toMatchObject({
      type: 'tool_result',
      toolUseId: 'c1',
      name: 'list_notes',
      content: JSON.stringify({ notes: ['a'] }),
      display: { status: 'done', summary: '1 note' },
    });
    const [c] = await t.assistant.conversations(person);
    const shown = await t.assistant.show(person, c?.id ?? '');
    expect(shown.messages.map((m) => m.from)).toEqual(['user', 'assistant']);
    expect(shown.messages[1]?.parts[0]).toMatchObject({
      type: 'tool',
      title: 'List notes',
      status: 'done',
    });
  });

  it('hands a visual tool its input for pinning, and no other tool', async () => {
    const t = setup([[call('c1', 'show_chart', { title: 'T' })], []]);
    await t.run({ message: 'chart' });
    const done = t.of('tool').find((x) => x.status === 'done');
    expect(done).toMatchObject({ input: { title: 'T' }, visual: { kind: 'link' } });
  });

  it('refuses a name the app registry hides: a failed result, nothing runs', async () => {
    const t = setup([[call('c1', 'secret_report')], []]);
    await t.run({ message: 'go' });
    expect(t.ran).toEqual([]);
    const result = blocksOf(t.store)[2]?.blocks[0];
    expect(result).toMatchObject({ isError: true, display: { status: 'failed' } });
    expect(result.content).toMatch(/no action "secret_report"/i);
  });

  it('asks the gate before every tool call: a gate that starts refusing mid-run fails the next call', async () => {
    let open = true;
    const asked: string[] = [];
    const t = setup([[call('c1', 'list_notes'), call('c2', 'list_notes')], []], {
      gate: async ({ path }) => {
        asked.push(path);
        if (!open) throw new HttpError(503, 'maintenance', 'Down for maintenance.');
        open = false; // the first call passes, the maintenance switch flips behind it
      },
    });
    await t.run({ message: 'twice' });
    expect(asked).toEqual(['/api/actions/list_notes', '/api/actions/list_notes']);
    expect(t.ran).toEqual(['list_notes']); // only the first ran
    const results = blocksOf(t.store)[2]?.blocks;
    expect(results[0]).toMatchObject({ display: { status: 'done' } });
    expect(results[1]).toMatchObject({
      toolUseId: 'c2',
      content: 'Down for maintenance.',
      isError: true,
      display: { status: 'failed', summary: 'Down for maintenance.' },
    });
  });

  it('takes the gate a run is given when the service was built without one', async () => {
    const t = setup([[call('c1', 'list_notes')], []]);
    await t.assistant.run(
      person,
      { message: 'x' },
      { send: async () => {} },
      {
        ip: '127.0.0.1',
        gate: async () => {
          throw new HttpError(403, 'demo_read_only', 'Read-only demo.');
        },
      },
    );
    expect(t.ran).toEqual([]);
    expect(blocksOf(t.store)[2]?.blocks[0]).toMatchObject({
      content: 'Read-only demo.',
      isError: true,
    });
  });

  it('shows the app error words, keeps an unknown error to itself', async () => {
    const t = setup([[call('c1', 'broken'), call('c2', 'crash')], []]);
    await t.run({ message: 'x' });
    const [a, b] = blocksOf(t.store)[2]?.blocks ?? [];
    expect(a.content).toBe('Your words, shown.');
    expect(b.content).toBe('The action failed on the server.');
    expect(JSON.stringify(t.events)).not.toContain('secret stack detail');
  });

  it('stops for a confirm action, runs it once approved, and refuses a second approval', async () => {
    const t = setup([
      [call('c1', 'delete_note', { id: 'n1' })],
      [{ type: 'text', text: 'Deleted.' }],
    ]);
    await t.run({ message: 'delete n1' });
    expect(t.ran).toEqual([]);
    expect(t.of('approval')[0]).toMatchObject({
      callId: 'c1',
      destructive: true,
      title: 'Delete a note',
    });
    expect(t.of('done').at(-1)).toMatchObject({ pending: true });
    const [c] = await t.assistant.conversations(person);
    expect(c?.pending).toBe(true);
    const id = c?.id ?? '';
    await t.run({ conversationId: id, decision: { callId: 'c1', approve: true } });
    expect(t.ran).toEqual(['delete_note:n1']);
    await expect(
      t.run({ conversationId: id, decision: { callId: 'c1', approve: true } }),
    ).rejects.toMatchObject({ code: 'nothing_pending' });
    expect(t.ran).toEqual(['delete_note:n1']);
  });

  it('a declined approval runs nothing and tells the model', async () => {
    const t = setup([[call('c1', 'delete_note', { id: 'n1' })], []]);
    await t.run({ message: 'delete n1' });
    const [c] = await t.assistant.conversations(person);
    await t.run({ conversationId: c?.id ?? '', decision: { callId: 'c1', approve: false } });
    expect(t.ran).toEqual([]);
    const last = blocksOf(t.store).find((m) => m.blocks[0]?.display?.approval);
    expect(last?.blocks[0]).toMatchObject({ isError: true, display: { status: 'denied' } });
  });

  it('takes the message back out when the model fails before anything came of it', async () => {
    const t = setup([], {
      llm: {
        stream() {
          throw new Error('provider down');
        },
      },
    });
    await expect(t.run({ message: 'hello' })).rejects.toThrow('provider down');
    expect(t.store.messages).toEqual([]);
    expect(t.store.conversations.size).toBe(0);
  });

  it('puts a waiting approval, and what already ran, back when the next message fails', async () => {
    let down = false;
    let turn = 0;
    const t = setup([], {
      llm: {
        stream() {
          if (down) throw new Error('provider down');
          const calls =
            turn++ === 0 ? [call('c1', 'list_notes'), call('c2', 'delete_note', { id: 'n1' })] : [];
          return {
            events: (async function* () {
              yield* calls;
              yield done;
            })(),
          };
        },
      },
    });
    await t.run({ message: 'list, then delete n1' });
    const id = (await t.assistant.conversations(person))[0]?.id ?? '';
    const before = blocksOf(t.store);
    down = true;
    await expect(t.run({ conversationId: id, message: 'never mind' })).rejects.toThrow(
      'provider down',
    );
    expect(blocksOf(t.store)).toEqual(before);

    down = false;
    await t.run({ conversationId: id, decision: { callId: 'c2', approve: false } });
    const answers = blocksOf(t.store).at(-1)?.blocks;
    expect(answers).toMatchObject([{ toolUseId: 'c1' }, { toolUseId: 'c2', isError: true }]);
    expect(answers[0].isError).toBeUndefined();
    expect(t.ran).toEqual(['list_notes']);
  });

  describe('a waiting approval, when the next run fails', () => {
    /* A chat waiting on delete_note, then whatever `during` does while the next model call runs. */
    const waiting = async (store?: (s: Store) => Store) => {
      let turn = 0;
      const hook: { during?: () => Promise<void> } = {};
      const own = memoryAssistantStore();
      const t = setup([], {
        store: store ? store(own) : own,
        llm: {
          stream() {
            const first = turn++ === 0;
            return {
              events: (async function* () {
                if (first) yield call('c1', 'delete_note', { id: 'n1' });
                else {
                  await hook.during?.();
                  throw new Error('provider down');
                }
                yield done;
              })(),
            };
          },
        },
      });
      await t.run({ message: 'delete n1' });
      const id = [...own.conversations.keys()][0] ?? '';
      const held = own.conversations.get(id)?.pending ?? '';
      expect(held).toContain('c1');
      return { t, own, id, held, hook, now: () => own.conversations.get(id)?.pending };
    };
    type Store = ReturnType<typeof memoryAssistantStore>;
    const without = (s: Store): Store => ({ ...s, restorePending: undefined });

    for (const [name, wrap] of [
      ['a store that restores in one step', undefined],
      ['an older store', without],
    ] as const) {
      it(`does not come back over a newer approval, or after something newer was said: ${name}`, async () => {
        const a = await waiting(wrap);
        a.hook.during = () => a.own.touchConversation(a.id, '{"newer":true}', new Date());
        await expect(a.t.run({ conversationId: a.id, message: 'no' })).rejects.toThrow('down');
        expect(a.now()).toBe('{"newer":true}');

        const b = await waiting(wrap);
        b.hook.during = () =>
          b.own.insertMessage({
            id: 'x',
            conversationId: b.id,
            role: 'user',
            content: '[]',
            at: new Date(),
          });
        await expect(b.t.run({ conversationId: b.id, message: 'no' })).rejects.toThrow('down');
        expect(b.now()).toBeNull();

        const c = await waiting(wrap);
        await expect(c.t.run({ conversationId: c.id, message: 'no' })).rejects.toThrow('down');
        expect(c.now()).toBe(c.held);
      });
    }

    it('comes back when the page has gone before the first event, whatever was sent', async () => {
      const { t, own, id, held, now } = await waiting();
      const gone: AssistantSink = {
        send: async () => {
          throw new Error('page gone');
        },
      };
      const count = own.messages.length;
      for (const input of [{ message: 'no' }, { decision: { callId: 'c1', approve: true } }]) {
        await expect(
          t.assistant.run(person, { conversationId: id, ...input }, gone, { ip: '127.0.0.1' }),
        ).rejects.toThrow('page gone');
        expect(now()).toBe(held);
      }
      expect(own.messages.length).toBe(count);
      expect(t.ran).toEqual([]);
    });

    it('comes back when the message cannot be saved, but never once its action has run', async () => {
      const { t, own, id, held, now } = await waiting();
      const insert = own.insertMessage;
      own.insertMessage = async () => {
        throw new Error('disk full');
      };
      await expect(t.run({ conversationId: id, message: 'no' })).rejects.toThrow('disk full');
      expect(now()).toBe(held);
      await expect(
        t.run({ conversationId: id, decision: { callId: 'c1', approve: true } }),
      ).rejects.toThrow('disk full');
      expect(t.ran).toEqual(['delete_note:n1']);
      expect(now()).toBeNull();
      own.insertMessage = insert;
    });
  });

  it('stops after maxSteps model calls and says so', async () => {
    const t = setup(
      [[call('c1', 'list_notes')], [call('c2', 'list_notes')], [call('c3', 'list_notes')]],
      { limits: { maxSteps: 2 } },
    );
    await t.run({ message: 'loop' });
    expect(t.seen).toHaveLength(2);
    expect(t.of('delta').at(-1)?.text).toMatch(/stopped after 2 steps/);
  });

  it('marks a reply cut off at the token limit and drops its half-written calls', async () => {
    const t = setup([
      [
        { type: 'text', text: 'The first half of a long ans' },
        call('c1', 'list_notes'),
        { type: 'done', model: 'm', stopReason: 'max_tokens' },
      ],
    ]);
    await t.run({ message: 'write a lot' });
    expect(t.seen).toHaveLength(1);
    expect(t.ran).toEqual([]);
    expect(t.of('delta').at(-1)?.text).toMatch(/hit its length limit/);
    const saved = blocksOf(t.store).at(-1);
    expect(saved?.role).toBe('assistant');
    expect(saved?.blocks).toEqual([
      { type: 'text', text: 'The first half of a long ans' },
      { type: 'text', text: 'My reply hit its length limit and was cut off. Ask me to carry on.' },
    ]);
  });
});

describe('conversations', () => {
  it("are the person's own: another person finds nothing; rename and remove keep their words", async () => {
    const t = setup([[{ type: 'text', text: 'Hi' }]]);
    await t.run({ message: 'Hello there' });
    const [c] = await t.assistant.conversations(person);
    const id = c?.id ?? '';
    await expect(t.assistant.show(other, id)).rejects.toMatchObject({
      code: 'conversation_not_found',
    });
    await expect(t.assistant.remove(other, id)).rejects.toBeInstanceOf(AssistantError);
    expect((await t.assistant.rename(person, id, '  A   new  name ')).title).toBe('A new name');
    await expect(t.assistant.rename(person, id, '   ')).rejects.toMatchObject({
      code: 'invalid_title',
    });
    await t.assistant.remove(person, id);
    expect(await t.assistant.conversations(person)).toEqual([]);
  });

  it('builds its errors with the app createError', async () => {
    const t = setup([], {
      createError: (kind, code, message) =>
        Object.assign(new Error(message), { kind, code, app: true }),
    });
    await expect(t.assistant.show(person, 'nope')).rejects.toMatchObject({
      app: true,
      kind: 'not_found',
    });
    await expect(t.run({})).rejects.toMatchObject({ app: true, kind: 'invalid' });
  });
});
