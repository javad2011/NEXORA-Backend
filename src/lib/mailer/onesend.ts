import type { FastifyBaseLogger } from 'fastify';

/** 1Send API root. Every call is JSON; see https://1send.dev. */
export const ONESEND_API_BASE_URL = 'https://api.1send.dev';
/** Sends one transactional email: `POST https://api.1send.dev/email/send`. */
export const ONESEND_SEND_URL = 'https://api.1send.dev/email/send';
/**
 * Onboarding sender. Until a domain is verified in the 1Send dashboard this address
 * only delivers to team members and uses the free trial emails.
 */
export const ONESEND_ONBOARDING_FROM = 'hi@onboarding.1send.dev';

/**
 * Error codes with an action: PLAN_REQUIRED and TRIAL_USED (402), MONTHLY_LIMIT,
 * DAILY_LIMIT and HOURLY_LIMIT (429), ALL_RECIPIENTS_SUPPRESSED (422, nothing was
 * sent) and SENDING_PAUSED (403). New codes may arrive, so the field is a string.
 */
export type OneSendErrorCode = string;

export interface SendEmailInput {
  /** Sender address. Use {@link ONESEND_ONBOARDING_FROM} until a domain is verified. */
  from: string;
  to: string[];
  subject: string;
  html?: string;
  text?: string;
}

export interface OneSendSendSuccess {
  success: true;
  /** The request id of the accepted email. */
  message: string;
  /** Suppressed recipients. They are not counted and nothing was sent to them. */
  suppressed?: string[];
}

export interface OneSendSendFailure {
  success: false;
  error: string;
  code?: OneSendErrorCode;
}

export type OneSendSendResult = OneSendSendSuccess | OneSendSendFailure;

/** Status document of GET /email/status/:requestId. The API may add fields. */
export type OneSendStatus = Record<string, unknown> & {
  success?: boolean;
  status?: string;
  error?: string;
  code?: OneSendErrorCode;
};

export class OneSendApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'OneSendApiError';
    this.status = status;
    this.code = code;
  }
}

export interface OneSendMailerDeps {
  /**
   * Value of `ONESEND_KEY`. Defaults to `process.env.ONESEND_KEY`. Absent or `mock`
   * means mock mode: no HTTP call at all.
   */
  apiKey?: string;
  /** API root for the status call. Defaults to {@link ONESEND_API_BASE_URL}. */
  baseUrl?: string;
  timeoutMs?: number;
  /** Test seam. Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Logs status codes only. Recipient addresses, bodies and keys never reach it. */
  logger?: Pick<FastifyBaseLogger, 'debug' | 'warn'>;
}

export interface OneSendMailer {
  /** `mock` when the key is absent or `mock`; `live` otherwise. */
  readonly mode: 'mock' | 'live';
  /** Sends one email, or answers `{ success: true, message: 'mock' }` in mock mode. */
  sendEmail(input: SendEmailInput): Promise<OneSendSendResult>;
  /** Reads the delivery status of one request id. Mock mode answers a fixed status. */
  getStatus(requestId: string): Promise<OneSendStatus>;
}

function parseBody(text: string): unknown {
  if (text.length === 0) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Mock answer that every caller can treat like a real send. */
const MOCK_RESULT: OneSendSendSuccess = { success: true, message: 'mock' };

/**
 * Server-side client for the 1Send transactional email API.
 *
 * The key comes from `ONESEND_KEY` in the server environment (or from `deps.apiKey`
 * in tests) and stays in the `Authorization` header. This module is server-only:
 * no dashboard or other browser bundle imports it. Nothing here reads or logs a payload:
 * only HTTP status codes and API error codes are logged, never addresses or bodies.
 * Mock mode answers without a network call, so local development sends nothing.
 */
export function createOneSendMailer(deps: OneSendMailerDeps): OneSendMailer {
  const {
    apiKey = process.env.ONESEND_KEY,
    baseUrl = ONESEND_API_BASE_URL,
    timeoutMs = 15_000,
    fetchImpl = fetch,
    logger,
  } = deps;
  const trimmedKey = apiKey?.trim() ?? '';
  const mode: 'mock' | 'live' = trimmedKey === '' || trimmedKey === 'mock' ? 'mock' : 'live';

  async function request(url: string, init: RequestInit): Promise<OneSendStatus> {
    if (mode === 'mock') {
      return { success: true, status: 'mock' };
    }

    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers: {
          ...init.headers,
          // 1Send accepts the raw `ses_...` key as well as a Bearer token.
          authorization: trimmedKey,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      logger?.warn({ reason: error instanceof Error ? error.name : 'unknown' }, '1send request failed');
      throw new OneSendApiError(0, 'network_error', '1send request failed');
    }

    const text = await response.text();
    const body = parseBody(text);
    if (body === null || typeof body !== 'object') {
      logger?.warn({ status: response.status }, '1send answered without a JSON body');
      throw new OneSendApiError(response.status, 'invalid_response', '1send answered without a JSON body');
    }
    if (!response.ok) {
      logger?.warn({ status: response.status, code: (body as OneSendSendFailure).code }, '1send rejected the request');
    }
    return body as OneSendStatus;
  }

  return {
    mode,

    async sendEmail(input: SendEmailInput): Promise<OneSendSendResult> {
      if (input.to.length === 0) {
        throw new OneSendApiError(400, 'invalid_recipients', 'to must hold at least one address');
      }
      if (!input.html && !input.text) {
        throw new OneSendApiError(400, 'invalid_body', 'html or text is required');
      }
      if (mode === 'mock') {
        return { ...MOCK_RESULT };
      }

      const body = await request(ONESEND_SEND_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });

      if (body.success === true) {
        logger?.debug('1send accepted the email');
        return body as OneSendSendResult;
      }
      return body as OneSendSendResult;
    },

    async getStatus(requestId: string): Promise<OneSendStatus> {
      return request(`${baseUrl}/email/status/${encodeURIComponent(requestId)}`, { method: 'GET' });
    },
  };
}
