# ADR 0011: Errors as tagged plain objects, not class hierarchies

**Status:** Accepted
**Date:** 2026-04-29

## Context

ADR 0010 and existing convention establish `Result<T, E>` as the pattern for expected failures. The remaining question is the shape of `E`: are domain errors classes extending a shared base (e.g., `class InvalidCurrencyError extends BiError`) or plain objects with a discriminator field (`{ kind: 'InvalidCurrency'; input: string }`)?

This question recurs at every error-producing boundary: parsers (`Currency`, `Oib`), domain services (posting, validation), adapters (ingestion failures), HTTP middleware (auth errors). Settling it once means every future error type follows the same shape, and `match()`-style consumers work consistently across the codebase.

The first concrete error types land in the next session (`InvalidCurrencyError`, `CurrencyMismatchError`, `OibError`). Without an explicit decision, the first implementation becomes the convention by default.

## Decision

Errors consumed via `Result<T, E>` are **plain objects with a `kind` string discriminator**:

```ts
type InvalidCurrencyError = { kind: 'InvalidCurrency'; input: string };
type CurrencyMismatchError = { kind: 'CurrencyMismatch'; left: Currency; right: Currency };
type OibError =
  | { kind: 'OibInvalidLength'; input: string; length: number }
  | { kind: 'OibInvalidChecksum'; input: string }
  | { kind: 'OibNonDigit'; input: string };
```

Multi-variant errors are expressed as discriminated unions of single-variant tagged objects, not as one type with an enum-typed `kind` and optional fields. Each variant declares exactly the fields it needs.

Errors do not extend a base class. There is no `BiError`. Errors are values, not exceptions.

Throwing remains reserved for genuine programmer errors and invariant violations — e.g., `MissingTenantContextError` (introduced in ADR 0010) is thrown because calling `getCurrentTenantContext()` without a frame is a bug, not an expected failure. The `Error` subclass pattern is acceptable for thrown errors specifically; it is not used for `Result` errors.

`match` is the canonical consumer. For multi-variant errors, callers narrow further with a `switch` on the `kind` discriminator inside the `err` branch, with TypeScript's exhaustiveness checking:

```ts
match(parseOib(input), {
  ok: (oib) => useIt(oib),
  err: (e) => {
    switch (e.kind) {
      case 'OibInvalidLength': return log.warn({ length: e.length }, 'wrong length');
      case 'OibInvalidChecksum': return log.warn('checksum failed');
      case 'OibNonDigit': return log.warn('non-digit characters');
    }
  },
});
```

Conversion from `Result` errors to HTTP responses, thrown exceptions, or other framework-boundary representations is the boundary's responsibility and out of scope for this ADR. A future ADR may codify a convention if needed.

## Alternatives considered

- **Class hierarchy with a shared `BiError` base.** Rejected. Class identity does not survive structured-clone or JSON serialization, so errors traveling across worker boundaries, in event-bus payloads, or in HTTP responses lose their type. `instanceof` is brittle across module boundaries (especially with bundling, dual-package hazards, and worker contexts). The shared base offers no concrete benefit we couldn't get with a `kind` field.

- **Single error type with an enum-typed `kind` and optional fields.** Rejected. `{ kind: 'OibInvalidLength' | 'OibInvalidChecksum' | 'OibNonDigit'; input: string; length?: number }` weakens the type contract — consumers must check `kind` before knowing whether `length` is set. Discriminated unions of single-variant objects let TypeScript narrow correctly inside each branch.

- **Plain `Error` instances with a `cause`-style chain.** Rejected for `Result` errors. `Error` carries stack traces and other runtime baggage that's unnecessary for typed expected failures and that complicates serialization. We do still use `Error` for thrown bugs, where the stack trace is the point.

- **A `BiError` interface (not class) that errors must implement.** Rejected as ceremony without payoff. The `kind` field is the only structural commonality; codifying it as an interface adds nothing beyond what `match` already provides.

## Consequences

**Positive:**
- Errors serialize cleanly. Suitable for outbox event payloads, HTTP responses, log structured-data fields, and worker boundaries without conversion logic.
- `match()` and TypeScript's exhaustiveness checking work straightforwardly on discriminated unions.
- No `instanceof` brittleness; modules can produce and consume errors without sharing class definitions.
- Each error variant declares exactly the fields it carries; no optional-field guessing.

**Negative:**
- No shared behavior on errors — no inherited `toString`, no automatic chaining. When a consumer wants a human-readable representation or wants to wrap a lower-level error, it's a free function (`describeError(e)`) the consumer writes locally, or an explicit field on the variant. Acceptable; we'd rarely want a single shared representation anyway.
- Slightly more typing per error variant (the `kind` literal must be repeated in each constructor). Worth it for the type-narrowing payoff.

**Neutral:**
- Existing conventions still apply: throw `Error` subclasses for programmer bugs (e.g., `MissingTenantContextError`), use tagged plain objects in `Result` for expected failures. The two paths don't conflict.
- Future error types — domain errors (`UnbalancedTransactionError`, `ClosedPeriodError`), adapter errors, posting errors — all follow this shape. ADR 0011 is the project-wide convention from this point forward.
