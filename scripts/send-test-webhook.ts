/**
 * Sends one sample event through Svix:
 *
 *   npm run webhook:test -- <subscriber-id>
 *
 * Loads SVIX_API_KEY from .env (via tsx --env-file). The event shows up in the
 * Svix dashboard and in the delivery log of that application's endpoints.
 */
import { ApiException } from 'svix';
import { buildWebhookEvent } from '../src/webhooks/events.js';
import { createWebhookSender } from '../src/webhooks/svix.js';

const subscriberId = process.argv[2] ?? 'test_customer';

const sender = createWebhookSender({ apiKey: process.env.SVIX_API_KEY });

if (!sender.enabled) {
  console.error('SVIX_API_KEY is not set. Add it to .env (see .env.example) and run again.');
  process.exitCode = 1;
} else {
  const event = buildWebhookEvent({
    type: 'owner.created',
    subscriberId,
    data: { ownerId: 'own_test_123', email: 'owner@example.com' },
  });

  try {
    const message = await sender.send(event);
    console.log(`Svix accepted message ${message?.id} (event ${event.id}) for ${subscriberId}.`);
    console.log('Open the Svix dashboard to see delivery attempts and responses.');
  } catch (error) {
    if (error instanceof ApiException) {
      console.error(`Svix returned ${error.code}: ${error.message}`);
    } else {
      console.error(error instanceof Error ? error.message : error);
    }
    process.exitCode = 1;
  }
}
