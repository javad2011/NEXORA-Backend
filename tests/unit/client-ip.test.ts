import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { resolveClientIp } from '../../src/shared/client-ip.js';

function request(headers: Record<string, string | string[]>, ip = '10.0.0.5'): FastifyRequest {
  return { headers, ip } as unknown as FastifyRequest;
}

describe('resolveClientIp', () => {
  it('uses the socket address when no header is configured', () => {
    expect(resolveClientIp(request({ 'cf-connecting-ip': '203.0.113.9' }), undefined)).toBe('10.0.0.5');
  });

  it('reads the configured header', () => {
    expect(resolveClientIp(request({ 'cf-connecting-ip': '203.0.113.9' }), 'cf-connecting-ip')).toBe('203.0.113.9');
  });

  it('takes the first entry of a list and ignores other headers', () => {
    const headers = { 'true-client-ip': '203.0.113.9, 104.22.17.40', 'cf-connecting-ip': '198.51.100.4' };
    expect(resolveClientIp(request(headers), 'true-client-ip')).toBe('203.0.113.9');
  });

  it('falls back to the socket address when the header is missing or not an IP', () => {
    expect(resolveClientIp(request({}), 'cf-connecting-ip')).toBe('10.0.0.5');
    expect(resolveClientIp(request({ 'cf-connecting-ip': 'not-an-ip' }), 'cf-connecting-ip')).toBe('10.0.0.5');
  });
});
