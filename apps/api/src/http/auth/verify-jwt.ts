import { type JWTPayload, createRemoteJWKSet, jwtVerify } from 'jose';

/**
 * JWT verification for the auth middleware.
 *
 * Two verification modes auto-selected by configuration:
 *
 *  - HS256 with a shared secret (`SUPABASE_JWT_SECRET`) — local Supabase's
 *    default and what production typically uses today.
 *  - JWKS (`createRemoteJWKSet`) against `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`
 *    when no shared secret is provided. Forward-looking; lights up if Supabase
 *    moves to asymmetric keys.
 *
 * Issuer and audience are always checked (per ADR 0010). Failures of any kind
 * — bad signature, expired, wrong issuer, wrong audience, malformed — collapse
 * into a single `InvalidJwtError`. The middleware returns a generic 401 to the
 * caller; the specific reason is debug-logged but never returned in the
 * response body.
 */

// Local Result<T, E> here is replaced when @bi/core lands the canonical version.
type Ok<T> = { ok: true; value: T };
type Err<E> = { ok: false; error: E };
type Result<T, E> = Ok<T> | Err<E>;

const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
const err = <E>(error: E): Err<E> => ({ ok: false, error });

export type VerifiedJwtPayload = {
  sub: string;
  raw: JWTPayload;
};

export type InvalidJwtError = { kind: 'invalid_jwt' };

export type JwtVerifier = (token: string) => Promise<Result<VerifiedJwtPayload, InvalidJwtError>>;

export interface VerifyJwtConfig {
  supabaseUrl: string;
  jwtSecret?: string;
}

const SUPABASE_AUDIENCE = 'authenticated';

export function createJwtVerifier(cfg: VerifyJwtConfig): JwtVerifier {
  const issuer = `${cfg.supabaseUrl}/auth/v1`;

  if (cfg.jwtSecret) {
    const secret = new TextEncoder().encode(cfg.jwtSecret);
    return async (token) => {
      try {
        const { payload } = await jwtVerify(token, secret, { issuer, audience: SUPABASE_AUDIENCE });
        return toVerified(payload);
      } catch {
        return err({ kind: 'invalid_jwt' });
      }
    };
  }

  const jwks = createRemoteJWKSet(new URL(`${cfg.supabaseUrl}/auth/v1/.well-known/jwks.json`));
  return async (token) => {
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer, audience: SUPABASE_AUDIENCE });
      return toVerified(payload);
    } catch {
      return err({ kind: 'invalid_jwt' });
    }
  };
}

function toVerified(payload: JWTPayload): Result<VerifiedJwtPayload, InvalidJwtError> {
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    return err({ kind: 'invalid_jwt' });
  }
  return ok({ sub: payload.sub, raw: payload });
}
