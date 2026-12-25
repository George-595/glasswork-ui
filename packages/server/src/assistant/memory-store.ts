import type { AssistantStore, ConversationRecord, MessageRecord } from './types.ts';

/** An in-memory `AssistantStore`, for tests and a single-process demo. */
export function memoryAssistantStore(): AssistantStore & {
  conversations: Map<string, ConversationRecord>;
  messages: MessageRecord[];
} {
  const conversations = new Map<string, ConversationRecord>();
  const messages: MessageRecord[] = [];
  const mine = (userId: string, id: string) => {
    const c = conversations.get(id);
    return c && c.userId === userId ? c : undefined;
  };
  return {
    conversations,
    messages,
    async insertConversation(c) {
      const at = c.at.toISOString();
      conversations.set(c.id, {
        id: c.id,
        userId: c.userId,
        title: c.title,
        pending: null,
        createdAt: at,
        updatedAt: at,
      });
    },
    async findConversation(userId, id) {
      const c = mine(userId, id);
      return c ? { ...c } : null;
    },
    async listConversations(userId, limit) {
      return [...conversations.values()]
        .filter((c) => c.userId === userId)
        .sort((a, b) => (a.updatedAt === b.updatedAt ? 0 : a.updatedAt < b.updatedAt ? 1 : -1))
        .slice(0, limit)
        .map((c) => ({ ...c }));
    },
    async renameConversation(userId, id, title, at) {
      const c = mine(userId, id);
      if (!c) return false;
      c.title = title;
      c.updatedAt = at.toISOString();
      return true;
    },
    async touchConversation(id, pending, at) {
      const c = conversations.get(id);
      if (c) Object.assign(c, { pending, updatedAt: at.toISOString() });
    },
    async deleteConversation(userId, id) {
      if (!mine(userId, id)) return false;
      conversations.delete(id);
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.conversationId === id) messages.splice(i, 1);
      }
      return true;
    },
    async insertMessage(m) {
      messages.push({
        id: m.id,
        conversationId: m.conversationId,
        role: m.role,
        content: m.content,
        model: m.model ?? null,
        inputTokens: m.inputTokens ?? null,
        outputTokens: m.outputTokens ?? null,
        createdAt: m.at.toISOString(),
      });
    },
    async listMessages(conversationId) {
      return messages.filter((m) => m.conversationId === conversationId).map((m) => ({ ...m }));
    },
    async deleteMessage(id) {
      const i = messages.findIndex((m) => m.id === id);
      if (i >= 0) messages.splice(i, 1);
    },
    async claimPending(id, expected, at) {
      const c = conversations.get(id);
      if (!c || c.pending !== expected) return false;
      Object.assign(c, { pending: null, updatedAt: at.toISOString() });
      return true;
    },
    async restorePending(id, pending, count, at) {
      const c = conversations.get(id);
      if (!c || c.pending !== null) return false;
      if (messages.filter((m) => m.conversationId === id).length !== count) return false;
      Object.assign(c, { pending, updatedAt: at.toISOString() });
      return true;
    },
  };
}
