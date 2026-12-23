/**
 * The only door into src/data. Screens, the shell and `core` import from
 * "@/data/repositories" and nowhere else (enforced by lint).
 *
 * In the original frontend these functions answer from sample data generated
 * in the browser. Here every one of them asks the API: a function is added to
 * this folder when the backend for it exists, together with the screens that
 * use it. Nothing in this app runs on sample data.
 */
export * from './desk'
export * from './entitlements'
export * from './errors'
export * from './exceptions'
export * from './found-items'
export * from './group'
export * from './hotel'
export * from './hotel-setup'
export * from './links'
export * from './minibar'
export * from './organization'
export * from './restaurant'
export * from './sales'
export * from './session'
export * from './tasks'
export * from './team'
export * from './users'
