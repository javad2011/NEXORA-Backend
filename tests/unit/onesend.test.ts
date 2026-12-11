import { describe, expect, it, vi } from 'vitest';
import { createOwnerSignupMailer } from '../../src/lib/mailer/owner-signup.js';
import {
  ONESEND_API_BASE_URL,
  ONESEND_ONBOARDING_FROM,
  OneSendApiError,
  createOneSendMailer,
} from '../../src/lib/mailer/onesend.js';
import type { SendEmailInput } from '../../src/lib/mailer/onesend.js';

// Synthetic fixtures. Neither address belongs to a person or a project.
const SYNTHETIC_TO = 'owner@example.test';
const SYNTHETIC_KEY = 'synthetic-test-key-not-a-secret';

const MESSAGE: SendEmailInput = {
  from: ONESEND_ONBOARDING_FROM,
  to: [SYNTHETIC_TO],
  subject: 'Synthetic test',
  text: 'Synthetic body.',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('1Send mailer', () => {
  it('stays in mock mode and makes no HTTP call without a key', async () => {
    const fetchImpl = vi.fn();
    const mailer = createOneSendMailer({ apiKey: undefined, fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(mailer.mode).toBe('mock');
    await expect(mailer.sendEmail(MESSAGE)).resolves.toEqual({ success: true, message: 'mock' });
    await expect(mailer.getStatus('req_1')).resolves.toMatchObject({ status: 'mock' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('treats the literal key "mock" as mock mode', async () => {
    const fetchImpl = vi.fn();
    const mailer = createOneSendMailer({ apiKey: 'mock', fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(mailer.mode).toBe('mock');
    await expect(mailer.sendEmail(MESSAGE)).resolves.toEqual({ success: true, message: 'mock' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('posts the message to the 1Send send endpoint with the raw key', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ success: true, message: 'req_123' }));
    const mailer = createOneSendMailer({ apiKey: SYNTHETIC_KEY, fetchImpl: fetchImpl as unknown as typeof fetch });

    const result = await mailer.sendEmail(MESSAGE);

    expect(result).toEqual({ success: true, message: 'req_123' });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${ONESEND_API_BASE_URL}/email/send`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe(SYNTHETIC_KEY);
    expect(JSON.parse(String(init.body))).toEqual(MESSAGE);
  });

  it('returns the documented failure shape with its code', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ success: false, error: 'Trial emails are used up', code: 'TRIAL_USED' }, 402));
    const mailer = createOneSendMailer({ apiKey: SYNTHETIC_KEY, fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(mailer.sendEmail(MESSAGE)).resolves.toEqual({
      success: false,
      error: 'Trial emails are used up',
      code: 'TRIAL_USED',
    });
  });

  it('reads the delivery status with the same authorization header', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ success: true, status: 'delivered' }));
    const mailer = createOneSendMailer({ apiKey: SYNTHETIC_KEY, fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(mailer.getStatus('req_123')).resolves.toEqual({ success: true, status: 'delivered' });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${ONESEND_API_BASE_URL}/email/status/req_123`);
    expect((init.headers as Record<string, string>).authorization).toBe(SYNTHETIC_KEY);
  });

  it('raises a typed error on a network failure without logging the address', async () => {
    const warn = vi.fn();
    const fetchImpl = vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED'));
    const mailer = createOneSendMailer({
      apiKey: SYNTHETIC_KEY,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger: { debug: vi.fn(), warn },
    });

    await expect(mailer.sendEmail(MESSAGE)).rejects.toBeInstanceOf(OneSendApiError);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SYNTHETIC_TO);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SYNTHETIC_KEY);
  });
});

describe('owner sign-up mailer', () => {
  it('does nothing while the feature switch is off', async () => {
    const fetchImpl = vi.fn();
    const mailer = createOwnerSignupMailer({ apiKey: SYNTHETIC_KEY, fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(mailer.liveEnabled).toBe(false);
    await expect(mailer.notifyOwnerCreated({ email: SYNTHETIC_TO })).resolves.toEqual({ status: 'skipped' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends the confirmation from the onboarding address when switched on', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ success: true, message: 'req_123' }));
    const mailer = createOwnerSignupMailer({
      apiKey: SYNTHETIC_KEY,
      enabled: true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(mailer.liveEnabled).toBe(true);
    await expect(mailer.notifyOwnerCreated({ email: SYNTHETIC_TO })).resolves.toEqual({
      status: 'sent',
      requestId: 'req_123',
    });

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as SendEmailInput;
    expect(body.from).toBe(ONESEND_ONBOARDING_FROM);
    expect(body.to).toEqual([SYNTHETIC_TO]);
    expect(body.text).toBeDefined();
  });

  it('reports mock mode without an HTTP call when the switch is on but no key is set', async () => {
    const fetchImpl = vi.fn();
    const mailer = createOwnerSignupMailer({ apiKey: '', enabled: true, fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(mailer.liveEnabled).toBe(false);
    await expect(mailer.notifyOwnerCreated({ email: SYNTHETIC_TO })).resolves.toEqual({ status: 'mock' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps delivery errors inside the adapter', async () => {
    const warn = vi.fn();
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ success: false, error: 'Nothing was sent', code: 'ALL_RECIPIENTS_SUPPRESSED' }, 422));
    const mailer = createOwnerSignupMailer({
      apiKey: SYNTHETIC_KEY,
      enabled: true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger: { debug: vi.fn(), warn },
    });

    await expect(mailer.notifyOwnerCreated({ email: SYNTHETIC_TO })).resolves.toEqual({ status: 'failed' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SYNTHETIC_TO);
  });
});
