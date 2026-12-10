import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { owners, totpRecoveryCodes } from '../../db/schema.js';
import { decryptString } from '../../security/crypto.js';
import type { PasswordHasher } from '../../security/password.js';
import { hashRecoveryCode } from '../../security/recovery-codes.js';
import { verifyTotp } from '../../security/totp.js';
import type { AppError } from '../../shared/errors.js';
import { badRequest, unauthorized } from '../../shared/errors.js';
import type { RequestMeta } from '../../shared/request-meta.js';
import type { AuditService } from '../audit/audit.service.js';
import type { LoginBody } from './auth.schemas.js';
import type { SessionService, TokenPair } from './session.service.js';

type Owner = typeof owners.$inferSelect;

export interface AuthServiceDeps {
  db: Database;
  env: Pick<Env, 'ENCRYPTION_KEY' | 'LOGIN_MAX_FAILURES' | 'LOGIN_LOCKOUT_SECONDS'>;
  hasher: PasswordHasher;
  sessions: SessionService;
  audit: AuditService;
}

export type AuthService = ReturnType<typeof createAuthService>;

export function totpContext(ownerId: string): string {
  return `totp:${ownerId}`;
}

function invalidCredentials(): AppError {
  return unauthorized('invalid_credentials', 'Invalid credentials');
}

export function createAuthService(deps: AuthServiceDeps) {
  const { db, env, hasher, sessions, audit } = deps;

  async function registerFailure(ownerId: string): Promise<void> {
    await db
      .update(owners)
      .set({
        failedLoginCount: sql`CASE WHEN ${owners.failedLoginCount} + 1 >= ${env.LOGIN_MAX_FAILURES} THEN 0 ELSE ${owners.failedLoginCount} + 1 END`,
        lockedUntil: sql`CASE WHEN ${owners.failedLoginCount} + 1 >= ${env.LOGIN_MAX_FAILURES} THEN now() + (${env.LOGIN_LOCKOUT_SECONDS}::int * interval '1 second') ELSE ${owners.lockedUntil} END`,
        updatedAt: new Date(),
      })
      .where(eq(owners.id, ownerId));
  }

  async function verifyTotpCode(owner: Owner, code: string): Promise<boolean> {
    if (!owner.totpSecretEnc) {
      return false;
    }
    const secret = decryptString(owner.totpSecretEnc, env.ENCRYPTION_KEY, totpContext(owner.id));
    const step = verifyTotp(secret, code);
    if (step === null) {
      return false;
    }
    const updated = await db
      .update(owners)
      .set({ totpLastUsedStep: step })
      .where(
        and(
          eq(owners.id, owner.id),
          sql`(${owners.totpLastUsedStep} IS NULL OR ${owners.totpLastUsedStep} < ${step})`,
        ),
      )
      .returning({ id: owners.id });
    return updated.length === 1;
  }

  async function consumeRecoveryCode(ownerId: string, code: string): Promise<boolean> {
    const updated = await db
      .update(totpRecoveryCodes)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(totpRecoveryCodes.ownerId, ownerId),
          eq(totpRecoveryCodes.codeHash, hashRecoveryCode(code)),
          isNull(totpRecoveryCodes.usedAt),
        ),
      )
      .returning({ id: totpRecoveryCodes.id });
    return updated.length === 1;
  }

  async function login(input: LoginBody, meta: RequestMeta): Promise<TokenPair> {
    const owner = (await db.select().from(owners).where(eq(owners.email, input.email)).limit(1))[0];

    if (!owner) {
      await hasher.verifyAgainstDummy(input.password);
      await audit.record({
        action: 'auth.login_failed',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { reason: 'unknown_account' },
      });
      throw invalidCredentials();
    }

    if (owner.lockedUntil !== null && owner.lockedUntil.getTime() > Date.now()) {
      await hasher.verifyAgainstDummy(input.password);
      await audit.record({
        action: 'auth.login_failed',
        ownerId: owner.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { reason: 'locked' },
      });
      throw invalidCredentials();
    }

    const passwordValid = await hasher.verify(owner.passwordHash, input.password);
    if (!passwordValid) {
      await registerFailure(owner.id);
      await audit.record({
        action: 'auth.login_failed',
        ownerId: owner.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { reason: 'bad_password' },
      });
      throw invalidCredentials();
    }

    if (owner.totpEnabled) {
      if (input.totpCode === undefined && input.recoveryCode === undefined) {
        throw unauthorized('totp_required', 'A second factor is required');
      }
      const secondFactorValid =
        input.totpCode !== undefined
          ? await verifyTotpCode(owner, input.totpCode)
          : await consumeRecoveryCode(owner.id, input.recoveryCode ?? '');
      if (!secondFactorValid) {
        await registerFailure(owner.id);
        await audit.record({
          action: 'auth.login_failed',
          ownerId: owner.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          metadata: { reason: 'bad_second_factor' },
        });
        throw invalidCredentials();
      }
      if (input.recoveryCode !== undefined) {
        await audit.record({
          action: 'auth.recovery_code_used',
          ownerId: owner.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        });
      }
    }

    await db
      .update(owners)
      .set({ failedLoginCount: 0, lockedUntil: null, updatedAt: new Date() })
      .where(eq(owners.id, owner.id));

    const tokens = await sessions.issue(owner.id, meta);
    await audit.record({
      action: 'auth.login_succeeded',
      ownerId: owner.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return tokens;
  }

  async function getProfile(ownerId: string) {
    const owner = (
      await db
        .select({ id: owners.id, email: owners.email, totpEnabled: owners.totpEnabled, createdAt: owners.createdAt })
        .from(owners)
        .where(eq(owners.id, ownerId))
        .limit(1)
    )[0];
    if (!owner) {
      throw unauthorized();
    }
    return { id: owner.id, email: owner.email, totpEnabled: owner.totpEnabled, createdAt: owner.createdAt.toISOString() };
  }

  async function changePassword(
    ownerId: string,
    input: { currentPassword: string; newPassword: string },
    meta: RequestMeta,
  ): Promise<void> {
    const owner = (await db.select().from(owners).where(eq(owners.id, ownerId)).limit(1))[0];
    if (!owner) {
      throw unauthorized();
    }

    if (!(await hasher.verify(owner.passwordHash, input.currentPassword))) {
      await audit.record({
        action: 'auth.password_change_failed',
        ownerId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { reason: 'bad_current_password' },
      });
      throw badRequest('invalid_current_password', 'Current password is incorrect');
    }

    if (await hasher.verify(owner.passwordHash, input.newPassword)) {
      throw badRequest('password_unchanged', 'The new password must be different from the current one');
    }

    const passwordHash = await hasher.hash(input.newPassword);
    await db.update(owners).set({ passwordHash, updatedAt: new Date() }).where(eq(owners.id, ownerId));
    // Every existing session is invalidated: a stolen refresh token stops working.
    await sessions.revokeAllForOwner(ownerId);
    await audit.record({
      action: 'auth.password_changed',
      ownerId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
  }

  return { login, getProfile, changePassword };
}
