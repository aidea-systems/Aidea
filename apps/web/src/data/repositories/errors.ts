import { ApiError } from '../api/http'

/**
 * A write that the server refused, with a message written for the person
 * who asked for it. The screens show `message` as it is (`actionMessage` in
 * modules/shared); anything that is not an ActionError gets a general
 * sentence there.
 *
 * In the original frontend the sample-data store threw these. Here a
 * repository function throws one when the API refuses for a reason a person
 * can act on.
 */
export class ActionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ActionError'
  }
}

/** What to say when the server refuses because the signed-in user's role does not include the action. */
export const NOT_PERMITTED = 'Your role does not include this. Nothing was changed.'

/**
 * Runs a request and turns the refusals in `sentences` into ActionErrors.
 * `sentences` maps an error code of the API to what to say; a function gets
 * the server's whole answer, for a sentence that names a number or a status.
 * A refusal because of the user's role gets one sentence of its own, whatever the request. Any other failure is
 * passed on untouched.
 */
export async function withSentences<T>(request: () => Promise<T>, sentences: Readonly<Record<string, string | ((payload: Record<string, unknown>) => string)>>): Promise<T> {
  try {
    return await request()
  } catch (error) {
    if (error instanceof ApiError && Object.hasOwn(sentences, error.code)) {
      const sentence = sentences[error.code]
      const payload = typeof error.payload === 'object' && error.payload !== null ? (error.payload as Record<string, unknown>) : {}
      if (sentence !== undefined) throw new ActionError(typeof sentence === 'function' ? sentence(payload) : sentence)
    }
    // The server refused because of the role (apps/api, ADR 0026). The screens hide what a role does not
    // include, so this is seen only when a role was taken back while the screen was open.
    if (error instanceof ApiError && error.code === 'not_permitted') throw new ActionError(NOT_PERMITTED)
    throw error
  }
}
