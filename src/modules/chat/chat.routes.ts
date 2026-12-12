import type { FastifyInstance } from 'fastify';
import type { AuthGuard } from '../../plugins/auth-guard.js';
import { requireAuth } from '../../plugins/auth-guard.js';
import type { ChatService } from './chat.service.js';
import type { RealtimeHub } from './realtime.js';
import {
  chatIdParamSchema,
  createChatBodySchema,
  messageQuerySchema,
  sendMessageBodySchema,
  userSearchQuerySchema,
} from './chat.schemas.js';

export interface ChatRoutesDeps {
  chats: ChatService;
  realtime: RealtimeHub;
  authenticate: AuthGuard;
}

export function registerChatRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  const protectedRoute = { preHandler: deps.authenticate, config: { requireAuth: true } };

  app.post('/api/v1/chats', protectedRoute, async (request, reply) => {
    const { userId } = requireAuth(request);
    const body = createChatBodySchema.parse(request.body);
    const chat = await deps.chats.openPrivateChat(userId, body.username);
    if (chat.otherUser) {
      deps.realtime.sendToUser(chat.otherUser.id, { type: 'chat', chat: { ...chat, otherUser: null } });
    }
    return reply.status(201).send({ chat });
  });

  app.get('/api/v1/chats', protectedRoute, async (request) => {
    const { userId } = requireAuth(request);
    return { chats: await deps.chats.listChats(userId) };
  });

  app.get('/api/v1/chats/:chatId/messages', protectedRoute, async (request) => {
    const { userId } = requireAuth(request);
    const { chatId } = chatIdParamSchema.parse(request.params);
    const query = messageQuerySchema.parse(request.query);
    return { messages: await deps.chats.listMessages(userId, chatId, query.before, query.limit) };
  });

  app.post('/api/v1/chats/:chatId/messages', protectedRoute, async (request, reply) => {
    const { userId } = requireAuth(request);
    const { chatId } = chatIdParamSchema.parse(request.params);
    const body = sendMessageBodySchema.parse(request.body);
    const message = await deps.chats.sendMessage(userId, chatId, body.body, body.clientMessageId);
    const members = await deps.chats.memberIds(chatId);
    deps.realtime.sendToUsers(members, { type: 'message', message });
    return reply.status(201).send({ message });
  });

  app.get('/api/v1/users/search', protectedRoute, async (request) => {
    const { userId } = requireAuth(request);
    const query = userSearchQuerySchema.parse(request.query);
    return { users: await deps.chats.searchUsers(userId, query.q) };
  });
}
