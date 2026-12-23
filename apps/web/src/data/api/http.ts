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

/**
 * The API answered with an error. `code` is the `error` field of its answer
 * ("business_unit_not_found"). `payload` is the whole answer, for the few
 * errors that say more than their code (how many PIN tries are left).
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly payload: unknown

  constructor(status: number, code: string, payload: unknown = null) {
    super(`The server answered ${status} (${code}).`)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.payload = payload
  }
}

/**
 * Headers a request carries beside the signed-in user's token. The till app
 * (apps/till) sends the staff session of whoever stands at the tablet this way.
 * A value here is never logged and never put in an address.
 */
export interface RequestOptions {
  headers?: Record<string, string>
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

async function request<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body: unknown, options: RequestOptions): Promise<T> {
  const { data } = await supabase().auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new NotSignedInError()

  const response = await fetch(path, {
    method,
    headers: {
      ...options.headers,
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  if (response.status === 401) {
    // The server refused the session. Forget it here as well, so the app does not keep asking with it.
    await supabase().auth.signOut({ scope: 'local' })
    throw new NotSignedInError()
  }

  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, errorCodeOf(payload), payload)
  return payload as T
}

export const apiGet = <T>(path: string, options: RequestOptions = {}): Promise<T> => request<T>('GET', path, undefined, options)

/** A POST always carries a JSON body; the API's action routes accept an empty object. */
export const apiPost = <T>(path: string, body: unknown = {}, options: RequestOptions = {}): Promise<T> =>
  request<T>('POST', path, body, options)

/** A PATCH carries the fields to change; the API leaves the others as they are. */
export const apiPatch = <T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> => request<T>('PATCH', path, body, options)

/** A PUT writes the whole of what it names: the API replaces what was there. */
export const apiPut = <T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> => request<T>('PUT', path, body, options)
