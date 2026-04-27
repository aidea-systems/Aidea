# `@bi/core/values`

Foundational value types — the small set of types that every other module
depends on. None of these are implemented yet; they will land in a dedicated
session before domain entities can be written.

Planned:

- **`Money`** — integer minor units + `Currency`. All monetary arithmetic
  goes through this. No floats, ever.
- **`Result<T, E>`** — discriminated union for expected failures (`ok(value)`
  / `err(error)`). Used at every domain boundary.
- **`Currency`** — string literal union of ISO 4217 codes from a defined
  supported set (`EUR`, `USD`, `HRK`, `GBP`, `CHF`).
- **`Oib`** — branded type for Croatian tax IDs, with `parseOib` returning
  a `Result<Oib, OibError>` after MOD 11,10 checksum validation.

Pattern for these and any future branded types: parsers return `Result`,
once the value carries the branded type, downstream code trusts it. Don't
re-validate. Don't accept raw strings where a branded type is expected.
See `docs/domain-model.md` for full conventions.
