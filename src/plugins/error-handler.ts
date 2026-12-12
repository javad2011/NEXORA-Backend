import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { AppError } from '../shared/errors.js';

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const err = error as Error & { statusCode?: number };
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: issue ? `${issue.path.join('.') || 'request'}: ${issue.message}` : 'Request validation failed',
        },
      });
    }
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    const statusCode = typeof err.statusCode === 'number' ? err.statusCode : 500;
    if (statusCode >= 500) {
      request.log.error({ err }, 'request failed');
      return reply.status(500).send({ error: { code: 'internal_error', message: 'Internal server error' } });
    }
    return reply.status(statusCode).send({
      error: { code: 'request_failed', message: err.message || 'Request failed' },
    });
  });
}
