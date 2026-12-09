import { describe, expect, it } from 'vitest';
import { createJwtService } from '../../src/security/jwt.js';

const base = {
  secret: 'unit-test-secret-0123456789abcdef0123456789',
  issuer: 'nexora-test',
  audience: 'nexora-test-dashboard',
  accessTtlSeconds: 900,
};

describe('jwt service', () => {
  const claims = { ownerId: '11111111-1111-4111-8111-111111111111', sessionId: '22222222-2222-4222-8222-222222222222' };

  it('signs and verifies an access token', async () => {
    const jwt = createJwtService(base);
    const token = await jwt.signAccessToken(claims);
    expect(await jwt.verifyAccessToken(token)).toEqual(claims);
  });

  it('rejects a token signed with another secret', async () => {
    const token = await createJwtService(base).signAccessToken(claims);
    const other = createJwtService({ ...base, secret: 'another-unit-test-secret-0123456789abcdef0123' });
    expect(await other.verifyAccessToken(token)).toBeNull();
  });

  it('rejects a token for another audience or issuer', async () => {
    const token = await createJwtService(base).signAccessToken(claims);
    expect(await createJwtService({ ...base, audience: 'someone-else' }).verifyAccessToken(token)).toBeNull();
    expect(await createJwtService({ ...base, issuer: 'someone-else' }).verifyAccessToken(token)).toBeNull();
  });

  it('rejects an expired token', async () => {
    const jwt = createJwtService({ ...base, accessTtlSeconds: -120 });
    const token = await jwt.signAccessToken(claims);
    expect(await jwt.verifyAccessToken(token)).toBeNull();
  });

  it('rejects garbage and tampered tokens', async () => {
    const jwt = createJwtService(base);
    expect(await jwt.verifyAccessToken('not-a-jwt')).toBeNull();
    const token = await jwt.signAccessToken(claims);
    const [header, payload, signature] = token.split('.');
    const tampered = `${header}.${payload}.${(signature ?? '').slice(0, -2)}xx`;
    expect(await jwt.verifyAccessToken(tampered)).toBeNull();
  });
});
