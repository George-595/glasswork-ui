import {
  type AssistantSink,
  createAssistant,
  DEFAULT_LIMITS,
  titleFrom,
  toDisplay,
  toLlmHistory,
} from '@apps/server/assistant';
import type { DbClient } from '@apps/server/db';
import type { ErrorStore } from '@apps/server/errors';
import type { Principal, RequestGate } from '@apps/server/http';
import type { LlmService } from '@apps/server/llm';
import type { Tracer } from '@apps/server/trace';
import type {
  AgentContext,
  AgentConversation,
  AgentMessage,
  SessionUser,
} from '../../shared/api.ts';
import type { LlmProvider } from '../infra/llm/types.ts';
import { createRepositories } from '../repositories/index.ts';
import type { ActionRegistry } from './actions/define.ts';
import { VISUAL_TOOLS } from './actions/visuals.ts';
import { ServiceError } from './errors.ts';

/* The agent, as this app wires it. The loop itself (saving the message, calling the model with
   the person's tools, gating and running each call through `dispatch`, approvals for `confirm`
   actions, `MAX_STEPS` model calls, saved chats, `toDisplay`) is `@apps/server/assistant`,
   shared by every app (docs/ASSISTANT-AND-FILES.md). What stays here is this app's part of it:

     - the store: `repositories/agent.ts` over the agent_* tables;
     - the registry the model sees: `assistantRegistry` (services/actions/define.ts) filters
       what it may call, and the loop uses that registry as given;
     - the system prompt, below, and which tools draw a visual (`VISUAL_TOOLS`);
     - `ServiceError`, as the loop's refusals and as the words a model may be shown.

   One run is one request from the page (routes/agent.ts); GET /api/agent/conversations/:id
   derives the page's view with `toDisplay`. */

export const MAX_STEPS = DEFAULT_LIMITS.maxSteps;
export { titleFrom, toDisplay, toLlmHistory };

export type AgentSink = AssistantSink;

export interface AgentRunInput {
  conversationId?: string;
  message?: string;
  decision?: { callId: string; approve: boolean };
  context?: AgentContext;
  provider?: LlmProvider;
}

function systemPrompt(info: { user: Principal; now: Date; context?: AgentContext }): string {
  const { user, now, context } = info;
  const looking = context
    ? `They are looking at the page ${context.path}${context.title ? ` ("${context.title}")` : ''}${
        context.selection
          ? `, with ${context.selection.kind} ${context.selection.id}${context.selection.label ? ` ("${context.selection.label}")` : ''} selected`
          : ''
      }.`
    : '';
  return [
    'You are the assistant inside this web app. You act through tools, which are the same actions the app’s own pages use, and you can do exactly what the signed-in person may do, no more.',
    `The person: ${user.name}, role ${user.role}. Today is ${now.toISOString().slice(0, 10)} (UTC). ${looking}`,
    'Look things up with the tools instead of guessing. Every number you state must come from a tool result; if you cannot find it, say so.',
    'Show rather than tell. When an answer holds more than a couple of numbers, draw it: show_chart, show_kpis or show_table with a query, so the server reads the numbers from the database. Use show_diagram to explain a process or how things connect. Use open_page to hand them a page, such as the table already filtered. Then say in a sentence or two what the visual shows; do not repeat every number.',
    'Write plain text: no markdown, no headings, no asterisks, no tables in text. Short paragraphs. Money in pounds with £.',
    'Changes (inviting or changing users, removing saved views) wait for the person to approve in the chat. Say what you are about to do, then call the tool once. If they decline, do not try again unless they ask.',
    'When they ask to save, pin or keep a visual, call save_view with the same tool and input you used to show it.',
    'The data: transactions have a date, customer, description, category (Software, Hardware, Services, Travel, Office), amount and status (paid, pending, failed, refunded). There are also daily revenue and costs, monthly signups, headline KPIs, recent activity and (for admins) users and the audit log.',
  ].join('\n\n');
}

export function createAgentService(deps: {
  db: DbClient;
  llm: LlmService;
  actions: ActionRegistry;
  now?: () => Date;
  /** Spans and error capture for the assistant's tool calls (services/error-alerts.ts). */
  observe?: { tracer: Tracer; errors: Pick<ErrorStore, 'capture'> };
}) {
  const assistant = createAssistant({
    registry: deps.actions,
    llm: deps.llm,
    store: createRepositories(deps.db).agent,
    instructions: systemPrompt,
    visuals: VISUAL_TOOLS,
    messageOf: (err) => (err instanceof ServiceError ? err.message : undefined),
    createError: (kind, code, message, field) => new ServiceError(kind, code, message, field),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.observe ? { tracer: deps.observe.tracer, errors: deps.observe.errors } : {}),
  });
  return {
    list: (user: SessionUser): Promise<AgentConversation[]> => assistant.conversations(user),
    get: (
      user: SessionUser,
      id: string,
    ): Promise<{ conversation: AgentConversation; messages: AgentMessage[] }> =>
      assistant.show(user, id),
    rename: (user: SessionUser, id: string, title: string): Promise<AgentConversation> =>
      assistant.rename(user, id, title),
    remove: (user: SessionUser, id: string): Promise<void> => assistant.remove(user, id),
    /** One run. Throws before the first event for anything refusable; after that, a failure is
        thrown for the route to turn into an `error` event. `gate` is the app's request gate,
        asked before every tool call. */
    run: (
      user: SessionUser,
      input: AgentRunInput,
      sink: AgentSink,
      opts: { ip: string; signal?: AbortSignal; gate?: RequestGate },
    ): Promise<void> => assistant.run(user, input, sink, opts),
  };
}
export type AgentService = ReturnType<typeof createAgentService>;
