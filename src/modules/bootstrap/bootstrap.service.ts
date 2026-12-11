import { eq } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { isUniqueViolation } from '../../db/errors.js';
import { bootstrapState, owners } from '../../db/schema.js';
import type { PasswordHasher } from '../../security/password.js';
import { safeEqual } from '../../security/tokens.js';
import { forbidden, notFound } from '../../shared/errors.js';
import type { RequestMeta } from '../../shared/request-meta.js';
import type { AuditService } from '../audit/audit.service.js';
import type { SessionService } from '../auth/session.service.js';
import type { OwnerSignupMailer } from '../../lib/mailer/owner-signup.js';

export interface BootstrapServiceDeps {
  db: Database;
  env: Pick<Env, 'BOOTSTRAP_TOKEN'>;
  hasher: PasswordHasher;
  audit: AuditService;
  sessions: SessionService;
  /**
   * Optional 1Send sign-up confirmation. It is off unless the operator sets
   * `ONESEND_SIGNUP_EMAILS_ENABLED=true`, and it never throws.
   */
  ownerMailer?: Pick<OwnerSignupMailer, 'notifyOwnerCreated'>;
}

export type BootstrapService = ReturnType<typeof createBootstrapService>;

export function createBootstrapService(deps: BootstrapServiceDeps) {
  const { db, env, hasher, audit, sessions, ownerMailer } = deps;

  async function isCompleted(): Promise<boolean> {
    const state = await db.select({ id: bootstrapState.id }).from(bootstrapState).limit(1);
    if (state.length > 0) {
      return true;
    }
    const existingOwners = await db.select({ id: owners.id }).from(owners).limit(1);
    return existingOwners.length > 0;
  }

  async function insertFirstOwner(email: string, passwordHash: string): Promise<{ id: string; email: string }> {
    try {
      return await db.transaction(async (tx) => {
        await tx.insert(bootstrapState).values({ id: 1 });
        const inserted = await tx
          .insert(owners)
          .values({ email, passwordHash })
          .returning({ id: owners.id, email: owners.email });
        const owner = inserted[0];
        if (!owner) {
          throw new Error('Owner insert returned no row');
        }
        await tx.update(bootstrapState).set({ ownerId: owner.id }).where(eq(bootstrapState.id, 1));
        return owner;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw notFound();
      }
      throw error;
    }
  }

  async function createFirstOwner(
    input: { email: string; password: string; providedToken: string | undefined },
    meta: RequestMeta,
  ) {
    const configuredToken = env.BOOTSTRAP_TOKEN;
    if (!configuredToken || (await isCompleted())) {
      throw notFound();
    }

    if (!input.providedToken || !safeEqual(input.providedToken, configuredToken)) {
      await audit.record({
        action: 'bootstrap.rejected',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      throw forbidden('invalid_bootstrap_token', 'Invalid bootstrap token');
    }

    const passwordHash = await hasher.hash(input.password);

    const created = await insertFirstOwner(input.email, passwordHash);

    await audit.record({
      action: 'bootstrap.owner_created',
      ownerId: created.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    await ownerMailer?.notifyOwnerCreated({ email: created.email });
    return created;
  }

  async function recoverOwner(
    input: { email: string; password: string; providedToken: string | undefined },
    meta: RequestMeta,
  ) {
    const configuredToken = env.BOOTSTRAP_TOKEN;
    if (!configuredToken) {
      throw notFound();
    }

    if (!input.providedToken || !safeEqual(input.providedToken, configuredToken)) {
      await audit.record({
        action: 'bootstrap.rejected',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      throw forbidden('invalid_bootstrap_token', 'Invalid bootstrap token');
    }

    const existingOwners = await db.select().from(owners);
    if (existingOwners.length === 0) {
      throw notFound();
    }
    if (existingOwners.length > 1) {
      throw forbidden('ambiguous_owner', 'Multiple owners exist; recovery is not automatic');
    }

    const owner = existingOwners[0];
    if (!owner) {
      throw notFound();
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    if (owner.email !== normalizedEmail) {
      await audit.record({
        action: 'bootstrap.rejected',
        ownerId: owner.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { reason: 'email_mismatch' },
      });
      throw forbidden('invalid_credentials', 'Email does not match the owner account');
    }

    const passwordHash = await hasher.hash(input.password);

    await db
      .update(owners)
      .set({
        passwordHash,
        failedLoginCount: 0,
        lockedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(owners.id, owner.id));

    await sessions.revokeAllForOwner(owner.id);

    await audit.record({
      action: 'bootstrap.owner_recovered',
      ownerId: owner.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { id: owner.id, email: owner.email };
  }

  return { isCompleted, createFirstOwner, recoverOwner };
}