import { and, desc, eq, ilike, lt, ne, or } from 'drizzle-orm';
import type { DatabaseHandle } from '../../db/client.js';
import { chatMembers, chats, messages, users } from '../../db/schema.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';

export interface ChatUser {
  id: string;
  username: string;
  displayName: string;
  avatarColor: string;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  senderId: string;
  clientMessageId: string;
  body: string;
  createdAt: string;
  sender: ChatUser;
}

export interface ChatSummary {
  id: string;
  type: string;
  title: string | null;
  otherUser: ChatUser | null;
  lastMessage: Pick<ChatMessage, 'id' | 'body' | 'createdAt' | 'senderId'> | null;
  updatedAt: string;
}

export interface ChatService {
  openPrivateChat(userId: string, username: string): Promise<ChatSummary>;
  listChats(userId: string): Promise<ChatSummary[]>;
  listMessages(userId: string, chatId: string, before: string | undefined, limit: number): Promise<ChatMessage[]>;
  sendMessage(userId: string, chatId: string, body: string, clientMessageId: string): Promise<ChatMessage>;
  memberIds(chatId: string): Promise<string[]>;
  searchUsers(userId: string, query: string): Promise<ChatUser[]>;
}

function toChatUser(row: { id: string; username: string; displayName: string; avatarColor: string }): ChatUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    avatarColor: row.avatarColor,
  };
}

function toMessage(row: {
  id: string;
  chatId: string;
  senderId: string;
  clientMessageId: string;
  body: string;
  createdAt: Date;
  username: string;
  displayName: string;
  avatarColor: string;
}): ChatMessage {
  return {
    id: row.id,
    chatId: row.chatId,
    senderId: row.senderId,
    clientMessageId: row.clientMessageId,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    sender: toChatUser({
      id: row.senderId,
      username: row.username,
      displayName: row.displayName,
      avatarColor: row.avatarColor,
    }),
  };
}

export function createChatService(db: DatabaseHandle['db']): ChatService {
  async function isMember(chatId: string, userId: string): Promise<boolean> {
    const found = await db
      .select({ chatId: chatMembers.chatId })
      .from(chatMembers)
      .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)))
      .limit(1);
    return found.length > 0;
  }

  async function assertMember(chatId: string, userId: string): Promise<void> {
    if (!(await isMember(chatId, userId))) {
      throw forbidden('not_a_member', 'You are not a member of this chat');
    }
  }

  async function otherUser(chatId: string, userId: string): Promise<ChatUser | null> {
    const rows = await db
      .select({
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        avatarColor: users.avatarColor,
      })
      .from(chatMembers)
      .innerJoin(users, eq(users.id, chatMembers.userId))
      .where(and(eq(chatMembers.chatId, chatId), ne(chatMembers.userId, userId)))
      .limit(1);
    const row = rows[0];
    return row ? toChatUser(row) : null;
  }

  async function summaryFor(chatId: string, userId: string): Promise<ChatSummary> {
    const chatRows = await db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    const chat = chatRows[0];
    if (!chat) throw notFound('Chat not found');
    const lastRows = await db
      .select({
        id: messages.id,
        body: messages.body,
        createdAt: messages.createdAt,
        senderId: messages.senderId,
      })
      .from(messages)
      .where(eq(messages.chatId, chatId))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    const last = lastRows[0];
    return {
      id: chat.id,
      type: chat.type,
      title: chat.title,
      otherUser: await otherUser(chatId, userId),
      lastMessage: last
        ? { id: last.id, body: last.body, createdAt: last.createdAt.toISOString(), senderId: last.senderId }
        : null,
      updatedAt: chat.updatedAt.toISOString(),
    };
  }

  return {
    async openPrivateChat(userId, username) {
      const targetRows = await db.select().from(users).where(eq(users.username, username)).limit(1);
      const target = targetRows[0];
      if (!target) throw notFound('No user has that username');
      if (target.id === userId) throw badRequest('self_chat', 'You cannot open a chat with yourself');

      const dmKey = [userId, target.id].sort().join(':');
      const existing = await db.select({ id: chats.id }).from(chats).where(eq(chats.dmKey, dmKey)).limit(1);
      const existingChat = existing[0];
      if (existingChat) return summaryFor(existingChat.id, userId);

      const chatId = await db.transaction(async (tx) => {
        const inserted = await tx
          .insert(chats)
          .values({ type: 'private', dmKey, createdBy: userId })
          .returning({ id: chats.id });
        const chat = inserted[0];
        if (!chat) throw new Error('Could not create chat');
        await tx.insert(chatMembers).values([
          { chatId: chat.id, userId, role: 'member' },
          { chatId: chat.id, userId: target.id, role: 'member' },
        ]);
        return chat.id;
      });
      return summaryFor(chatId, userId);
    },

    async listChats(userId) {
      const rows = await db
        .select({ id: chats.id })
        .from(chats)
        .innerJoin(chatMembers, eq(chatMembers.chatId, chats.id))
        .where(eq(chatMembers.userId, userId));
      const summaries = await Promise.all(rows.map((row) => summaryFor(row.id, userId)));
      return summaries.sort((a, b) => {
        const at = a.lastMessage?.createdAt ?? a.updatedAt;
        const bt = b.lastMessage?.createdAt ?? b.updatedAt;
        return bt.localeCompare(at);
      });
    },

    async listMessages(userId, chatId, before, limit) {
      await assertMember(chatId, userId);
      const conditions = [eq(messages.chatId, chatId)];
      if (before) conditions.push(lt(messages.createdAt, new Date(before)));
      const rows = await db
        .select({
          id: messages.id,
          chatId: messages.chatId,
          senderId: messages.senderId,
          clientMessageId: messages.clientMessageId,
          body: messages.body,
          createdAt: messages.createdAt,
          username: users.username,
          displayName: users.displayName,
          avatarColor: users.avatarColor,
        })
        .from(messages)
        .innerJoin(users, eq(users.id, messages.senderId))
        .where(and(...conditions))
        .orderBy(desc(messages.createdAt))
        .limit(limit);
      return rows.reverse().map(toMessage);
    },

    async sendMessage(userId, chatId, body, clientMessageId) {
      await assertMember(chatId, userId);
      let row: {
        id: string;
        chatId: string;
        senderId: string;
        clientMessageId: string;
        body: string;
        createdAt: Date;
      } | undefined;
      try {
        const inserted = await db
          .insert(messages)
          .values({ chatId, senderId: userId, body, clientMessageId })
          .returning({
            id: messages.id,
            chatId: messages.chatId,
            senderId: messages.senderId,
            clientMessageId: messages.clientMessageId,
            body: messages.body,
            createdAt: messages.createdAt,
          });
        row = inserted[0];
      } catch (error) {
        const code = (error as { code?: string; cause?: { code?: string } }).code ??
          (error as { cause?: { code?: string } }).cause?.code;
        if (code !== '23505') throw error;
        const existing = await db
          .select({
            id: messages.id,
            chatId: messages.chatId,
            senderId: messages.senderId,
            clientMessageId: messages.clientMessageId,
            body: messages.body,
            createdAt: messages.createdAt,
          })
          .from(messages)
          .where(
            and(
              eq(messages.chatId, chatId),
              eq(messages.senderId, userId),
              eq(messages.clientMessageId, clientMessageId),
            ),
          )
          .limit(1);
        row = existing[0];
      }
      if (!row) throw new Error('Could not save message');
      await db.update(chats).set({ updatedAt: new Date() }).where(eq(chats.id, chatId));
      const senderRows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      const sender = senderRows[0];
      if (!sender) throw notFound('User not found');
      return toMessage({
        ...row,
        username: sender.username,
        displayName: sender.displayName,
        avatarColor: sender.avatarColor,
      });
    },

    async memberIds(chatId) {
      const rows = await db
        .select({ userId: chatMembers.userId })
        .from(chatMembers)
        .where(eq(chatMembers.chatId, chatId));
      return rows.map((row) => row.userId);
    },

    async searchUsers(userId, query) {
      const pattern = `%${query}%`;
      const rows = await db
        .select({
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          avatarColor: users.avatarColor,
        })
        .from(users)
        .where(
          and(
            ne(users.id, userId),
            or(ilike(users.username, pattern), ilike(users.displayName, pattern)),
          ),
        )
        .limit(20);
      return rows.map(toChatUser);
    },
  };
}
