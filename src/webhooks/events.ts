import { randomUUID } from 'node:crypto';

/**
 * NEXORA events that customers can subscribe to. The names are sent to Svix as
 * `eventType` and are part of the public contract, so treat them as stable.
 */
export const WEBHOOK_EVENT_TYPES = ['owner.created'] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export type WebhookEventData = Record<string, unknown>;

/** One event from this backend that must reach a customer's endpoints. */
export interface WebhookEvent {
  /** Stable id of the event in NEXORA. Reuse it on retries so consumers can de-duplicate. */
  id: string;
  type: WebhookEventType;
  /**
   * Customer (integration) that receives the event. Used as the Svix
   * application uid, so do not change it once endpoints are registered.
   */
  subscriberId: string;
  /** ISO-8601 time at which the event happened. */
  occurredAt: string;
  data: WebhookEventData;
}

/** Svix allows only these characters in application uids and event ids; event ids must not contain dots. */
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,256}$/u;

export function assertValidWebhookEvent(event: WebhookEvent): void {
  if (!IDENTIFIER_PATTERN.test(event.id)) {
    throw new Error(
      'Webhook event id must be 1-256 characters of letters, digits, "-" and "_" (no dots).',
    );
  }
  if (!IDENTIFIER_PATTERN.test(event.subscriberId)) {
    throw new Error(
      'Webhook subscriber id must be 1-256 characters of letters, digits, "-" and "_" (no dots).',
    );
  }
  if (!(WEBHOOK_EVENT_TYPES as readonly string[]).includes(event.type)) {
    throw new Error(`Unknown webhook event type "${event.type}".`);
  }
  if (Number.isNaN(Date.parse(event.occurredAt))) {
    throw new Error('Webhook event occurredAt must be an ISO-8601 timestamp.');
  }
}

export interface BuildWebhookEventInput {
  type: WebhookEventType;
  subscriberId: string;
  data: WebhookEventData;
  id?: string;
  occurredAt?: string;
}

export function buildWebhookEvent(input: BuildWebhookEventInput): WebhookEvent {
  const event: WebhookEvent = {
    id: input.id ?? `evt_${randomUUID().replaceAll('-', '')}`,
    type: input.type,
    subscriberId: input.subscriberId,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
    data: input.data,
  };
  assertValidWebhookEvent(event);
  return event;
}
