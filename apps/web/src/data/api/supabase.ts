import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/**
 * Sign-in goes through Supabase Auth, which is also what the API checks every
 * request against. This file is the only place that creates the client.
 *
 * Only the public ("anon") key is used here. The service role key never
 * belongs in a browser.
 */

/** Thrown when the page was built or started without its two settings. */
export class BackendNotConfiguredError extends Error {
  constructor() {
    super('VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are not set. See apps/web/.env.example.')
    this.name = 'BackendNotConfiguredError'
  }
}

export const backendConfigured = (): boolean => Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY)

let client: SupabaseClient | null = null

/** The client, created on first use. It keeps the session in the browser and renews it before it expires. */
export function supabase(): SupabaseClient {
  if (client) return client
  const url = import.meta.env.VITE_SUPABASE_URL
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY
  if (!url || !anonKey) throw new BackendNotConfiguredError()
  client = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  })
  return client
}
