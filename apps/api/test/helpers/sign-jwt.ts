import { SignJWT } from 'jose';

/**
 * Test-only secret. Lives entirely inside the test boundary so tests stay
 * green across local Supabase config rotations. The integration test app
 * builds its JWT verifier with this secret; this helper signs tokens with
 * the same secret. Production never sees these values.
 */
export const TEST_JWT_SECRET = 'test-secret-not-for-prod';
export const TEST_SUPABASE_URL = 'http://localhost:54321';

const encodedSecret = () => new TextEncoder().encode(TEST_JWT_SECRET);

export async function signTestJwt(sub: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setIssuer(`${TEST_SUPABASE_URL}/auth/v1`)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(encodedSecret());
}
