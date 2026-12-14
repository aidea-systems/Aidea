/**
 * Is the development bypass on? Both gates are required: not production,
 * and `BI_DEV_AUTH_BYPASS=1` (ADR 0010). `main.ts` refuses to boot when
 * the two contradict each other.
 *
 * Read by the auth plugin, which then invents the caller from
 * `BI_DEV_TENANT_ID` and `BI_DEV_USER_ID`, and by the access check,
 * which then treats that caller as an owner (ADR 0026, decision 9).
 * One function, so the two cannot disagree about whether it is on.
 *
 * Read on each request and not once at start-up, because tests switch
 * it off after the module has loaded.
 */
export function isDevAuthBypassOn(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.BI_DEV_AUTH_BYPASS === '1';
}
