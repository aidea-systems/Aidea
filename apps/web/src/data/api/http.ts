import { supabase } from './supabase'

/**
 * Requests to the API. Every repository function that reads or changes real
 * data goes through `apiGet` or `apiPost`: they attach the signed-in user's
 * token and turn an error answer into a typed error.
 *
 * Addresses are relative ("/v1/organization"): the page and the API are
 * reached through one origin (the dev server passes /v1 on; see vite.config.ts).
 *
 * The token is never logged and never put in an address.
 */

/** The API answered with an error. `code` is the `error` field of its answer ("business_unit_not_found"). */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super(`The server answered ${status} (${code}).`)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

/** Nobody is signed in, or the server no longer accepts the session. The shell returns to the sign-in screen. */
export class NotSignedInError extends Error {
  constructor() {
    super('Nobody is signed in.')
    this.name = 'NotSignedInError'
  }
}

const errorCodeOf = (payload: unknown): string =>
  typeof payload === 'object' && payload !== null && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'unknown_error'

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const { data } = await supabase().auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new NotSignedInError()

  const response = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  if (response.status === 401) {
    // The server refused the session. Forget it here as well, so the app does not keep asking with it.
    await supabase().auth.signOut({ scope: 'local' })
    throw new NotSignedInError()
  }

  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, errorCodeOf(payload))
  return payload as T
}

export const apiGet = <T>(path: string): Promise<T> => request<T>('GET', path)

/** A POST always carries a JSON body; the API's action routes accept an empty object. */
export const apiPost = <T>(path: string, body: unknown = {}): Promise<T> => request<T>('POST', path, body)
