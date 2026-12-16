import type { AgentService } from '../agent.ts';
import { type Action, defineAction } from './define.ts';

/* The assistant's saved chats, as the page lists, opens, renames and deletes them (the run
   itself is a stream and stays a route). They are the person's own chat history, not something
   an outside agent has a use for, so none is offered to agents (`agent: false`). The agent
   service is built after the registry (it needs the registry to offer tools), so these reach it
   through a function that is called only when an action runs. */
export function conversationActions(deps: { agent: () => AgentService }): Action[] {
  const agent = deps.agent;
  const idInput = {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
    required: ['id'],
    additionalProperties: false,
  } as const;
  return [
    defineAction({
      name: 'list_conversations',
      title: 'List saved chats',
      description: 'The person’s saved assistant chats, newest first.',
      effect: 'read',
      role: 'viewer',
      agent: false,
      http: { method: 'GET', path: '/api/agent/conversations' },
      input: { type: 'object', properties: {}, additionalProperties: false },
      run: async (ctx) => ({ conversations: await agent().list(ctx.user) }),
    }),
    defineAction({
      name: 'get_conversation',
      title: 'Open a saved chat',
      description: 'One saved assistant chat with its messages.',
      effect: 'read',
      role: 'viewer',
      agent: false,
      http: { method: 'GET', path: '/api/agent/conversations/:id' },
      input: idInput,
      run: (ctx, i) => agent().get(ctx.user, i.id),
    }),
    defineAction({
      name: 'rename_conversation',
      title: 'Rename a saved chat',
      description: 'Give a saved assistant chat a new name.',
      effect: 'write',
      role: 'viewer',
      agent: false,
      idempotent: true,
      http: { method: 'PATCH', path: '/api/agent/conversations/:id', bodyLimitBytes: 4096 },
      input: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 64 },
          title: { type: 'string', minLength: 1, maxLength: 200 },
        },
        required: ['id', 'title'],
        additionalProperties: false,
      },
      run: async (ctx, i) => ({ conversation: await agent().rename(ctx.user, i.id, i.title) }),
    }),
    defineAction({
      name: 'delete_conversation',
      title: 'Delete a saved chat',
      description: 'Delete a saved assistant chat and its messages.',
      effect: 'write',
      role: 'viewer',
      agent: false,
      confirm: true,
      destructive: true,
      http: { method: 'DELETE', path: '/api/agent/conversations/:id' },
      input: idInput,
      run: async (ctx, i) => {
        await agent().remove(ctx.user, i.id);
        return {};
      },
      describe: (i) => ({
        title: 'Delete a saved chat',
        details: [{ term: 'Chat', detail: i.id }],
      }),
    }),
  ];
}
