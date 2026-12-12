import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, or } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { DatabaseHandle } from '../../db/client.js';
import { sessions, users } from '../../db/schema.js';
import type { JwtService } from '../../security/jwt.js';
import type { PasswordHasher } from '../../security/password.js';
import { verifyDummyPassword } from '../../security/password.js';
import { createRefreshToken, hashToken } from '../../security/tokens.js';
import { badRequest, conflict, notFound, unauthorized } from '../../shared/errors.js';
import type { LoginBody, RegisterBody } from './auth.schemas.js';

export interface RequestMeta {
  ipAddress: string;
  userAgent: string | null;
}

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  bio: string | null;
  locale: string;
  avatarColor: string;
  createdAt: string;
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: PublicUser;
}

export interface AuthServiceDeps {
  db: DatabaseHandle['db'];
  env: Pick<
    Env,
    | 'ACCESS_TOKEN_TTL_SECONDS'
    | 'REFRESH_TOKEN_TTL_SECONDS'
    | 'JWT_ACCESS_SECRET'
    | 'JWT_ISSUER'
    | 'JWT_AUDIENCE'
  >;
  hasher: PasswordHasher;
  jwt: JwtService;
}

function toPublicUser(row: typeof users.$inferSelect): PublicUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    email: row.email,
    phone: row.phone,
    bio: row.bio,
    locale: row.locale,
    avatarColor: row.avatarColor,
    createdAt: row.createdAt.toISOString(),
  };
}

function avatarColorFor(username: string): string {
  const palette = ['#5b8def', '#7c5cff', '#18a999', '#e07a5f', '#d1495b', '#3d5a80', '#8a5a44'];
  let hash = 0;
  for (const char of username) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return palette[hash % palette.length] ?? '#5b8def';
}

export interface AuthService {
  register(body: RegisterBody, meta: RequestMeta): Promise<AuthResult>;
  login(body: LoginBody, meta: RequestMeta): Promise<AuthResult>;
  refresh(token: string, meta: RequestMeta): Promise<AuthResult>;
  logout(token: string): Promise<void>;
  me(userId: string): Promise<PublicUser>;
  sessionActive(userId: string, sessionId: string): Promise<boolean>;
}

export function createAuthService(deps: AuthServiceDeps): AuthService {
  const { db, env, hasher, jwt } = deps;

  async function issueSession(userId: string, meta: RequestMeta): Promise<{ refreshToken: string; sessionId: string }> {
    const refreshToken = createRefreshToken();
    const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_SECONDS * 1000);
    const inserted = await db
      .insert(sessions)
      .values({
        userId,
        familyId: randomUUID(),
        refreshHash: hashToken(refreshToken),
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
        expiresAt,
      })
      .returning({ id: sessions.id });
    const sessionId = inserted[0]?.id;
    if (!sessionId) throw new Error('Could not create session');
    return { refreshToken, sessionId };
  }

  async function buildResult(user: typeof users.$inferSelect, meta: RequestMeta): Promise<AuthResult> {
    const { refreshToken, sessionId } = await issueSession(user.id, meta);
    const accessToken = await jwt.sign({ userId: user.id, sessionId });
    return {
      accessToken,
      refreshToken,
      expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
      user: toPublicUser(user),
    };
  }

  return {
    async register(body, meta) {
      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(
          or(
            eq(users.username, body.username),
            body.email ? eq(users.email, body.email) : undefined,
            body.phone ? eq(users.phone, body.phone) : undefined,
          ),
        )
        .limit(1);
      if (existing.length > 0) {
        throw conflict('account_exists', 'That username, email, or phone number is already in use');
      }
      const passwordHash = await hasher.hash(body.password);
      const inserted = await db
        .insert(users)
        .values({
          username: body.username,
          email: body.email ?? null,
          phone: body.phone ?? null,
          passwordHash,
          displayName: body.displayName,
          locale: body.locale,
          avatarColor: avatarColorFor(body.username),
        })
        .returning();
      const user = inserted[0];
      if (!user) throw new Error('Could not create user');
      return buildResult(user, meta);
    },

    async login(body, meta) {
      const identifier = body.identifier.trim().toLowerCase();
      const found = await db
        .select()
        .from(users)
        .where(or(eq(users.username, identifier), eq(users.email, identifier), eq(users.phone, body.identifier.trim())))
        .limit(1);
      const user = found[0];
      if (!user) {
        await verifyDummyPassword(hasher, body.password);
        throw unauthorized('invalid_credentials', 'Invalid login details');
      }
      const valid = await hasher.verify(user.passwordHash, body.password);
      if (!valid) throw unauthorized('invalid_credentials', 'Invalid login details');
      await db.update(users).set({ lastSeenAt: new Date() }).where(eq(users.id, user.id));
      return buildResult(user, meta);
    },

    async refresh(token, meta) {
      const tokenHash = hashToken(token);
      const found = await db
        .select()
        .from(sessions)
        .where(
          and(
            eq(sessions.refreshHash, tokenHash),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, new Date()),
          ),
        )
        .limit(1);
      const session = found[0];
      if (!session) throw unauthorized('invalid_refresh', 'Session expired. Sign in again.');

      const userRows = await db.select().from(users).where(eq(users.id, session.userId)).limit(1);
      const user = userRows[0];
      if (!user) throw unauthorized('invalid_refresh', 'Session expired. Sign in again.');

      const nextToken = createRefreshToken();
      const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_SECONDS * 1000);
      await db
        .update(sessions)
        .set({
          refreshHash: hashToken(nextToken),
          expiresAt,
          lastUsedAt: new Date(),
          userAgent: meta.userAgent,
          ipAddress: meta.ipAddress,
        })
        .where(eq(sessions.id, session.id));
      const accessToken = await jwt.sign({ userId: user.id, sessionId: session.id });
      return {
        accessToken,
        refreshToken: nextToken,
        expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
        user: toPublicUser(user),
      };
    },

    async logout(token) {
      await db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(eq(sessions.refreshHash, hashToken(token)));
    },

    async me(userId) {
      const found = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      const user = found[0];
      if (!user) throw notFound('User not found');
      return toPublicUser(user);
    },

    async sessionActive(userId, sessionId) {
      const found = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            eq(sessions.id, sessionId),
            eq(sessions.userId, userId),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, new Date()),
          ),
        )
        .limit(1);
      return found.length > 0;
    },
  };
}

export function assertIdentifier(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw badRequest('invalid_identifier', 'Enter a username, email, or phone number');
  return trimmed;
}
