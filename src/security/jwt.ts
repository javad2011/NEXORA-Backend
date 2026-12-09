import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

export interface JwtServiceOptions {
  secret: string;
  issuer: string;
  audience: string;
  accessTtlSeconds: number;
}

export interface AccessTokenClaims {
  ownerId: string;
  sessionId: string;
}

export interface JwtService {
  signAccessToken(claims: AccessTokenClaims): Promise<string>;
  verifyAccessToken(token: string): Promise<AccessTokenClaims | null>;
}

export function createJwtService(options: JwtServiceOptions): JwtService {
  const key = new TextEncoder().encode(options.secret);

  return {
    signAccessToken(claims) {
      const issuedAt = Math.floor(Date.now() / 1000);
      return new SignJWT({ sid: claims.sessionId, typ: 'access' })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(claims.ownerId)
        .setIssuer(options.issuer)
        .setAudience(options.audience)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + options.accessTtlSeconds)
        .setJti(randomUUID())
        .sign(key);
    },
    async verifyAccessToken(token) {
      try {
        const { payload } = await jwtVerify(token, key, {
          issuer: options.issuer,
          audience: options.audience,
          algorithms: ['HS256'],
        });
        if (payload.typ !== 'access' || typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
          return null;
        }
        return { ownerId: payload.sub, sessionId: payload.sid };
      } catch {
        return null;
      }
    },
  };
}
