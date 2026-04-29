# ADR 0014: Read-side conventions (pagination, search, filtering)

**Status:** Accepted
**Date:** 2026-04-29

## Context

Session 1.2b introduces the first listing/search endpoints in the codebase: `GET /v1/parties` (filterable, paginated, searchable) and `GET /v1/parties/:id`. Every entity from this point forward — Account, BankAccount, Invoice, Payment, SourceRecord — needs the same kinds of read endpoints, and the conventions chosen now propagate to all of them. Settling them in one ADR — before any read-side code lands — produces consistency and prevents per-entity drift.

Several decisions interact:

- **Pagination shape.** Offset vs. cursor; if cursor, what's encoded in it; how clients construct or carry it across requests.
- **Search semantics.** Exact match, prefix, substring, full-text, fuzzy. Minimum query length. How results are ordered relative to the un-searched listing.
- **Filter semantics.** How present-vs-absent is distinguished, and how multiple filters compose. Booleans specifically need a tri-state model (true, false, absent) rather than the JS-default coercion of "missing == false."
- **Default exclusions.** Listings that include every row are rarely what callers want. Inactive rows, system-construct rows (self-Parties, system Accounts), and the like are usually noise; the question is whether to exclude by default and require opt-in for the rest, or include by default and require opt-out.
- **Repository return shapes.** `Result<T, E>` works well for write operations where domain errors are first-class, but read operations rarely have user-facing failure modes — and forcing every read through `Result` adds boilerplate at every call site for no payoff.
- **jsonb hydration on the read path.** The financial entities carry several jsonb-typed columns (addresses, contacts, bank_accounts, metadata). Those need to be lifted into typed domain shapes when read, and the parsing approach must be consistent.

The first concrete read-side endpoint lands in this session. Without an explicit decision, the first implementation becomes the convention by default.

## Decision

### Cursor-based pagination with composite tiebreaker

Listings paginate forward via opaque cursors, not numeric offsets. Each cursor encodes `(primary_sort_value, id)` so ordering is total even when multiple rows share the primary sort value. Queries take the form:

```sql
WHERE (primary_sort_value, id) > (cursor.primary, cursor.id)
ORDER BY primary_sort_value, id
LIMIT n
```

The composite tuple comparison is row-value comparison: `(a, b) > (x, y)` is true when `a > x`, or when `a = x` and `b > y`. This gives stable ordering across pages even when multiple rows share `primary_sort_value`, without requiring `primary_sort_value` to be unique.

Cursors are opaque base64url-encoded JSON. Clients receive `nextCursor` from a response and pass it back as `?cursor=...` on the next request; clients never construct cursors. Each endpoint declares its own cursor shape (the `(primary_sort_value, id)` columns differ per entity), so cursors from one endpoint are not portable to another. A cursor that fails to decode or doesn't match the expected shape is rejected with 400.

Default page size is 50; maximum is 200; configurable per-request via `?limit=`. Forward-only navigation in v1: there is no `prevCursor`. Backward navigation is a future concern when a real consumer needs it.

### ILIKE with `pg_trgm` for substring search

Listings that support a `?search=` parameter use `ILIKE '%q%'` against the searchable columns, with a trigram GIN index backing the query. The query expression for Party is:

```sql
(legal_name ILIKE '%q%' OR display_name ILIKE '%q%')
```

The trigram GIN index over the same columns makes this index-friendly for queries of length ≥ 2.

An absent `search` parameter applies no search filter; a present `search` parameter must be at least 2 characters or the request is rejected with 400. "If you send the param, it must be useful." The Zod schema captures this naturally: `search: z.string().min(2).optional()` — optional, but when present must be ≥ 2 chars. A runtime assertion in the repository entry point defends against bypass: a programmatic caller passing a sub-2-char `search` to the repository directly throws a programmer-error.

There is no relevance ranking in v1. Results are ordered by the same default sort as the un-searched listing (the ORDER BY clause does not change when `?search=` is present). Future enhancement to relevance ranking via `similarity()` is a backlog concern when a real consumer asks for it.

User-supplied search text is escaped for the LIKE pattern: `\`, `_`, and `%` are escaped before being embedded in `%...%`. Without this, `%` becomes a wildcard and a search for `100% pure` would degrade to a much broader pattern.

### Tri-state boolean filters; AND across filters

Filters are tri-state: `?isCustomer=true|false|<absent>`. Present-`true` filters in (only customers); present-`false` filters in only non-customers; absent applies no constraint. This generalizes to all entity listings — Account.is_postable, Invoice.status (not boolean but same present/absent pattern), etc.

Multiple filters AND together. `?isCustomer=true&isSupplier=true` returns parties matching both flags. There is no OR-across-filters in v1; if a caller wants the union, they make multiple requests and merge client-side. Multi-clause OR semantics are a backlog concern when a real consumer asks for them.

### Default exclusions (active-only and system-construct)

Listings exclude two categories of rows by default:

1. **Inactive rows.** `is_active = false` rows are excluded by default. An explicit `?includeInactive=true` flag opts in. This is the convention captured in CLAUDE.md ("List endpoints filter to is_active = true by default") formalized here for every entity. Reasoning: deactivated rows exist for audit and historical reference (per ADR 0009), but in normal listings they are noise. Requiring opt-in for inactive rows mirrors the deactivation contract — once you flip an entity off, it doesn't reappear in default queries.

2. **System-construct rows.** Rows that exist for system-internal reasons rather than as user-managed counterparties are excluded by default. For Parties, this is the self-Party of each LegalEntity (created together with the LegalEntity, owned by its lifecycle). An explicit `?includeSelf=true` flag opts in. Future entities will follow the same pattern: system Accounts (closing accounts, retained-earnings buckets) excluded by default with a similar opt-in flag; system SourceRecords (synthetic opening-balance imports) likewise.

Both exclusions are admin-tooling escape hatches. End-user UIs never set them; system-management screens may.

Repository APIs reflect this at the type layer: filters carry `includeInactive?: boolean` and `includeSelf?: boolean` (default `false`), and the WHERE clause translates them at the query construction site. There is no separate `findIncludingInactive` method that duplicates a base method's body — composition via filters is simpler than method explosion.

### Repository return shape: `Promise<T | null>` and `Promise<T>`, not `Result`

Repository read operations return:

- `Promise<T | null>` for find-or-not-found queries (`findPartyById`, `findPartyByOib`).
- `Promise<T>` for total operations (`listParties` always returns a `PartyPage`, possibly empty).

Reads do not return `Result<T, E>`. The reasoning: read operations almost never have user-facing failure modes — "not found" is a normal outcome (handled by the `null` case), and infrastructure errors (DB unreachable, schema drift, malformed jsonb that violates a CHECK) are programmer errors that should propagate as thrown exceptions rather than be wrapped. Forcing every read call through `match()` or `isOk()` adds boilerplate at every site for no payoff.

`Result` remains the convention for write operations and for boundary parsers (per ADR 0011) where the failure mode is genuinely user-facing.

### jsonb hydration on the read path: parse, don't cast

Domain types carry typed shapes (`Address`, `Contact`, `BankAccountInfo`, `PartyRelationships`); the DB stores those columns as jsonb. The row → domain mapper does not cast jsonb to the typed shape — it parses, validating structure on the way out. Each typed shape gets a parser that:

- Validates the value is the expected JS shape (object vs. array vs. primitive).
- Validates discriminator fields against their closed sets.
- Validates required fields are present and of the expected primitive type.
- Tail-attaches the brand or discriminator type via `as` once validation succeeds (the parser-tail-attach pattern from `parseOib`).

Failure to validate is a programmer error: a row in the DB has a shape the schema's CHECK constraints should have prevented. The parser throws; this surfaces as a 500 from infrastructure-level error handlers, which is correct ("DB CHECK should have caught this"). Read-side route handlers do not catch parse errors specially.

Loose-shape jsonb columns (`metadata: Record<string, unknown>`, deliberately unstructured per the domain model) get a minimal parser that confirms "it's a plain object" and nothing more.

The same parsing approach applies on the write path when accepting jsonb from external boundaries (HTTP request bodies, adapter payloads); that's the existing two-stage Zod + domain-parser pattern. The novelty here is on the read path: even data the DB produced is parsed structurally, not cast.

## Alternatives considered

**Offset pagination (`?page=2&pageSize=50`).** Rejected. Offset pagination is unstable under concurrent inserts (rows shift between pages as new rows arrive), produces incorrect results for large offsets without a stable sort key (Postgres scans `offset + limit` rows internally), and doesn't compose with future infinite-scroll UIs. Cursor-based pagination is correct under inserts and scales to any size without performance cliffs. The cost — opaque cursors, forward-only — is acceptable for the read endpoints we're building.

**Single-column cursor without tiebreaker.** Rejected. If the primary sort column has duplicates (multiple parties named "Acme"), a cursor encoding only the sort value can either skip rows (pages drop entries that share the boundary value) or repeat them (pages include entries that the previous page already returned), depending on the comparison operator. The composite `(primary_sort_value, id)` cursor with row-value comparison fixes this without adding query complexity.

**Full-text search (`tsvector` + `tsquery`).** Considered. `tsvector` is more powerful than ILIKE — it supports stemming, language-aware tokenization, and relevance ranking — but it's also more invasive (requires per-language config, separate index strategy, different query syntax) and overkill for the substring-match semantics our consumers actually want. ILIKE + trigram is the lightweight option that gets 90% of the value with 10% of the complexity. Full-text is a backlog concern if a real consumer asks for stemming, ranking, or language-aware behavior.

**Embedded relevance ranking via `similarity()`.** Considered. `pg_trgm` exposes `similarity(a, b)` which could rank results by trigram similarity to the query. Rejected for v1 because (a) ordering by similarity changes the cursor's primary sort value, complicating pagination, and (b) the consumers we have — list views, type-ahead — work fine with substring match + alphabetical ordering. Backlog when a real consumer asks.

**Merge filter semantics (`?isCustomer=true` filters in customers but doesn't exclude non-customers).** Rejected. Filters that "narrow" without exhibiting clear inclusion/exclusion semantics are a known UX hazard. Tri-state present/false/absent gives every filter a single, learnable model that composes cleanly across boolean and non-boolean filters.

**Repository errors wrapped in `Result`.** Rejected for read operations. The motivating use case for `Result` is letting callers branch on expected-failure variants (per ADR 0011); for reads, the only "expected failure" is not-found, which `Promise<T | null>` expresses more directly. Wrapping null + N infrastructure errors in `Result<T | null, E>` adds boilerplate at every call site for an outcome the callers don't actually branch on.

**Cast jsonb at the row→domain boundary.** Rejected. A blind `row.addresses as Address[]` would defer shape errors to whatever code first dereferences the value — which could be deep in an HTTP handler producing a 500 with a useless stack. Parsing at the boundary surfaces shape errors at the actual boundary, with a message naming the field and the violation. The cost is a few parser functions; the payoff is errors that point at their cause.

**Include-by-default for inactive rows.** Rejected. Listings that include deactivated rows by default conflict with the deactivation contract from ADR 0009 — once an entity is deactivated, it shouldn't reappear in normal listings as if nothing happened. Active-by-default with explicit opt-in for inactive rows preserves the deactivation semantics; admin tooling that needs to see inactive rows opts in via `?includeInactive=true`.

**Per-method `findIncludingInactive` / `listIncludingDeactivated`.** Considered. Mentioned in CLAUDE.md as one option for surfacing inactive rows. Rejected here in favor of a `filters.includeInactive` flag on the same method: composition via filters is simpler than method explosion, and the type layer encodes the option uniformly across all listings. Methods with the `findIncluding*` prefix can still exist for cases where the include-inactive shape is meaningfully different (e.g., needs a different sort), but they're the exception, not the rule.

## Consequences

**Positive:**
- Read-side semantics are uniform across entities; reading one entity's listing tells you how all of them work.
- Cursor pagination is correct under inserts and scales to any list size.
- Tri-state filters give a single learnable model that handles every present/absent/explicit-no case.
- Default exclusions (inactive, system-construct) keep listings clean for normal use; admin tooling has a documented opt-in.
- Repository return shapes match what callers actually want — `Promise<T | null>` for not-found and `Promise<T>` for totals — without `Result` boilerplate where it wouldn't earn its keep.
- jsonb parsing on the read path catches shape violations at the boundary with named error messages; the alternative would surface them as runtime crashes deep in handler code.

**Negative:**
- Cursors are opaque; clients can't synthesize them. Acceptable: clients shouldn't be encoding pagination state anyway, and the encode/decode helpers are one-time per endpoint.
- Forward-only navigation means clients that need backward paging do extra work (re-fetching from the start, or maintaining their own breadcrumb). Acceptable for v1; backward navigation lands when a real consumer asks.
- Each entity needs structural parsers for each jsonb shape it carries. Boilerplate scales with entity count; mitigated by the parsers being short, isolated, and reviewable in one place per entity.
- The runtime assertion in repositories (`if (filters.search.length < 2) throw`) is belt-and-suspenders next to the API-layer Zod check. Worth it: it catches programmatic-caller bypass and makes the repository's contract explicit rather than implicit.

**Neutral:**
- The convention is project-wide from this ADR onward. Existing code (the `LegalEntity` create endpoint, no listing yet) is not retrofitted; the ADR governs new read operations. When `listLegalEntities` lands, it adopts the conventions verbatim.
- ADR 0014 supplements ADR 0009 (no hard deletes), ADR 0011 (tagged errors), ADR 0012 (branded IDs), and ADR 0013 (update conventions); doesn't replace them.
- Future entity listings (Account, BankAccount, Invoice, Payment) inherit the conventions without re-deciding. The `(primary_sort_value, id)` cursor shape, `?includeInactive=true`/`?includeSelf=true`-style opt-ins, AND'd tri-state filters, ILIKE+trigram search where applicable.
