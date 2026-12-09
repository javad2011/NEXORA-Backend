import { and, eq } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { owners, totpRecoveryCodes } from '../../db/schema.js';
import { decryptString, encryptString } from '../../security/crypto.js';
import { generateRecoveryCodes, hashRecoveryCode } from '../../security/recovery-codes.js';
import { buildOtpauthUri, generateTotpSecret, verifyTotp } from '../../security/totp.js';
import { badRequest, conflict, unauthorized } from '../../shared/errors.js';
import type { RequestMeta } from '../../shared/request-meta.js';
import type { AuditService } from '../audit/audit.service.js';
import { totpContext } from './auth.service.js';

export interface TotpServiceDeps {
  db: Database;
  env: Pick<Env, 'ENCRYPTION_KEY' | 'TOTP_ISSUER'>;
  audit: AuditService;
}

export type TotpService = ReturnType<typeof createTotpService>;

export function createTotpService(deps: TotpServiceDeps) {
  const { db, env, audit } = deps;

  async function loadOwner(ownerId: string) {
    const owner = (await db.select().from(owners).where(eq(owners.id, ownerId)).limit(1))[0];
    if (!owner) {
      throw unauthorized();
    }
    return owner;
  }

  async function beginSetup(ownerId: string, meta: RequestMeta) {
    const owner = await loadOwner(ownerId);
    if (owner.totpEnabled) {
      throw conflict('totp_already_enabled', 'Two-factor authentication is already enabled');
    }
    const secret = generateTotpSecret();
    await db
      .update(owners)
      .set({
        totpPendingSecretEnc: encryptString(secret, env.ENCRYPTION_KEY, totpContext(ownerId)),
        updatedAt: new Date(),
      })
      .where(eq(owners.id, ownerId));
    await audit.record({
      action: 'auth.totp_setup_started',
      ownerId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return {
      secret,
      otpauthUri: buildOtpauthUri({ issuer: env.TOTP_ISSUER, account: owner.email, secret }),
    };
  }

  async function confirmSetup(ownerId: string, code: string, meta: RequestMeta) {
    const owner = await loadOwner(ownerId);
    if (owner.totpEnabled) {
      throw conflict('totp_already_enabled', 'Two-factor authentication is already enabled');
    }
    if (!owner.totpPendingSecretEnc) {
      throw conflict('totp_setup_required', 'Start two-factor setup before confirming');
    }
    const pendingSecret = decryptString(owner.totpPendingSecretEnc, env.ENCRYPTION_KEY, totpContext(ownerId));
    const step = verifyTotp(pendingSecret, code);
    if (step === null) {
      throw badRequest('invalid_totp_code', 'The verification code is not valid');
    }

    const recoveryCodes = generateRecoveryCodes();
    await db.transaction(async (tx) => {
      const updated = await tx
        .update(owners)
        .set({
          totpEnabled: true,
          totpSecretEnc: owner.totpPendingSecretEnc,
          totpPendingSecretEnc: null,
          totpLastUsedStep: step,
          updatedAt: new Date(),
        })
        .where(and(eq(owners.id, ownerId), eq(owners.totpEnabled, false)))
        .returning({ id: owners.id });
      if (updated.length !== 1) {
        throw conflict('totp_already_enabled', 'Two-factor authentication is already enabled');
      }
      await tx.delete(totpRecoveryCodes).where(eq(totpRecoveryCodes.ownerId, ownerId));
      await tx
        .insert(totpRecoveryCodes)
        .values(recoveryCodes.map((recoveryCode) => ({ ownerId, codeHash: hashRecoveryCode(recoveryCode) })));
    });

    await audit.record({
      action: 'auth.totp_enabled',
      ownerId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return { recoveryCodes };
  }

  return { beginSetup, confirmSetup };
}
