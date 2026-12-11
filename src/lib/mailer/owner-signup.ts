import type { FastifyBaseLogger } from 'fastify';
import { ONESEND_ONBOARDING_FROM, createOneSendMailer } from './onesend.js';

const SUBJECT = 'Your NEXORA owner account is ready';

const TEXT = [
  'Your NEXORA owner account has been created.',
  '',
  'Sign in to the dashboard with this address and the password you chose while',
  'setting the account up.',
  '',
  'If you did not create this account, ignore this message.',
].join('\n');

const HTML = [
  '<p>Your NEXORA owner account has been created.</p>',
  '<p>Sign in to the dashboard with this address and the password you chose while setting the account up.</p>',
  '<p>If you did not create this account, ignore this message.</p>',
].join('\n');

export type OwnerSignupStatus = 'skipped' | 'mock' | 'sent' | 'failed';

export interface OwnerSignupResult {
  status: OwnerSignupStatus;
  /** 1Send request id, present only with status `sent`. */
  requestId?: string;
}

export interface OwnerSignupMailerDeps {
  /** Value of `ONESEND_KEY`. Defaults to `process.env.ONESEND_KEY`. */
  apiKey?: string;
  /**
   * Value of `ONESEND_SIGNUP_EMAILS_ENABLED`. Defaults to false, so the live request
   * path sends no email until an operator switches the adapter on.
   */
  enabled?: boolean;
  from?: string;
  /** Test seam. Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'warn'>;
}

export interface OwnerSignupMailer {
  /** True only with the switch on and a usable key. */
  readonly liveEnabled: boolean;
  /**
   * Sends the account-created confirmation to the new owner. Never throws and never
   * logs the address: a caller on the request path keeps its answer either way.
   */
  notifyOwnerCreated(input: { email: string }): Promise<OwnerSignupResult>;
}

/**
 * Disabled-by-default 1Send adapter for the owner sign-up confirmation.
 *
 * The NEXORA backend has no other email provider. This adapter stays off unless both
 * `ONESEND_SIGNUP_EMAILS_ENABLED=true` and a real `ONESEND_KEY` are set, so account
 * creation keeps its current behaviour. Without a key it answers `mock` and makes no
 * HTTP call.
 */
export function createOwnerSignupMailer(deps: OwnerSignupMailerDeps): OwnerSignupMailer {
  const client = createOneSendMailer({ apiKey: deps.apiKey, fetchImpl: deps.fetchImpl, logger: deps.logger });
  const from = deps.from ?? ONESEND_ONBOARDING_FROM;
  const switchedOn = deps.enabled === true;

  return {
    liveEnabled: switchedOn && client.mode === 'live',

    async notifyOwnerCreated(input: { email: string }): Promise<OwnerSignupResult> {
      if (!switchedOn) {
        return { status: 'skipped' };
      }

      try {
        const result = await client.sendEmail({
          from,
          to: [input.email],
          subject: SUBJECT,
          text: TEXT,
          html: HTML,
        });

        if (!result.success) {
          // Only the API code is logged, never the answer body or the address.
          deps.logger?.warn({ code: result.code ?? 'unknown' }, 'owner sign-up email was not sent');
          return { status: 'failed' };
        }
        if (result.message === 'mock') {
          return { status: 'mock' };
        }
        deps.logger?.debug('owner sign-up email accepted by 1send');
        return { status: 'sent', requestId: result.message };
      } catch {
        // Delivery errors stay inside the adapter: the caller needs no detail and
        // the response body may hold addresses.
        deps.logger?.warn('owner sign-up email request failed');
        return { status: 'failed' };
      }
    },
  };
}
