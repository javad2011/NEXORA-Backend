import type { FastifyBaseLogger } from 'fastify';
import { ApiException, Svix } from 'svix';
import type { MessageOut } from 'svix';
import { assertValidWebhookEvent } from './events.js';
import type { WebhookEvent } from './events.js';

export interface WebhookSenderDeps {
  /** Value of `SVIX_API_KEY`. When empty, the sender is disabled and events are skipped. */
  apiKey: string | undefined;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'error'>;
}

export interface WebhookSender {
  /** False when no `SVIX_API_KEY` is configured. */
  readonly enabled: boolean;
  /** Sends the event and waits for Svix to accept it. Returns null when the sender is disabled. */
  send(event: WebhookEvent): Promise<MessageOut | null>;
  /** Sends the event without blocking the caller and logs failures. Use this in request handlers. */
  notify(event: WebhookEvent): void;
}

/**
 * Sends NEXORA events through Svix.
 *
 * Svix delivers each message to every endpoint the customer registered, signs
 * it with the endpoint secret (Standard Webhooks headers `webhook-id`,
 * `webhook-timestamp` and `webhook-signature`), retries failed deliveries with
 * backoff and keeps the delivery log. The customer id is the Svix application
 * uid, so the application is created with the first event.
 */
export function createWebhookSender(deps: WebhookSenderDeps): WebhookSender {
  const { apiKey, logger } = deps;
  const client = apiKey ? new Svix(apiKey) : null;

  async function send(event: WebhookEvent): Promise<MessageOut | null> {
    assertValidWebhookEvent(event);

    if (!client) {
      logger?.debug({ eventId: event.id, eventType: event.type }, 'SVIX_API_KEY is not set; webhook skipped');
      return null;
    }

    try {
      return await client.message.create(
        event.subscriberId,
        {
          eventType: event.type,
          eventId: event.id,
          payload: {
            id: event.id,
            type: event.type,
            occurredAt: event.occurredAt,
            data: event.data,
          },
          application: { name: event.subscriberId, uid: event.subscriberId },
        },
        { idempotencyKey: `nexora-${event.id}` },
      );
    } catch (error) {
      if (error instanceof ApiException) {
        throw new Error(
          `Svix rejected webhook ${event.id} (${event.type}) for ${event.subscriberId}: ${error.code} ${error.message}`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  return {
    enabled: client !== null,
    send,
    notify(event) {
      void send(event).catch((error: unknown) => {
        logger?.error(
          { eventId: event.id, eventType: event.type, err: error },
          'Failed to send webhook event',
        );
      });
    },
  };
}
