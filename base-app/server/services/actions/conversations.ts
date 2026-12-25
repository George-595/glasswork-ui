import { dateTime } from '@glassyard/server/schema';
import type { AgentService } from '../agent.ts';
import { type Action, defineAction } from './define.ts';
import { AGENT_VISUAL } from './visuals.ts';

/* The assistant's saved chats, as the page lists, opens, renames and deletes them (the run
   itself is a stream and stays a route). They are the person's own chat history, not something
   an outside agent has a use for, so none is offered to agents (`agent: false`). The agent
   service is built after the registry (it needs the registry to offer tools), so these reach it
   through a function that is called only when an action runs. */
/* What each action returns (docs/CONTRACT.md). A chat's messages are what the page draws: the
   person's text, and an assistant turn's text, tool chips (with the visual they drew) and
   approval cards. */
const CONVERSATION = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    createdAt: dateTime(),
    updatedAt: dateTime(),
    pending: { type: 'boolean', description: 'an action is waiting for the person’s approval' },
  },
  required: ['id', 'title', 'createdAt', 'updatedAt', 'pending'],
  additionalProperties: false,
} as const;

const TEXT_PART = {
  type: 'object',
  properties: { type: { type: 'string', enum: ['text'] }, text: { type: 'string' } },
  required: ['type', 'text'],
  additionalProperties: false,
} as const;
const TOOL_PART = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['tool'] },
    callId: { type: 'string' },
    name: { type: 'string' },
    title: { type: 'string', description: 'the action’s human name' },
    status: { type: 'string', enum: ['running', 'done', 'failed', 'denied'] },
    summary: { type: 'string' },
    visual: AGENT_VISUAL,
    input: {
      type: 'object',
      description: 'for a show_* tool, what the person pins to Views as the view’s spec',
    },
  },
  required: ['type', 'callId', 'name', 'title', 'status'],
  additionalProperties: false,
} as const;
const APPROVAL_PART = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['approval'] },
    callId: { type: 'string' },
    name: { type: 'string' },
    title: { type: 'string' },
    description: { type: 'string' },
    details: {
      type: 'array',
      items: {
        type: 'object',
        properties: { term: { type: 'string' }, detail: { type: 'string' } },
        required: ['term', 'detail'],
        additionalProperties: false,
      },
    },
    destructive: { type: 'boolean' },
    decision: { type: 'string', enum: ['approved', 'denied'] },
  },
  required: ['type', 'callId', 'name', 'title', 'details', 'destructive'],
  additionalProperties: false,
} as const;
const MESSAGE = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    from: { type: 'string', enum: ['user', 'assistant'] },
    at: dateTime(),
    parts: { type: 'array', items: { anyOf: [TEXT_PART, TOOL_PART, APPROVAL_PART] } },
    model: { type: 'string' },
    stopped: { type: 'boolean', description: 'the person pressed Stop during this reply' },
  },
  required: ['id', 'from', 'at', 'parts'],
  additionalProperties: false,
} as const;
const ONE_CONVERSATION = {
  type: 'object',
  properties: { conversation: CONVERSATION },
  required: ['conversation'],
  additionalProperties: false,
} as const;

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
      output: {
        type: 'object',
        properties: { conversations: { type: 'array', items: CONVERSATION } },
        required: ['conversations'],
        additionalProperties: false,
      },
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
      output: {
        type: 'object',
        properties: { conversation: CONVERSATION, messages: { type: 'array', items: MESSAGE } },
        required: ['conversation', 'messages'],
        additionalProperties: false,
      },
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
      output: ONE_CONVERSATION,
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
      output: { type: 'object', properties: {}, additionalProperties: false },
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
