import type { ApprovalText } from '../actions/define.ts';
import { dispatch, isRefusal, refusedActionSpan } from '../actions/dispatch.ts';
import { ActionError, type ActionRegistry } from '../actions/registry.ts';
import type { ErrorStore } from '../errors/index.ts';
import { HttpError } from '../http/errors.ts';
import type { Principal, RequestGate } from '../http/types.ts';
import { newId } from '../ids.ts';
import type { LlmCompleteRequest, LlmProvider, LlmStreamEvent } from '../llm/types.ts';
import { isCutOff, LlmError, type LlmTool, type LlmToolCall } from '../llm/types.ts';
import { errorFields, type Logger, silentLogger } from '../log/logger.ts';
import type { Tracer } from '../trace/index.ts';
import type { AssistantLimits } from './history.ts';
import {
  DEFAULT_LIMITS,
  parseBlocks,
  parsePending,
  titleFrom,
  toDisplay,
  toLlmHistory,
} from './history.ts';
import type {
  AssistantApprovalPart,
  AssistantContext,
  AssistantConversation,
  AssistantMessage,
  AssistantRunInput,
  AssistantSink,
  AssistantStore,
  AssistantToolPart,
  ConversationRecord,
  Pending,
  StoredBlock,
  ToolDisplay,
} from './types.ts';

/* The assistant: a conversation with a model in which it acts through the app's actions. One
   run is one request from the page:

     1. the person's message (or their answer to an approval) is saved;
     2. the model is called with the conversation so far and, as tools, every action the
        registry offers this person; its text streams to the page;
     3. each tool call is gated, checked and run as the person through `dispatch` (the same
        path as the MCP door). A `confirm` action is not run: the run stops, the page shows an
        approval card, and the next run starts with the person's decision;
     4. the results go back to the model and it continues, up to `maxSteps` model calls.

   Everything is saved as it happens, through the app's `AssistantStore`. The registry is the
   one the app hands in, used as given: an app that filters what a model may call does it by
   overriding `list` and `find` (and `run`), and a name its filter hides is a refused tool
   result here, never a run. The actor is always the person: agent grants never apply.

   What the model is told about a result is text (`forModel`, cut to 12k characters). */

export class AssistantError extends Error {
  readonly kind: AssistantErrorKind;
  readonly code: string;
  readonly field: string | undefined;
  constructor(kind: AssistantErrorKind, code: string, message: string, field?: string) {
    super(message);
    this.name = 'AssistantError';
    this.kind = kind;
    this.code = code;
    this.field = field;
  }
}
export type AssistantErrorKind = 'invalid' | 'not_found' | 'conflict';

/** The model, as the loop calls it: `LlmService.stream` fits. */
export interface AssistantLlm<P extends string = LlmProvider> {
  stream(
    req: LlmCompleteRequest & { provider?: P },
    opts?: { signal?: AbortSignal },
  ): { events: AsyncIterable<LlmStreamEvent> };
}

export interface AssistantOptions<P extends string = LlmProvider> {
  /** What the model may call, used as given (see above). */
  registry: ActionRegistry;
  llm: AssistantLlm<P>;
  store: AssistantStore;
  /** The app's request gate (maintenance, demo), asked before every tool call with the
      action's own method and path. A refusal is that tool call's failed result. A run may be
      given its own (`run`'s options) when the gate is built after the service. */
  gate?: RequestGate;
  /** The system prompt, for this person, this moment and the page they are on. */
  instructions(info: { user: Principal; now: Date; context?: AssistantContext }): string;
  /** The names of the tools that draw something: their input is sent to the page so a visual
      can be pinned. */
  visuals?: readonly string[];
  /** The app's own error words a person may read (its ServiceError message), or undefined.
      `ActionError` and a gate's `HttpError` keep their message without it. */
  messageOf?(err: unknown): string | undefined;
  /** Builds the error `run`, `show`, `rename` and `remove` throw (an app maps its own error
      type to a status). Default: an `AssistantError`. */
  createError?: (kind: AssistantErrorKind, code: string, message: string, field?: string) => Error;
  limits?: AssistantLimits;
  now?(): Date;
  /** Where a tool's unexpected failure is recorded; the model is only told it failed. */
  log?: Logger;
  /** An `action <name>` span per tool call (actor `assistant`); a name the model chose that is
      not in the registry is `action unknown`. Never the input or the result. */
  tracer?: Tracer;
  /** Where a tool's unexpected failure is recorded (`{ source: 'action', location: <name> }`). */
  errors?: Pick<ErrorStore, 'capture'>;
}

export interface AssistantRunOptions {
  ip: string;
  signal?: AbortSignal;
  /** Used instead of the service's own gate. */
  gate?: RequestGate;
}

const FAILED = 'The action failed on the server.';

export function createAssistant<P extends string = LlmProvider>(options: AssistantOptions<P>) {
  const { registry, store } = options;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? silentLogger;
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const visuals = new Set(options.visuals ?? []);
  const isVisual = (name: string) => visuals.has(name);
  const fail = (kind: AssistantErrorKind, code: string, text: string, field?: string): Error =>
    options.createError
      ? options.createError(kind, code, text, field)
      : new AssistantError(kind, code, text, field);

  /* What a failure shows the model and the page: the app's own words, a refusal the package
     knows, otherwise nothing of the error (its text stays on the server). */
  const whyOf = (err: unknown): string => {
    const own = options.messageOf?.(err);
    if (own !== undefined) return own;
    if (err instanceof ActionError || err instanceof HttpError) return err.message;
    log.warn('assistant tool failed', errorFields(err));
    return FAILED;
  };

  const titleOf =
    (user: Principal) =>
    (name: string): string => {
      try {
        return registry.find(user, name).title;
      } catch {
        return name;
      }
    };

  const toConversation = (r: ConversationRecord): AssistantConversation => ({
    id: r.id,
    title: r.title,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    pending: r.pending !== null,
  });

  async function own(user: Principal, id: string): Promise<ConversationRecord> {
    const c = await store.findConversation(user.id, id);
    if (!c) throw fail('not_found', 'conversation_not_found', 'No such chat.');
    return c;
  }

  async function save(
    conversationId: string,
    role: 'user' | 'assistant',
    blocks: StoredBlock[],
    meta?: { model?: string; inputTokens?: number; outputTokens?: number },
  ): Promise<string> {
    const id = newId();
    await store.insertMessage({
      id,
      conversationId,
      role,
      content: JSON.stringify(blocks),
      model: meta?.model ?? null,
      inputTokens: meta?.inputTokens ?? null,
      outputTokens: meta?.outputTokens ?? null,
      at: now(),
    });
    return id;
  }

  /* A call that was not run: the model is told why; the page shows the decision. */
  const declined = (
    call: LlmToolCall,
    why: string,
    approval?: Pending['approval'],
  ): StoredBlock => ({
    type: 'tool_result',
    toolUseId: call.id,
    name: call.name,
    content: why,
    isError: true,
    display: {
      status: 'denied',
      ...(approval ? { approval: { ...approval, decision: 'denied' as const } } : {}),
    },
  });

  return {
    async conversations(user: Principal): Promise<AssistantConversation[]> {
      return (await store.listConversations(user.id, 100)).map(toConversation);
    },
    async show(
      user: Principal,
      id: string,
    ): Promise<{ conversation: AssistantConversation; messages: AssistantMessage[] }> {
      const c = await own(user, id);
      const records = await store.listMessages(c.id);
      return {
        conversation: toConversation(c),
        messages: toDisplay(records, parsePending(c.pending), titleOf(user), isVisual),
      };
    },
    async rename(user: Principal, id: string, title: string): Promise<AssistantConversation> {
      const clean = title.replace(/\s+/g, ' ').trim();
      if (clean === '' || clean.length > 200) {
        throw fail(
          'invalid',
          'invalid_title',
          'Give the chat a name of up to 200 characters.',
          'title',
        );
      }
      if (!(await store.renameConversation(user.id, id, clean, now()))) {
        throw fail('not_found', 'conversation_not_found', 'No such chat.');
      }
      return toConversation(await own(user, id));
    },
    async remove(user: Principal, id: string): Promise<void> {
      if (!(await store.deleteConversation(user.id, id))) {
        throw fail('not_found', 'conversation_not_found', 'No such chat.');
      }
    },

    /** One run (see the header). Throws before the first event for anything refusable; after
        that, a failure is thrown for the route to turn into an `error` event. */
    async run(
      user: Principal,
      input: AssistantRunInput & { provider?: P },
      sink: AssistantSink,
      opts: AssistantRunOptions,
    ): Promise<void> {
      const message = input.message?.trim() ?? '';
      if (message === '' && !input.decision) {
        throw fail('invalid', 'invalid_body', 'Send a message or a decision.');
      }
      const gate = opts.gate ?? options.gate;
      const ctx = {
        user,
        ip: opts.ip,
        now: now(),
        actor: { kind: 'person' as const },
        ...(opts.signal ? { signal: opts.signal } : {}),
      };
      const title = titleOf(user);
      const tools: LlmTool[] = registry
        .list(user)
        .map((a) => ({ name: a.name, description: a.description, inputSchema: a.input }));

      // the conversation: existing (theirs), or a new one named after the message
      let conversation: ConversationRecord;
      let created = false;
      if (input.conversationId) {
        conversation = await own(user, input.conversationId);
      } else {
        if (input.decision) throw fail('invalid', 'invalid_body', 'A decision needs its chat.');
        const at = now();
        conversation = {
          id: newId(),
          userId: user.id,
          title: titleFrom(message, limits.titleChars),
          pending: null,
          createdAt: at.toISOString(),
          updatedAt: at.toISOString(),
        };
        await store.insertConversation({
          id: conversation.id,
          userId: user.id,
          title: conversation.title,
          at,
        });
        created = true;
      }
      let pending = parsePending(conversation.pending);
      if (
        input.decision &&
        (!pending || pending.calls[pending.index]?.id !== input.decision.callId)
      ) {
        throw fail('conflict', 'nothing_pending', 'That approval was already decided.');
      }
      /* Waiting → decided happens once. Take the waiting approval before anything runs, so a
         second approve of the same call (a double click, another tab) is refused rather than
         running the action twice, and a run that dies after the action leaves nothing to
         approve again. */
      // how much had been said while it waited, to put it back only if that is still all
      const said = pending ? (await store.listMessages(conversation.id)).length : 0;
      if (
        pending &&
        conversation.pending !== null &&
        !(await store.claimPending(conversation.id, conversation.pending, now()))
      ) {
        throw fail('conflict', 'nothing_pending', 'That approval was already decided.');
      }
      const usage = { inputTokens: 0, outputTokens: 0 };
      let model: string | undefined;
      let wroteAssistant = false;
      let userMessageId: string | null = null;
      // an approved action was started: from here its approval is spent, whatever happens
      let acted = false;

      /* Waiting again: only over nothing (a newer approval stays), and only if nothing was said
         since, by another tab for one. */
      const waitAgain = async (held: string) => {
        if (store.restorePending) {
          await store.restorePending(conversation.id, held, said, now());
          return;
        }
        const latest = await store.findConversation(user.id, conversation.id);
        if (latest?.pending !== null) return;
        if ((await store.listMessages(conversation.id)).length === said)
          await store.touchConversation(conversation.id, held, now());
      };

      const emitTool = (
        call: LlmToolCall,
        status: AssistantToolPart['status'],
        extra: Partial<AssistantToolPart> = {},
      ) =>
        sink.send('tool', {
          type: 'tool',
          callId: call.id,
          name: call.name,
          title: title(call.name),
          status,
          ...extra,
        } satisfies AssistantToolPart);

      /* Runs one call (already approved if it needed approval) and returns its result block.
         The registry's own `find` decides whether the model may call the name at all. */
      const runCall = async (
        call: LlmToolCall,
        approval?: Pending['approval'],
      ): Promise<StoredBlock> => {
        const decided = approval
          ? { approval: { ...approval, decision: 'approved' as const } }
          : {};
        await emitTool(call, 'running');
        let action: ReturnType<ActionRegistry['find']> | undefined;
        try {
          try {
            action = registry.find(user, call.name);
          } catch (err) {
            if (options.tracer) refusedActionSpan(options.tracer, 'assistant', String(user.role));
            throw err;
          }
          const outcome = await dispatch({
            registry,
            action,
            ctx,
            raw: call.input,
            gate,
            tracer: options.tracer,
            actor: 'assistant',
          });
          const display: ToolDisplay = { status: 'done', ...decided };
          if (outcome.summary) display.summary = outcome.summary;
          if (outcome.visual) display.visual = outcome.visual as ToolDisplay['visual'];
          await emitTool(call, 'done', {
            ...(display.visual && isVisual(call.name) ? { input: call.input } : {}),
            ...(display.summary ? { summary: display.summary } : {}),
            ...(display.visual ? { visual: display.visual } : {}),
          });
          return {
            type: 'tool_result',
            toolUseId: call.id,
            name: call.name,
            content: outcome.forModel ?? JSON.stringify(outcome.result).slice(0, 12_000),
            display,
          };
        } catch (err) {
          // a refusal the model can act on (bad input, a rule, a gate) goes back as an error
          // result; anything else is still the model's to explain, but its text stays here
          const why = whyOf(err);
          if (
            action &&
            options.errors &&
            options.messageOf?.(err) === undefined &&
            !isRefusal(err)
          ) {
            const c = options.tracer?.activeContext();
            options.errors.capture({
              source: 'action',
              location: action.name,
              error: err,
              ...(c ? { traceId: c.traceId, spanId: c.spanId } : {}),
            });
          }
          await emitTool(call, 'failed', { summary: why });
          return {
            type: 'tool_result',
            toolUseId: call.id,
            name: call.name,
            content: why,
            isError: true,
            display: { status: 'failed', summary: why, ...decided },
          };
        }
      };

      /* Works through a turn's calls from `index`; stops at one that needs approval. */
      const work = async (
        calls: LlmToolCall[],
        index: number,
        results: StoredBlock[],
      ): Promise<'done' | 'waiting'> => {
        for (let i = index; i < calls.length; i++) {
          const call = calls[i] as LlmToolCall;
          let action: ReturnType<ActionRegistry['find']> | null = null;
          try {
            action = registry.find(user, call.name);
          } catch {
            action = null;
          }
          if (action?.confirm) {
            let checked: unknown;
            try {
              checked = registry.check(action, call.input);
            } catch (err) {
              const why =
                options.messageOf?.(err) ??
                (err instanceof ActionError ? err.message : 'Invalid input.');
              await emitTool(call, 'failed', { summary: why });
              results.push({
                type: 'tool_result',
                toolUseId: call.id,
                name: call.name,
                content: why,
                isError: true,
                display: { status: 'failed', summary: why },
              });
              continue;
            }
            const text: ApprovalText = await action.describe(checked, ctx);
            pending = {
              calls,
              results,
              index: i,
              approval: { ...text, destructive: action.destructive },
            };
            await store.touchConversation(conversation.id, JSON.stringify(pending), now());
            await sink.send('approval', {
              type: 'approval',
              callId: call.id,
              name: call.name,
              title: text.title,
              details: text.details,
              destructive: action.destructive,
            } satisfies AssistantApprovalPart);
            return 'waiting';
          }
          results.push(await runCall(call));
        }
        return 'done';
      };

      try {
        await sink.send('conversation', { id: conversation.id, title: conversation.title });
        // 1. what the person sent: an answer to the approval, a new message, or both
        if (pending) {
          const p = pending;
          const waitingCall = p.calls[p.index] as LlmToolCall;
          if (input.decision) {
            // approved, or declined with more calls to work through
            acted = input.decision.approve || message === '';
            p.results.push(
              input.decision.approve
                ? await runCall(waitingCall, p.approval)
                : declined(
                    waitingCall,
                    'The person declined this. Do not try again unless they ask.',
                    p.approval,
                  ),
            );
            pending = null;
            const state = message === '' ? await work(p.calls, p.index + 1, p.results) : 'done';
            if (state === 'waiting') {
              await sink.send('done', { ...(model ? { model } : {}), usage, pending: true });
              return;
            }
            if (message !== '') {
              for (const c of p.calls.slice(p.index + 1))
                p.results.push(declined(c, 'Skipped: the person sent a new message instead.'));
            }
          } else {
            // a new message instead of a decision declines what was waiting
            p.results.push(
              declined(
                waitingCall,
                'The person did not approve this; they sent a new message instead.',
                p.approval,
              ),
            );
            for (const c of p.calls.slice(p.index + 1))
              p.results.push(declined(c, 'Skipped: the person sent a new message instead.'));
            pending = null;
          }
          const blocks: StoredBlock[] = [...p.results];
          if (message !== '') blocks.push({ type: 'text', text: message });
          userMessageId = await save(conversation.id, 'user', blocks);
          await store.touchConversation(conversation.id, null, now());
        } else {
          userMessageId = await save(conversation.id, 'user', [{ type: 'text', text: message }]);
          await store.touchConversation(conversation.id, null, now());
        }

        // 2..4. the model, the tools, and back
        for (let step = 0; step < limits.maxSteps; step++) {
          if (opts.signal?.aborted) return;
          const history = toLlmHistory(
            (await store.listMessages(conversation.id)).map((r) => ({
              role: r.role,
              blocks: parseBlocks(r.content),
            })),
            limits,
          );
          const { events } = options.llm.stream(
            {
              system: options.instructions({
                user,
                now: ctx.now,
                ...(input.context ? { context: input.context } : {}),
              }),
              messages: history,
              tools,
              maxTokens: limits.maxTokensPerStep,
              ...(input.provider ? { provider: input.provider } : {}),
            },
            opts.signal ? { signal: opts.signal } : undefined,
          );
          let text = '';
          const calls: LlmToolCall[] = [];
          let stepUsage: { inputTokens?: number; outputTokens?: number } | undefined;
          let stopReason: string | undefined;
          try {
            for await (const e of events) {
              if (e.type === 'text') {
                text += e.text;
                await sink.send('delta', { text: e.text });
              } else if (e.type === 'tool_call') {
                calls.push({
                  id: e.id,
                  name: e.name,
                  input: e.input,
                  ...(e.signature ? { signature: e.signature } : {}),
                });
              } else {
                model = e.model;
                stepUsage = e.usage;
                if (e.stopReason) stopReason = e.stopReason;
              }
            }
          } catch (err) {
            if (err instanceof LlmError && err.code === 'aborted') {
              // Stop: keep what had arrived, marked, and drop any half-made calls
              if (text !== '') {
                await save(
                  conversation.id,
                  'assistant',
                  [{ type: 'text', text }, { type: 'stopped' }],
                  model ? { model } : {},
                );
                wroteAssistant = true;
              }
              return;
            }
            throw err;
          }
          usage.inputTokens += stepUsage?.inputTokens ?? 0;
          usage.outputTokens += stepUsage?.outputTokens ?? 0;
          // Cut off at the token limit: the text is unfinished and a call may be half-written.
          const cutOff = isCutOff(stopReason);
          if (cutOff) calls.length = 0;

          const blocks: StoredBlock[] = [];
          if (text !== '') blocks.push({ type: 'text', text });
          for (const c of calls)
            blocks.push({
              type: 'tool_use',
              id: c.id,
              name: c.name,
              input: c.input,
              ...(c.signature ? { signature: c.signature } : {}),
            });
          const note = 'My reply hit its length limit and was cut off. Ask me to carry on.';
          if (cutOff) blocks.push({ type: 'text', text: note });
          if (blocks.length === 0) break; // an empty reply ends the turn
          await save(conversation.id, 'assistant', blocks, {
            ...(model ? { model } : {}),
            ...(stepUsage?.inputTokens !== undefined ? { inputTokens: stepUsage.inputTokens } : {}),
            ...(stepUsage?.outputTokens !== undefined
              ? { outputTokens: stepUsage.outputTokens }
              : {}),
          });
          wroteAssistant = true;
          if (cutOff) {
            await sink.send('delta', { text: `\n\n${note}` });
            break;
          }
          if (calls.length === 0) break;

          const results: StoredBlock[] = [];
          if ((await work(calls, 0, results)) === 'waiting') {
            await sink.send('done', { ...(model ? { model } : {}), usage, pending: true });
            return;
          }
          await save(conversation.id, 'user', results);
          await store.touchConversation(conversation.id, null, now());
          if (step === limits.maxSteps - 1) {
            const stopped = `I stopped after ${limits.maxSteps} steps. Ask me to carry on if you want more.`;
            await save(conversation.id, 'assistant', [{ type: 'text', text: stopped }]);
            await sink.send('delta', { text: `\n\n${stopped}` });
          }
        }
        await sink.send('done', { ...(model ? { model } : {}), usage, pending: false });
      } catch (err) {
        // nothing came of the message: take it back out, so the page can return it to the box
        if (!wroteAssistant && !acted && !(userMessageId && input.decision)) {
          if (userMessageId) await store.deleteMessage(userMessageId);
          if (created) await store.deleteConversation(user.id, conversation.id);
          // an approval that was waiting waits again, with the results of the calls that ran
          // before it: they were only in that message
          if (conversation.pending !== null) await waitAgain(conversation.pending);
        }
        throw err;
      }
    },
  };
}
export type Assistant<P extends string = LlmProvider> = ReturnType<typeof createAssistant<P>>;
