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

export interface BootstrapServiceDeps {
  db: Database;
  env: Pick<Env, 'BOOTSTRAP_TOKEN'>;
  hasher: PasswordHasher;
  audit: AuditService;
}

export type BootstrapService = ReturnType<typeof createBootstrapService>;

export function createBootstrapService(deps: BootstrapServiceDeps) {
  const { db, env, hasher, audit } = deps;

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
    return created;
  }

  return { isCompleted, createFirstOwner };
}
