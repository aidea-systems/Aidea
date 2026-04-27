import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { createJwtVerifier } from './verify-jwt.js';

const SUPABASE_URL = 'http://localhost:54321';
const SECRET = 'unit-test-secret-not-for-prod';
const ISSUER = `${SUPABASE_URL}/auth/v1`;

const encodedSecret = () => new TextEncoder().encode(SECRET);

async function sign(opts: {
  sub?: string;
  issuer?: string;
  audience?: string;
  expiresIn?: string;
  secret?: Uint8Array;
}): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(opts.sub ?? '11111111-1111-1111-1111-111111111111')
    .setIssuer(opts.issuer ?? ISSUER)
    .setAudience(opts.audience ?? 'authenticated')
    .setExpirationTime(opts.expiresIn ?? '5m')
    .sign(opts.secret ?? encodedSecret());
}

describe('createJwtVerifier (HS256 path)', () => {
  const verify = createJwtVerifier({ supabaseUrl: SUPABASE_URL, jwtSecret: SECRET });

  it('verifies a valid token and returns the sub', async () => {
    const token = await sign({ sub: 'user-1' });
    const result = await verify(token);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.sub).toBe('user-1');
    }
  });

  it('rejects tokens with the wrong issuer', async () => {
    const token = await sign({ issuer: 'http://evil.example.com/auth/v1' });
    const result = await verify(token);
    expect(result.ok).toBe(false);
  });

  it('rejects tokens with the wrong audience', async () => {
    const token = await sign({ audience: 'service_role' });
    const result = await verify(token);
    expect(result.ok).toBe(false);
  });

  it('rejects expired tokens', async () => {
    const token = await sign({ expiresIn: '-1s' });
    const result = await verify(token);
    expect(result.ok).toBe(false);
  });

  it('rejects malformed tokens', async () => {
    const result = await verify('not-a-jwt');
    expect(result.ok).toBe(false);
  });

  it('rejects tokens signed with a different secret', async () => {
    const token = await sign({ secret: new TextEncoder().encode('different-secret') });
    const result = await verify(token);
    expect(result.ok).toBe(false);
  });

  it('rejects tokens with an empty sub', async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience('authenticated')
      .setExpirationTime('5m')
      .sign(encodedSecret());
    const result = await verify(token);
    expect(result.ok).toBe(false);
  });
});
