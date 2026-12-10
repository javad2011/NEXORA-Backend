import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';

/**
 * Render and other hosts put the real client behind Cloudflare, so the socket address
 * and the last X-Forwarded-For entry are proxy addresses. A host-set header such as
 * `cf-connecting-ip` (or `true-client-ip`) carries the client address and the proxy
 * overwrites it, so a caller cannot spoof it. The value is accepted only if it is an IP.
 */
export function resolveClientIp(request: FastifyRequest, headerName: string | undefined): string {
  if (headerName !== undefined) {
    const raw = request.headers[headerName];
    const first = Array.isArray(raw) ? raw[0] : raw;
    const candidate = first?.split(',')[0]?.trim();
    if (candidate !== undefined && candidate !== '' && isIP(candidate) !== 0) {
      return candidate;
    }
  }
  return request.ip;
}
