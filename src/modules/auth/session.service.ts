import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { refreshTokens } from '../../db/schema.js';
import type { JwtService } from '../../security/jwt.js';
import { randomToken, sha256Hex } from '../../security/tokens.js';
import { unauthorized } from '../../shared/errors.js';
import type { RequestMeta } from '../../shared/request-meta.js';
import type { AuditService } from '../audit/audit.service.js';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshExpiresAt: string;
}

export interface SessionServiceDeps {
  db: Database;
  jwt: JwtService;
  audit: AuditService;
  env: Pick<Env, 'ACCESS_TOKEN_TTL_SECONDS' | 'REFRESH_TOKEN_TTL_SECONDS'>;
}

export type SessionService = ReturnType<typeof createSessionService>;

type RotationOutcome =
  | { kind: 'rotated'; ownerId: string; familyId: string; refreshToken: string; expiresAt: Date }
  | { kind: 'reuse'; ownerId: string; familyId: string }
  | { kind: 'invalid' };

export function createSessionService(deps: SessionServiceDeps) {
  const { db, jwt, audit, env } = deps;

  function refreshExpiry(): Date {
    return new Date(Date.now() + env.REFRESH_TOKEN_TTL_SECONDS * 1000);
  }

  function toPair(accessToken: string, refreshToken: string, expiresAt: Date): TokenPair {
    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
      refreshExpiresAt: expiresAt.toISOString(),
    };
  }

  async function issue(ownerId: string, meta: RequestMeta): Promise<TokenPair> {
    const familyId = randomUUID();
    const refreshToken = randomToken();
    const expiresAt = refreshExpiry();
    await db.insert(refreshTokens).values({
      ownerId,
      familyId,
      tokenHash: sha256Hex(refreshToken),
      userAgent: meta.userAgent,
      ipAddress: meta.ipAddress,
      expiresAt,
    });
    const accessToken = await jwt.signAccessToken({ ownerId, sessionId: familyId });
    return toPair(accessToken, refreshToken, expiresAt);
  }

  async function rotate(refreshToken: string, meta: RequestMeta): Promise<TokenPair> {
    const tokenHash = sha256Hex(refreshToken);

    const outcome: RotationOutcome = await db.transaction(async (tx) => {
      const claimed = await tx
        .update(refreshTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(refreshTokens.tokenHash, tokenHash),
            isNull(refreshTokens.usedAt),
            isNull(refreshTokens.revokedAt),
            gt(refreshTokens.expiresAt, new Date()),
          ),
        )
        .returning();
      const current = claimed[0];
      if (current) {
        const next = randomToken();
        const expiresAt = refreshExpiry();
        await tx.insert(refreshTokens).values({
          ownerId: current.ownerId,
          familyId: current.familyId,
          tokenHash: sha256Hex(next),
          userAgent: meta.userAgent,
          ipAddress: meta.ipAddress,
          expiresAt,
        });
        return {
          kind: 'rotated',
          ownerId: current.ownerId,
          familyId: current.familyId,
          refreshToken: next,
          expiresAt,
        };
      }

      const existing = (await tx.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, tokenHash)).limit(1))[0];
      if (existing && existing.usedAt !== null) {
        await tx
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.familyId, existing.familyId), isNull(refreshTokens.revokedAt)));
        return { kind: 'reuse', ownerId: existing.ownerId, familyId: existing.familyId };
      }
      return { kind: 'invalid' };
    });

    if (outcome.kind === 'rotated') {
      const accessToken = await jwt.signAccessToken({ ownerId: outcome.ownerId, sessionId: outcome.familyId });
      return toPair(accessToken, outcome.refreshToken, outcome.expiresAt);
    }

    if (outcome.kind === 'reuse') {
      await audit.record({
        action: 'auth.refresh_reuse_detected',
        ownerId: outcome.ownerId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { sessionId: outcome.familyId },
      });
    }
    throw unauthorized('invalid_refresh_token', 'Invalid or expired refresh token');
  }

  async function revokeByRefreshToken(refreshToken: string, meta: RequestMeta): Promise<void> {
    const tokenHash = sha256Hex(refreshToken);
    const existing = (await db.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, tokenHash)).limit(1))[0];
    if (!existing) {
      return;
    }
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.familyId, existing.familyId), isNull(refreshTokens.revokedAt)));
    await audit.record({
      action: 'auth.logout',
      ownerId: existing.ownerId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { sessionId: existing.familyId },
    });
  }

  async function revokeAllForOwner(ownerId: string): Promise<number> {
    const revoked = await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.ownerId, ownerId), isNull(refreshTokens.revokedAt)))
      .returning({ id: refreshTokens.id });
    return revoked.length;
  }

  async function isSessionActive(ownerId: string, familyId: string): Promise<boolean> {
    const rows = await db
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.ownerId, ownerId),
          eq(refreshTokens.familyId, familyId),
          isNull(refreshTokens.revokedAt),
          gt(refreshTokens.expiresAt, new Date()),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  return { issue, rotate, revokeByRefreshToken, isSessionActive, revokeAllForOwner };
}
