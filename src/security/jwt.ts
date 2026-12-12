import { SignJWT, jwtVerify } from 'jose';

export interface AccessClaims {
  userId: string;
  sessionId: string;
}

export interface JwtService {
  sign(claims: AccessClaims): Promise<string>;
  verify(token: string): Promise<AccessClaims | null>;
}

export interface JwtOptions {
  secret: string;
  issuer: string;
  audience: string;
  accessTtlSeconds: number;
}

export function createJwtService(options: JwtOptions): JwtService {
  const key = new TextEncoder().encode(options.secret);
  return {
    async sign(claims) {
      return new SignJWT({ sid: claims.sessionId })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(claims.userId)
        .setIssuer(options.issuer)
        .setAudience(options.audience)
        .setIssuedAt()
        .setExpirationTime(`${options.accessTtlSeconds}s`)
        .sign(key);
    },
    async verify(token) {
      try {
        const result = await jwtVerify(token, key, {
          issuer: options.issuer,
          audience: options.audience,
        });
        const userId = result.payload.sub;
        const sessionId = result.payload.sid;
        if (typeof userId !== 'string' || typeof sessionId !== 'string') return null;
        return { userId, sessionId };
      } catch {
        return null;
      }
    },
  };
}
