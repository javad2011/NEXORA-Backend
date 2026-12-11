import { describe, expect, it } from 'vitest';

describe('terminal result schema', () => {
  it('accepts expired and cancelled statuses', async () => {
    const { terminalResultBodySchema } = await import('../../src/modules/devices/device.schemas.js');
    for (const status of ['running', 'completed', 'failed', 'expired', 'cancelled']) {
      const parsed = terminalResultBodySchema.safeParse({ runId: '00000000-0000-4000-8000-000000000000', status });
      expect(parsed.success).toBe(true);
    }
  });

  it('rejects unknown status', async () => {
    const { terminalResultBodySchema } = await import('../../src/modules/devices/device.schemas.js');
    const parsed = terminalResultBodySchema.safeParse({ runId: '00000000-0000-4000-8000-000000000000', status: 'bogus' });
    expect(parsed.success).toBe(false);
  });
});