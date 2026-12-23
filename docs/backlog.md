# Backlog

Items noticed during sessions that are real but out of scope for the session that found them. Each entry includes:

- **Why it's here** — what was noticed and where (the session report or commit that surfaced it).
- **What it'd take** — rough sketch of the fix; not a full plan.
- **Cost of not fixing** — what gets worse over time if this stays open.
- **Trigger** — when to actually pick it up. "Next time we touch X" is a valid trigger.

When picking up a backlog item, move its full text into the relevant session prompt or ADR draft, and delete it from this file in the same commit. The backlog shrinks; it does not accumulate annotations.

If an item has been here for more than ~5 sessions without being picked up, that's a signal to either do it or admit we're not going to.

---

## Open items

### Static typecheck for test files in `apps/api`

**Why it's here.** Surfaced in Session 0.5 Part 2's report. `tsc --noEmit` for `apps/api` doesn't typecheck the `test/` directory because `rootDir: ./src` conflicts with widening `include`. Vitest typechecks at runtime, so currently a type error in an integration test only surfaces when the test exercises that path.

**What it'd take.** Either (a) split the apps/api tsconfig into build (`tsconfig.build.json` with `rootDir: ./src`) + check (`tsconfig.json` with wider `include` and no `rootDir`) variants and point `pnpm typecheck` at the wider one; (b) add a separate `tsc --noEmit` invocation for the test directory; or (c) enable `vitest --typecheck` (with its own caveats around speed and incomplete coverage).

**Cost of not fixing.** Integration tests are now load-bearing — they prove RLS isolation, which is a security guarantee. Type errors in tests that pass at runtime (because the broken path isn't exercised) are exactly the class of bug that turns a green test suite into a false sense of security.

**Trigger.** Either: (1) before the first integration test that exercises a load-bearing security invariant gets refactored, or (2) if/when a test is found to have been silently broken at the type level, whichever comes first.

---

### `pnpm db:migrate` doesn't auto-load `.env`

**Why it's here.** Surfaced in Session 0.5 Part 2's report. The migration runner reads `DATABASE_URL` from `process.env` directly, so a fresh terminal needs `set -a; source .env; set +a` (or equivalent) before `pnpm db:migrate` works.

**What it'd take.** Either (a) wrap the migrate script in `dotenv-cli` at the package.json level (`"db:migrate": "dotenv -- node ..."`); (b) load `.env` in the migrator entrypoint itself via `dotenv/config`; or (c) leave it manual and document only.

**Cost of not fixing.** Friction for new contributors and for any session that runs migrations against a fresh shell. Not a correctness issue.

**Trigger.** Next time someone touches the migration entrypoint script for any reason, fold this in.

---

### `_test_tenant_scoped does not exist, skipping` NOTICE noise

**Why it's here.** Surfaced in Session 0.5 Part 2's report. The integration test fixture's `drop ... if exists` runs as a pre-create cleanup; Postgres emits a NOTICE that's printed to test output.

**What it'd take.** Set the `postgres-js` client's logger to filter NOTICE level, or pass `connection: { client_min_messages: 'warning' }` for the test client only.

**Cost of not fixing.** Cosmetic. Once you've seen it twice, it disappears.

**Trigger.** Pick up only if test output noise becomes meaningful (e.g., it starts hiding actual warnings).

---

### Drizzle-kit auto-generation broken

**Why it's here.** Surfaced in Session 0.5 Part 1's report; documented as a workaround in CLAUDE.md. drizzle-kit 0.28's loader fails on NodeNext `.js` relative imports in our schema files, so `pnpm db:generate` doesn't work. Migrations and journal entries are hand-written.

**What it'd take.** Upgrade drizzle-kit to a version that fixes the loader, or change the schema file imports to a form drizzle-kit can handle, or accept hand-written migrations as the long-term plan.

**Cost of not fixing.** Hand-writing migrations is more work per migration and more error-prone (the journal format must be kept in sync manually). Acceptable for our current cadence; will chafe more as table count grows.

**Trigger.** Re-test after each drizzle-kit minor/major upgrade. If still broken at >0.32, decide between filing an upstream issue and committing to hand-written long-term.

---

### Currencies with exponent ≠ 2 — revisit `Money.toDebugString`

When adding a currency with exponent ≠ 2 (e.g., JPY exponent 0, KWD exponent 3), revisit `toDebugString` — either extract formatting into a tested helper or accept exponent-0 / exponent-3 test pollution.

---

### Future: `TenantId` brand

**Why it's here.** Surfaced during Session 1.1 planning. `TenantContext.tenantId` is `string`, and the new domain types (`LegalEntity.tenantId`, `Party.tenantId`) match that shape. Branding `TenantId` would let the type system catch confusion between tenant IDs and other UUIDs (user IDs, entity IDs) — and in particular could prevent argument swaps in functions like `withExplicitTenant(tenantId, actorId, ...)`.

**What it'd take.** Brand `TenantId` in `@bi/core/values` with a parser. Migrate `TenantContext.tenantId`, `withExplicitTenant`, the auth-middleware lookup, `app.user_tenant_access` reads in tests, and every domain type currently carrying `tenantId: string`. Probably a single dedicated session because the blast radius covers most of the substrate.

**Cost of not fixing.** Today, anywhere a function takes both `tenantId: string` and `userId: string` it's misuse-friendly — the type system can't catch a swap. The hazard is dormant; it will bite once someone wires a control-plane operation that handles multiple tenant IDs in one frame.

**Trigger.** When a second motivator appears (cross-tenant admin operations, per-tenant audit logs, anything that handles multiple tenant IDs in a single function), or when a misuse incident demonstrates the gap.

---

### Investigate eliminating `dist/`-based inter-package consumption

**Why it's here.** Surfaced repeatedly during Session 1.2a. Currently `@bi/api` reads `@bi/financial`'s compiled `dist/`, so any export change in `@bi/financial` (or `@bi/core` consumed by `@bi/financial`) requires `pnpm --filter <pkg> build` before downstream tests pick it up. Caught two false-test-failures during the session that resolved as soon as the upstream package was rebuilt.

**What it'd take.** Options: (a) TypeScript project references with composite builds and live-source resolution; (b) workspace path resolution pointing consumers at `src/` rather than `dist/`; (c) pre-test build hooks that always rebuild upstream packages before running consumer tests. Each has different trade-offs around cold-start time, type-check granularity, and IDE behavior.

**Cost of not fixing.** Mid-session friction every time a session adds exports — the rebuild step is easy to forget, and the resulting test failure surfaces as a confusing schema-mismatch error rather than "you forgot to rebuild." Compounds as more packages are added.

**Trigger.** Pick when the friction outweighs the migration cost. Likely candidates: when a third package consumer is added (next module), or when a session loses meaningful time to the rebuild dance.

---

### Migrate `metadata.lifecycle_history` to the audit-log entity when it lands

**Why it's here.** ADR 0013 specifies that `deactivate*` / `reactivate*` operations append `{ event, reason, occurredAt }` records to `Party.metadata.lifecycle_history` (and equivalents on future entities). This is a stopgap until the dedicated audit-log entity (`docs/domain-model.md` "Things explicitly not included yet") lands.

**What it'd take.** When the audit-log entity is built: a one-shot migration that drains `metadata.lifecycle_history` arrays into audit-log rows for every entity that uses the convention (Party first, eventually LegalEntity / Account / etc.), then removes the field from metadata.

**Cost of not fixing.** Lifecycle history living inside `metadata` is queryable but not first-class. As more entities adopt the convention, the migration grows in scope; left long enough, it becomes per-entity drift (some carry it, some don't, format drifts). Bounded risk while only Party uses it.

**Trigger.** When the audit-log entity is scoped — pick this up in the same session that designs it, so the migration drains in the same change set that introduces the new representation.

---

### Document hosted-Supabase extension provisioning

**Why it's here.** Surfaced in Session 1.2b. `scripts/bootstrap-extensions.sql` (introduced alongside migration 0006) installs `pg_trgm` for Party search. Local Supabase runs the script via `psql` as the local superuser; hosted Supabase has the extension on its supported list but the exact provisioning procedure (SQL editor as `postgres`, the Database → Extensions UI, or some other path) hasn't been validated end-to-end because we don't have a hosted environment yet.

**What it'd take.** When the first hosted Supabase environment is provisioned: walk through enabling `pg_trgm` via whatever path the hosted control plane offers, capture the exact steps in `docs/runbooks/`, link from the README's "bootstrap database extensions" section to the runbook, and re-test that migration 0006 succeeds afterward. Future extensions added via the same bootstrap script inherit the runbook.

**Cost of not fixing.** Friction at the moment of first hosted deployment — someone will figure out the procedure under time pressure. Not a correctness issue; the migration's fail-fast guard prevents silently broken state.

**Trigger.** Whenever the first hosted Supabase environment is set up. Couple it with the equivalent procedure for `bootstrap-roles.sql` if that hasn't been validated end-to-end either.

---

### Future: `renameParty` operation for legal_name updates

**Why it's here.** Surfaced in Session 1.2c. `updateParty` intentionally omits `legalName` from `UpdatablePartyFields`. For self-Parties, `legal_name` mirrors the parent LegalEntity name and isn't user-editable; for non-self Parties, a `legal_name` change reflects a real re-registration, which is a more deliberate operation than editing a display name.

**What it'd take.** A dedicated `renameParty(id, newLegalName, reason?)` service with appropriate audit semantics — likely a `metadata.lifecycle_history`-style entry capturing the old and new names. HTTP wiring as a dedicated POST endpoint, not folded into PATCH.

**Cost of not fixing.** Today, the only path to change `legal_name` is direct DB write through service-mode (e.g., a future migration helper). For real consumers in customer-facing flows this gap will manifest as a user request that has no natural mapping to the API.

**Trigger.** When the first real consumer needs to change a Party's legal name. Likely paired with the same need on LegalEntity (`renameLegalEntity`) — bundle the design.

---

### Verify trigram index is naturally chosen at scale

**Why it's here.** Surfaced in Session 1.2b's verification. Migration 0006's `parties_name_search_trgm` index is structurally correct — `EXPLAIN ANALYZE` with `enable_seqscan=off` shows the planner using `Bitmap Index Scan on parties_name_search_trgm` for the OR'd ILIKE pattern from `listParties`. But at the local DB's current size (3 rows), the planner naturally prefers SeqScan, which is correct behavior at small scale. The forced-off plan confirms the index works; we haven't observed the planner choose it on its own under realistic data volume.

**What it'd take.** Seed N=1000+ Parties with varied legal_name and display_name (probably via a dedicated load-test fixture or expanded `db:seed` opt-in) and re-run the same `EXPLAIN ANALYZE` without `enable_seqscan=off`. Confirm the planner chooses the trigram index for `?search=` queries above the cost threshold. If it doesn't — investigate whether `pg_trgm`'s default `similarity_threshold` (0.3) needs tuning for our query shape, whether the index needs to switch to `gin_trgm_ops` per-column rather than multi-column, or whether the OR pattern needs a different index strategy.

**Cost of not fixing.** Theoretically the search query degrades to a sequential scan once the table is too big to fit in memory but small enough that the planner doesn't yet think the index is worth it. Bounded risk while we have no real customer data; will matter when load testing or onboarding a customer with a populated Party set.

**Trigger.** When the first load-testing pass happens, or when a real customer's seed data is imported and search queries become observably slow.

---

### DB triggers for `updated_at` maintenance

**Why it's here.** Surfaced in Session 1.3a. The codebase advances `updated_at` application-side via `sql\`now()\`` in repository UPDATE statements (e.g., `updatePartyFields`, `deactivatePartyRow`, `replacePartyMetadata`, the new account repository). This is bulletproof for code that goes through the repository, vulnerable to bypass paths (raw SQL via `tx.execute`, manual fixes via `psql`, future jobs that modify rows directly). No DB triggers exist for `updated_at` on any table.

**What it'd take.** Decide whether to introduce `updated_at` triggers as a project-wide convention. If yes: a shared trigger function in a migration (e.g., `app.set_updated_at()` returning trigger), then per-table `BEFORE UPDATE` triggers on every business table. Migration would also need to drop the application-side `updatedAt: sql\`now()\`` to avoid double-touching. Decision and migration land in a dedicated session.

**Cost of not fixing.** Every bypass path that updates a row without going through `repositoryFn(...)` leaves `updated_at` stale. Today the only bypass is test cleanup (which doesn't care) and the rare hand-fix scenario. Will matter more when adapters land and start writing through paths other than the typed repositories.

**Trigger.** When an audit-relevant operation depends on `updated_at` accuracy across all rows (not just rows touched by the typed repository), or when the first non-repository write path lands (the SourceRecord adapter ingestion is the likely first culprit).

---

### `pg_trgm` GIN index for `app.accounts` if listing search becomes slow

**Why it's here.** Surfaced in Session 1.3a. `listAccounts` uses `code ILIKE 'q%' OR name ILIKE '%q%'` without a backing GIN index. Chart-of-accounts is small (typically a few hundred accounts per LegalEntity even for large companies), so ILIKE without the trigram index is fast enough at typical sizes. Mirrors the approach `parties_name_search_trgm` (migration 0006) takes for parties, but deferred for accounts because the volume profile is different.

**What it'd take.** New migration creating `accounts_name_search_trgm` as a multi-column GIN over `(code gin_trgm_ops, name gin_trgm_ops)` with the same fail-fast `pg_trgm` extension guard from migration 0006. The query expression in `listAccounts` already matches the index shape (OR'd ILIKE on the two columns).

**Cost of not fixing.** None at chart-of-accounts sizes. Becomes a real concern only if a customer's chart grows beyond ~5,000 accounts (unusual; more likely a sign of a different organizational pattern needing its own thinking) or if the listing endpoint is hammered by a UI doing live filtering as the user types.

**Trigger.** First customer with >1,000 accounts, OR observed slow `?search=` queries on the listing endpoint, OR when the first load-test fixture for accounts is built.

---

### Bootstrap scripts in `pnpm db:reset`

**Why it's here.** Surfaced during Session 1.3a runtime verification. After `pnpm supabase db reset`, the bootstrapped roles (`app_user`, `app_service`) and extensions (`pg_trgm`) are wiped along with everything else; `pnpm db:migrate` then fails with `role "app_service" does not exist` until `scripts/bootstrap-roles.sql` and `scripts/bootstrap-extensions.sql` are re-run manually. The CLAUDE.md description "out-of-band one-time per environment" is misleading — they're one-time per **fresh install**, not per environment.

**What it'd take.** Investigate folding both scripts into the `pnpm supabase:reset` (or `pnpm db:reset`) chain so they re-run automatically. Both are idempotent (`CREATE ROLE IF NOT EXISTS`-shaped via DO blocks; `CREATE EXTENSION IF NOT EXISTS`), so chaining is safe. The Supabase CLI also supports `supabase/seed.sql` and per-migration init files; one of those mechanisms might be the right home for them. Decision: keep them as separate `psql -f` chained commands in a `scripts/db-reset.sh` invoked by `pnpm db:reset`, OR fold them into the migration chain itself (idx 0000), OR move them into Supabase's own seeding hook.

**Cost of not fixing.** Friction every time the dev DB is reset (which is many times per session during integration-test debugging). New contributors will hit this immediately on first reset and won't know to re-run the bootstrap scripts.

**Trigger.** Next time the migration entrypoint or db:reset is touched for any reason. Easy fold-in.

---

### `renameAccount` operation for code changes

**Why it's here.** Surfaced in Session 1.3b. `UpdatableAccountFields` excludes `code` because the code is the natural key on `(legal_entity_id, code)` and would break references in postings (when those exist) if changed mid-life. A separate `renameAccount` service handles the rare reclassification case with its own audit semantics.

**What it'd take.** Service operation that takes `(accountId, newCode)`, validates the new code is unique within the LE, updates the row, and appends a `code_history` audit entry to `metadata` (or to the audit-log entity once that lands). Posting-aware logic to follow once Transactions exist: blocked unless the account has zero postings, or requires a "rename" flag with downstream posting reference updates.

**Cost of not fixing.** Bounded today (no postings exist; reclassification can be done by manual SQL with the inserter's accountability). Becomes load-bearing once Invoices/Payments reference accounts.

**Trigger.** First customer ask for "rename this account without losing history" or first posted Transaction lands (2.2 ships the schema for Transactions but no posting service yet; first real posting is the gating event).

---

### `reparentAccount` operation for tree restructuring

**Why it's here.** Surfaced in Session 1.3b. `UpdatableAccountFields` excludes `parentId` because reparenting an account has cascading implications for descendants (their root path changes, rollup reporting changes, descendant queries break for callers that cached an ancestor's id).

**What it'd take.** Service operation that takes `(accountId, newParentId)`, validates the new parent shares the LE (composite FK enforces this at the schema layer), checks for cycle introduction (rejecting `reparent(A, descendantOfA)`), and either rejects accounts with descendants or supports cascade-aware reparenting. Decision: explicit-cascade or rejection.

**Cost of not fixing.** Same as renameAccount — bounded today, blocks reorgs once postings reference accounts.

**Trigger.** First customer ask for chart restructuring; first posted Transaction lands (2.2 ships Transaction schema; first real posting is the gating event).

---

### `changeAccountCurrency` for multi-to-pinned conversions

**Why it's here.** Surfaced in Session 1.3b. `UpdatableAccountFields` excludes `currency` because changing it (multi-currency → pinned, or pinned to a different currency) has implications for the eventual TransactionLeg currency-pinning constraint and for FX revaluation.

**What it'd take.** Service operation that takes `(accountId, newCurrency)` and validates against any existing postings. Implementation tied to whether the BankAccount/TransactionLeg currency-pinning is already in place.

**Cost of not fixing.** Zero today; matters once posting-side currency constraints exist.

**Trigger.** Session that introduces TransactionLeg currency-pinning (Phase 3 multi-currency, not 2.x). 2.1 ships single-currency-per-Transaction; the leg-level currency constraint is Phase 3.

---

### `deactivateAccountTree` — cascading deactivation

**Why it's here.** Surfaced in Session 1.3b. `deactivateAccount` does NOT cascade — deactivating a parent leaves children active. The cascade-not-applied invariant is asserted by integration tests at both the service and HTTP levels.

**What it'd take.** Service operation that takes `(rootAccountId, reason?)` and deactivates root + descendants in one transaction, appending the same lifecycle_history entry to each. Optional flag for "leave-postable-children-active" if a real consumer needs nuance.

**Cost of not fixing.** Manual deactivation of each child is the workaround; tedious for large subtrees but functional. Bounded.

**Trigger.** First customer-driven request for "close this entire branch of the chart."

---

### Encrypt `bank_accounts.adapter_config` at rest

**Why it's here.** Surfaced in Session 1.4. `BankAccount.adapter_config` (jsonb) holds adapter-specific configuration including OAuth tokens and credential references for bank-portal integrations. In 1.4 it's plain jsonb — readable by anyone with `app_user` access to the row. RLS scopes visibility to the owning tenant, but inside a tenant the column is in cleartext.

**What it'd take.** A secrets-manager dependency (Supabase Vault, AWS Secrets Manager, or similar) wired in at the composition root, plus an envelope-encryption layer in the BankAccount repository — encrypt on insert/update, decrypt on read. The CHECK is no good; the value is opaque from the DB's perspective. Adapter integrations should read decrypted values via the domain `BankAccount` rather than touching `adapter_config` directly.

**Cost of not fixing.** Credentials sit in cleartext. Operationally tolerable while no real integrations write secrets, but the moment the first adapter lands this becomes a serious gap.

**Trigger.** First adapter that writes a real credential (bank-portal OAuth token, API key) into `adapter_config`.

---

### Cross-table currency-coupling DB trigger for `bank_accounts.currency` vs `accounts.currency`

**Why it's here.** Surfaced in Session 1.4. `createBankAccount` and `updateBankAccount` enforce currency coupling at the application layer: when `linked_account_id` is set and the linked Account has a non-null currency, it must equal the BankAccount's currency. The DB has no equivalent constraint — a service-bypass write (raw SQL with the service-role connection, or a future adapter that misuses the repository) could violate the invariant.

**What it'd take.** A row-level trigger on `app.bank_accounts` (BEFORE INSERT OR UPDATE) that joins to `app.accounts` and rejects mismatched non-null currencies. The trigger needs to handle the linked-Account-currency-changes-later case (out of scope here, but worth flagging as a separate trigger on `app.accounts` UPDATE).

**Cost of not fixing.** Application-layer enforcement only. Bypassed by raw SQL; bypassed by any future adapter that doesn't go through `createBankAccount` / `updateBankAccount`. Defense-in-depth, not foundational.

**Trigger.** Any of: (a) first incident where the application-layer check is bypassed in production; (b) the first adapter that writes BankAccount rows directly; (c) deliberate hardening sweep.

---

### Post `bank_accounts.opening_balance` as an opening Transaction

**Why it's here.** Surfaced in Session 1.4. `BankAccount.opening_balance` is stored as a column for Phase 1, but the "post it as a real opening Transaction" half is deferred to Phase 2 (when Transaction / TransactionLeg / Period land). The column exists so adapters and services can persist the value at create time; the bookkeeping side waits.

**What it'd take.** Once `postTransaction` lands (2.2): a service that reads `opening_balance` for each new BankAccount and posts a balanced Transaction crediting opening-equity (or opening-balances) and debiting the linked GL account (via `linked_account_id`). For BankAccounts created before this lands, a one-shot backfill that does the same retroactively, dated as the BankAccount's `created_at`. Negative `opening_balance` (overdraft) flips the sides accordingly.

**Cost of not fixing.** Until then, BankAccount opening balances exist as a column but aren't reflected in account balances. Reporting that aggregates over Account postings will under-count by the sum of opening balances.

**Trigger.** The posting service exists as of 2026-12-04, so nothing blocks this any more. Pick it up when a report first needs bank balances from the ledger (bank accounts are not part of the first demo).

---

### `relinkBankAccount` — true rebind of an already-linked BankAccount

**Why it's here.** Surfaced in Session 1.4. `updateBankAccount` allows `linkedAccountId` transitions `null → set` and `set → null`, but rejects `set → different non-null` with `LinkedAccountAlreadySet`. The rebind case has stronger consequences once Phase 2 posting history exists — historical TransactionLegs reference the chart structure — so it warrants a dedicated operation with audit semantics.

**What it'd take.** Service `relinkBankAccount(id, newLinkedAccountId, reason?)`. Validates same-LE and currency-coupling like the create path. Once Phase 2 lands, also need to decide policy on existing posting history (block if any postings exist? require an explicit "I know what I'm doing" flag? automatically rebalance?). HTTP wiring as a dedicated POST endpoint.

**Cost of not fixing.** Workaround is `set → null → set` (two PATCH requests), which works in 1.4 but loses the audit trail. Bounded.

**Trigger.** First customer-driven need to rebind, or Phase 2 lands and the policy decision becomes urgent.

---

### `changeBankAccountCurrency` — currency reclassification

**Why it's here.** Surfaced in Session 1.4. `BankAccount.currency` is create-only via `UpdatableBankAccountFields`. Changing currency mid-life would break Phase 2's eventual TransactionLeg currency-pinning constraints. Parallel to backlog'd `changeAccountCurrency`.

**What it'd take.** Same shape as `changeAccountCurrency` will: dedicated service with explicit FX semantics (revalue existing postings? force the user to deactivate-and-recreate?), audited via `metadata.lifecycle_history`. The exact policy lands when posting history exists.

**Cost of not fixing.** Workaround is "deactivate the old, create a new one with the right currency." Loses the audit trail of "this is the same operational account, just reclassified."

**Trigger.** First customer ask, OR Phase 2's currency-pinning constraints land and the operational policy gap becomes obvious.

---

### `transferBankAccountOwnership` — reassign a BankAccount to a different Party

**Why it's here.** Surfaced in Session 1.4. `BankAccount.partyId` is create-only. Real-world scenarios from `docs/domain-model.md` (shared accounts, trust accounts, joint operations) sometimes require reassigning a bank account to a different Party — these are *transfers* with audit consequences, not field edits.

**What it'd take.** Service `transferBankAccountOwnership(id, newPartyId, reason)`. Validates same-LE and Party-active, audited via `metadata.lifecycle_history`. Posting history (Phase 2) likely doesn't reference `partyId` directly — postings reference Accounts — so the transfer is structurally simpler than `relinkBankAccount`. Policy question: does the original Party retain any read view of the BankAccount? Answer probably depends on the customer scenario.

**Cost of not fixing.** Bounded — most BankAccounts never transfer. The workaround is deactivate + create-new, which loses identity continuity.

**Trigger.** First customer ask for shared/trust account scenarios.

---

### Add `conflictingIsActive` to `BankAccountIbanAlreadyExists`

**Why it's here.** Session 1.4 plan called for the `BankAccountIbanAlreadyExists` error variant (in `packages/financial/src/services/create-bank-account.ts:71`) to carry an extra `conflictingIsActive: boolean` flag — distinguishing "an active row holds this IBAN" from "a deactivated row still locks this IBAN." Operators hitting a 409 would have an actionable signal ("deactivate-then-recreate-with-same-IBAN won't work, the deactivated row's lock is unconditional"). The threat-model rationale (intra-tenant only, RLS-scoped) is documented at `packages/financial/test/create-bank-account.integration.test.ts:364`. The field was not implemented in commit 4; only the explanatory comment landed.

**What it'd take.** Two-line repository helper to look up the conflicting row by `(tenant_id, iban)` after catching `bank_accounts_tenant_iban_unique`. Add the field to the error variant. Plumb through the HTTP serializer (already spreads `...e`, so this surfaces automatically). Two unit tests covering the active/inactive cases. Total: ~15 LoC.

**Cost of not fixing.** A 409 with `BankAccountIbanAlreadyExists` is currently ambiguous — the operator doesn't know whether to investigate "who's using this IBAN right now" vs "deactivated row blocking reuse." Bounded; humans usually figure it out by querying the DB.

**Trigger.** First operator ticket where the ambiguity wastes time, or next session that touches `create-bank-account.ts` for any reason.

---

### Make `PartyInactive` create-bank-account variant deterministically testable

**Why it's here.** Session 1.4 left a single `it.skip` at `packages/financial/test/create-bank-account.integration.test.ts:374`. The `PartyInactive` create-error variant is reachable in production via a composite-FK race (Party deactivated between the service's pre-check and the insert), but the only easy way to exercise it deterministically would require deactivating a non-self Party within a test. The session's test surface didn't include a non-self-Party deactivation helper, and adding one for one test was disproportionate. The variant is typed correctly and the catch-and-translate path in the service catches the FK violation; only the explicit happy-path test for the branch is missing.

**What it'd take.** Either (a) add a test-only helper that creates a non-self Party, deactivates it, and uses it as input to `createBankAccount`; or (b) when the codebase grows real test infrastructure for composite-FK race scenarios (mocking the pre-check to pass while the row is concurrently deactivated), exercise this variant inline. (a) is the simpler path.

**Cost of not fixing.** One typed-but-not-asserted error variant; nothing in the runtime path is uncovered by other tests. Cosmetic.

**Trigger.** When the relevant branch in `create-bank-account.ts` is next touched (refactor, new error variant added), or when test infrastructure for similar race scenarios appears for another reason.

---

### DB trigger for Period close-order constraint

**Why it's here.** Surfaced in Session 1.5. The "cannot close a Period while a contained finer-kind Period is still open" invariant is enforced at the service layer (`closePeriod` in `packages/financial/src/services/close-period.ts` calls `findContainedFinerOpenPeriods` and rejects with `CannotClosePeriodWithOpenSubperiods`). A service-bypass write (raw SQL via the service-role connection, or a future adapter that misuses the repository) could violate the invariant.

**What it'd take.** A row-level trigger on `app.periods` BEFORE UPDATE that, when `status` transitions from `open` to `closed`, joins back to `app.periods` to find any same-LE finer-kind row whose date range falls fully inside this row's `[start_date, end_date]` with `status = 'open'`, and raises an exception if any are found. Plus a backfill check on existing data — though Phase 1 has no closed periods, so the migration adding the trigger is straightforward.

**Cost of not fixing.** Application-layer enforcement only. Bypassed by raw SQL through the service-role connection; bypassed by any future adapter writing periods directly. Defense-in-depth, not foundational. Phase 1 risk is low because period close is a rare, deliberate operation; risk grows when adapters or jobs start advancing period status.

**Trigger.** Defense-in-depth review, OR first incident where a service bypass closes a year with open months, OR Phase 6 closing-entries lands (which will increase the close-path complexity and warrant the schema-layer backstop).

---

### `reopenPeriod` operation

**Why it's here.** Surfaced in Session 1.5. Phase 1 has no path from `closed` (or `locked`) back to `open`. Real correction scenarios will require it: a month closed prematurely while a forgotten posting needs to be applied, an audit finding that requires reopening Q1 to correct a misclassified entry, etc.

**What it'd take.** Service operation `reopenPeriod(id, reason)` that transitions `closed → open`, sets `closed_at`/`closed_by` back to null (or preserves them in `metadata.status_history` and clears the columns — TBD), appends a status-history entry, and reverses any `closing_transactions` (Phase 6 only). Locked periods cannot be reopened — that requires a separate, more deliberate path (probably none in v1; locked is meant to be final).

**Cost of not fixing.** Bounded today (no real customers, no real period closes). The workaround once Phase 6 lands is "post a correcting transaction in a later open period," which works for many cases but distorts period-over-period reporting. Becomes a real friction point in production use.

**Trigger.** Phase 6 (closing-entries lands and reversal semantics need to be designed coherently with the reopen path), OR first customer scenario requiring reopen.

---

### Auto-create next period on close

**Why it's here.** Surfaced in Session 1.5. Closing January 2026 typically means February 2026 needs to exist as an open period to receive the next month's postings. The seed creates all 12 months up front, but a real customer in production who created periods just-in-time would see "I closed January, now there's no open period for February."

**What it'd take.** Decision: do close transitions auto-create the immediate-next sibling period? If yes, the service auto-derives the next month's `[start, end]` (calendar arithmetic), creates an `open` Period, and returns both the closed period and the newly-created one. Alternative: a separate `rolloverPeriod` operation. Or accept the explicit-create model and rely on a UI prompt at close time.

**Cost of not fixing.** Operator confusion when periods don't auto-advance; risk of postings rejected because the target month wasn't created. Bounded as long as we use the seed-all-periods-up-front pattern (which the dev seed does) — but real customers rarely seed a year of empty periods all at once.

**Trigger.** First customer ask; first month-end where the absence of a next-period creation is observed as friction; Phase 6 if closing-entries generation interacts with rollover.

---

### `closing_transactions uuid[]` column on periods

**Why it's here.** Surfaced in Session 1.5. The original Period domain prose (pre-1.5 edit) listed `closing_transactions` as a field; 1.5 explicitly defers the column because closing-entries generation isn't in scope until Phase 6. Once Phase 6 generates revenue-to-retained-earnings entries (and similar), the resulting Transaction IDs need a home on the Period row so reports can show "this is the period close" provenance.

**What it'd take.** Migration adding `closing_transactions uuid[]` (or jsonb array of `{ transactionId, kind }` if richer per-entry metadata is needed) to `app.periods`. The closing-entries operation populates the array atomically with the Transactions it creates. `reopenPeriod` (separate backlog item) reverses the entries and clears the array.

**Cost of not fixing.** Zero today. Phase 6 needs this column to land alongside the closing-entries operation; the absence is a placeholder.

**Trigger.** Phase 6 closing-entries operation lands. Add the column then.

---

### Period status-machine helper extraction

**Why it's here.** Surfaced in Session 1.5. Period's three monotonic status transitions (open → closed → locked) are inline in `apps/api/src/http/routes/periods.ts` rather than extracted into a helper analogous to `registerLifecycleRoutes` (which encodes the deactivate/reactivate binary). A second entity with monotonic state transitions might justify extraction.

**What it'd take.** A `registerStatusMachineRoutes` helper that takes an array of `(fromState, toState, serviceFn, errorMapper)` tuples and registers a POST endpoint for each transition. Generic over the entity type, ID brand, and per-transition error union.

**Cost of not fixing.** Period's three transitions are written ad-hoc. ~150 lines of route code that would be ~50 with a helper. Cosmetic until a second consumer arrives.

**Trigger.** Second monotonic-state entity. SourceRecord (Session 1.6) is a likely candidate but has a non-monotonic state machine (pending → matched OR conflict OR ignored — fan-out, not chain), so it may not fit cleanly. Defer until a true second-monotonic entity exists.

---

### Phase 4: matching/reconciliation cluster on SourceRecord

**Why it's here.** Surfaced in Session 1.6. The 1.6 stub ships the
"adapter half" of SourceRecord (preservation, idempotency, manual
ingestion). The matching/reconciliation cluster
(`matched_entity_type`, `matched_entity_id`, `match_confidence`,
`reconciliation_status`) is deferred until matching code exists in
Phase 4.

**What it'd take.** New migration that ALTERs `app.source_records`
adding the four columns. Closed-enum CHECKs on `match_confidence`
(`exact|fuzzy|manual|unmatched`) and `reconciliation_status`
(`matched|pending_review|conflict|ignored|superseded`) per the
ADR 0012 migration-coupling pattern. Domain type updates, repository
filters (e.g., "unmatched bank transactions" review-queue queries), an
HTTP endpoint to mark a record as `superseded` (the corrective path
for typo'd manual entries), and the matching code itself (which
mutates `matched_entity_*` / `match_confidence` / `reconciliation_status`
when an internal entity is created from a SourceRecord).

**Cost of not fixing.** Zero today. Phase 4 needs these columns to land
alongside the matching operation; absence is a placeholder.

**Trigger.** Phase 4 begins (first real adapter or matching code).

---

### POS vendor naming reconciliation (Remaris vs Mikrocop)

**Why it's here.** Surfaced in Session 1.6. ADR 0008 / `docs/domain-model.md`
list `'remaris_pos'` as a future SourceRecord `source_system`, while
`docs/domain-model.md` line 378 (Payment.external_source) lists
`'mikrocop_pos'`. The two refer to the same future POS vendor; the
inconsistency is a doc-level naming clash that hasn't bitten yet
because no POS adapter exists.

**What it'd take.** Pick one canonical name when the first POS adapter
implementation lands. Update both ADR 0008's "Field-set clarifications"
amendment and `docs/domain-model.md` Payment.external_source listing
in the same change set. The choice itself is small; doing it once
prevents drift.

**Cost of not fixing.** Cosmetic until the first POS adapter is built.
At adapter time, the canonical name will be needed both as a
SourceRecord `source_system` value and as a Payment `external_source`
value, so the resolution is a prerequisite for that work.

**Trigger.** First POS adapter implementation lands in Phase 4.

---

### Payment external_id / external_source vs SourceRecord duplication

**Why it's here.** Surfaced in Session 1.6. `Payment.external_id` and
`Payment.external_source` per `docs/domain-model.md` lines 377-378
denormalize the source-of-record information that's already on the
linked SourceRecord. When Phase 2 lands Payment, decide whether to
keep the denormalized columns (query convenience: "show me all
payments imported from Erste Bank") or reach through `source_record_id`
(no duplication; one source of truth).

**What it'd take.** Phase 2 design decision when Payment lands. If
denormalized: trigger to keep the two in sync, or document that the
denormalized columns are a snapshot at posting time. If reach-through:
remove `external_id` / `external_source` from Payment and rely on the
join.

**Cost of not fixing.** Zero today (no Payment, no SourceRecord
linkage). Phase 2 lands Payment; this is part of that design.

**Trigger.** Phase 2 Payment design.

---

### Encryption-at-rest for `source_records.raw_payload`

**Why it's here.** Surfaced in Session 1.6. `raw_payload` is plain
jsonb in 1.6. ADR 0008 flags this as a GDPR consideration:
"Raw payloads may contain PII that wasn't sanitized — must be
considered in GDPR posture." Manual entries today are operator-typed
and unlikely to contain large amounts of PII; the moment a real
adapter ingests bank statements or payroll data, that changes.

**What it'd take.** Application-layer envelope encryption (mirror the
backlog'd `bank_accounts.adapter_config` work — same secrets-manager
plumbing). Encrypt on insert, decrypt in the row-domain mapper. Hash
generation must run on the cleartext; storing the cleartext hash
alongside an encrypted payload is a deliberate trade-off (preserves
duplicate-detection without decrypting on every query).

**Cost of not fixing.** Bounded while only manual entries exist. Becomes
a real gap the moment the first adapter writes sensitive data.

**Trigger.** First real adapter that ingests payloads containing PII.

---

### Archival strategy for old `source_records.raw_payload`

**Why it's here.** Surfaced in Session 1.6. ADR 0008 flags storage
growth as a known consequence: "Storage grows. Not a problem for MVP;
eventually requires archival for old raw payloads." The append-only
preservation rule means raw payloads accumulate indefinitely.

**What it'd take.** Decision on archival policy: (a) cold-storage
offload after N days (move `raw_payload` to S3 / equivalent with a
pointer in the row); (b) compression at rest; (c) per-tenant retention
overrides. The current `raw_payload jsonb not null` schema does not
preclude any of these; the column can stay non-null (with a sentinel
"archived elsewhere" shape) or change to nullable when archival lands.

**Cost of not fixing.** Zero at MVP scale. Becomes a real concern when
ingestion volumes (high-frequency POS receipts, bank transaction
streams) push the table past tens of GB per tenant.

**Trigger.** First time storage size becomes operationally relevant —
either an ops-team alert, a backup-time concern, or a cost line item.

---

### Validate processing_errors shape at row-mapper boundary

**Why it's here.** Surfaced in Session 1.6. The
`source_records.processing_errors` jsonb array has its typed shape
(`ProcessingErrorEntry`) declared in domain code only — no DB-level
shape constraint. The row mapper casts as `ProcessingErrorEntry[]`
without structural validation.

For 1.6 the risk is theoretical: manual entries always write `[]`, so
the array is never non-empty. When the first real adapter writes
non-empty entries, malformed values (a string, the wrong shape) would
flow through the mapper and surface deep in handler code rather than
at the boundary.

**What it'd take.** Add a structural parser
`parseProcessingErrorEntry(raw): ProcessingErrorEntry` that validates
each array element (presence of `stage`, `message`, `occurredAt`,
`details`). Map across the array in `rowToSourceRecord`. Failure
throws (per ADR 0014, jsonb shape violations from the DB are
programmer errors).

**Cost of not fixing.** Zero today (manual entries always write `[]`).
Risks landing exactly when the first adapter writes a malformed entry.

**Trigger.** Phase 4 first adapter that writes non-empty
`processing_errors`. Add the parser in the same change set as the
adapter.

---

### Transaction draft status (deferred)

**Why it's here.** Surfaced in Session 2.1. Phase 2 ships `transactions.status` as `('posted', 'reversed')` only; every Transaction is posted at create-time. The 2.1 CHECK comment block names `'draft'` as reserved-future. A draft phase isn't needed yet — operators post directly — but a real consumer will eventually want it (mid-creation editing in a UI before commit, batch import staging where multiple legs are assembled across requests).

**What it'd take.** Add `'draft'` to `TRANSACTION_STATUSES` in `tables/transactions.ts` and the matching DB CHECK. Update `transactions_posted_at_consistency_check` to the planned three-state shape: `((status = 'draft' AND posted_at IS NULL) OR (status IN ('posted', 'reversed') AND posted_at IS NOT NULL))`. Service layer adds `draftTransaction` (creates with `status='draft'`, `posted_at=NULL`) and `postDraftTransaction` (transitions to `posted`, sets `posted_at`, runs the balance check). The current insert path stays. The deferred constraint trigger needs to skip drafts — drafts can be unbalanced — which means either (a) the trigger function checks status and short-circuits, or (b) the trigger is conditional on status. Option (a) is simpler; the function reads the parent Transaction's status before aggregating.

**Cost of not fixing.** Today, every Transaction creation is "all legs in one shot, then commit." A UI flow that wants to let an operator add legs incrementally must accumulate state client-side rather than persisting partial Transactions. Acceptable while the only HTTP write path is service-driven; binds when the first real UI for hand-posting lands.

**Trigger.** First real consumer needs draft semantics. Likely Phase 2 HTTP layer when an operator-facing posting UI is built, or a batch-import adapter that assembles Transactions from multiple SourceRecord rows over multiple requests.

---

### Override for posting into closed Periods

**Why it's here.** Surfaced in Session 2.1, decided for now on 2026-12-04. `postTransaction` and `reverseTransaction` refuse any effective date inside a closed or locked Period (`PeriodNotOpen`). `docs/domain-model.md` and ADR 0015 describe a "special authorization" that would let a closed (not locked) Period accept a posting; that path does not exist.

**What it'd take.** Decide the mechanism: an explicit service argument (`overridePeriod: { reason }`), a role check once roles are enforced, or both. Record each use in the Transaction's metadata (`{ reason, by, occurredAt, periodId }`). Locked Periods stay closed to everything.

**Cost of not fixing.** A correction to a closed month has to be dated in an open one, which is also what most accountants do. It becomes a real limit only when someone needs the entry to carry the old date.

**Trigger.** First customer or accountant who needs an entry dated inside a closed Period.

---

### Outbox event emission for `financial.transaction.posted`

**Why it's here.** Surfaced in Session 2.1. ADR 0007 specifies the outbox-backed event bus, but no outbox table exists and no events are emitted. When the posting service was built (2026-12-04) the event was deliberately left out: nothing subscribes, and the owner's overview reads the ledger directly.

**What it'd take.** Migration for `app.outbox_events` per ADR 0007 (event_id, event_name, payload jsonb, tenant_id, occurred_at, processed_at, etc.). Per-module subscriber registry. `postTransaction` and `reverseTransaction` write the outbox row in the same DB transaction as the Transaction (atomicity is the whole point of the outbox pattern). Background dispatcher polls or uses LISTEN/NOTIFY to deliver to subscribers.

**Cost of not fixing.** Modules cannot react to postings; they can only read the ledger when asked. Fine while every consumer is a query.

**Trigger.** First module that must react to a posting rather than read the ledger (a notification, a cache, a connector that pushes data out).

---

### ID parsers keep the letter case of a UUID

**Why it's here.** Noticed 2026-12-04 while building the posting service. `parse<Entity>Id` accepts an upper-case UUID and returns it unchanged, while Postgres always hands ids back in lower case. Services compare the two as strings (`account.legalEntityId !== input.legalEntityId`), so a client that sends an id in upper case can be told that a row "belongs to another legal entity" or was "not found" when it exists. This affects `createBankAccount`, `createAccount`, `postTransaction` and every other service that compares a caller's id with a stored one. Database lookups themselves are unaffected, because Postgres compares uuids, not text. The number lock in `insertTransactionWithLegs` already normalises through `::uuid::text` for this reason.

**What it'd take.** Lower-case the value in the shared UUID check in `@bi/core/values/uuid-id.ts` so every `parse<Entity>Id` returns the canonical form, and one test per parser. Check that nothing relies on the raw input being echoed back (the error keeps it).

**Cost of not fixing.** A confusing 404 or 409 for a client that upper-cases ids. No wrong data: the refusal happens before anything is written.

**Trigger.** First client that sends upper-case ids, or the next change to the id parsers.

---

### Closing hour and trading hours of a business unit

**Why it's here.** Surfaced on 2026-12-07 with the organization fields (org migration 0004). A business unit stores the hour its business day starts and, since 2026-12-08, its time zone. The frontend's organization screen also shows the hour the business day ends, trading hours and departments; none of those is stored, so the screen leaves them out.

**What it'd take.** Closing hour and trading hours are plain columns once it is decided whether they are one pair or one per weekday. Departments belong with staff, not with the unit. Remaris X refuses to issue a receipt outside a venue's working hours; whether we want that is a product decision to take with them.

**Cost of not fixing.** The Administration organization screen shows less than the original does. Nothing is wrong.

**Trigger.** Shifts in the till, or the owner asking for trading hours on that screen.

---

### A period can be closed a day too early for a venue west of UTC

**Why it's here.** Surfaced on 2026-12-08 with the rule that a Period cannot be closed until two days after its last day (`PERIOD_CLOSE_MARGIN_DAYS` in `packages/financial/src/services/close-period.ts`). The rule judges "today" by the UTC date. For a venue at or ahead of UTC that is safe. For one behind UTC the local date can be a day earlier than the UTC date, so with a business day that starts late its sales could still be dated into a Period that was closable for a few hours.

**What it'd take.** Three days in place of two, or judging the margin by the latest time zone among the legal entity's business units. The second needs the financial core to ask `org`, which it must not do directly.

**Cost of not fixing.** None in Europe. A night club in the Americas could have a sale refused in the small hours two days after a month ends, if someone closed that month at that moment.

**Trigger.** The first business unit with a time zone west of UTC.

---

### Fiscalization: the tax authority's test environment

**Why it's here.** Decided to leave open on 2026-12-07 (ADR 0022, decision 6). The till's first fiscalization is a simulator of our own. The tax authority also runs a test environment (`cistest.apis-it.hr`) that checks receipt messages against the real rules and answers with a JIR, with no legal effect. Using it needs a DEMO certificate issued by FINA for a real OIB. Asked whether someone should apply for one, the user did not know yet.

**What it'd take.** A company to apply in (ours or the client's), the application to FINA, then a second implementation of the fiscalization port: the real message format, signing, and the ZKI as an actual signature. The simulator stays for tests and local work.

**Cost of not fixing.** We can show that receipts follow the published rules, not that the tax authority accepts them. For "proving ourselves" in front of someone who knows fiscalization, that difference will be asked about.

**Trigger.** The user deciding whose OIB to use, or the first conversation with a prospect's accountant.

---

### Receipts left `pending` are not sent again

**Why it's here.** Surfaced on 2026-12-08 with the till (ADR 0022, "Negative"). `fiscalizeReceipt` is called once, right after a sale. When that attempt does not end in a JIR the receipt stays `pending` with the reason, and nothing tries again; the service can be called again, but nothing calls it.

**What it'd take.** A job that reads `pending` receipts per tenant (the partial index `receipts_tenant_pending_idx` is there for it) and calls `fiscalizeReceipt`, with a pause between attempts and a stop for `rejected` ones, which need a person. A screen or an alert for receipts that are `rejected` or older than a working day. The law allows two working days.

**Cost of not fixing.** None while fiscalization is simulated: the simulator never answers `unavailable`, and a `rejected` receipt means a tax rate that has to be corrected by hand anyway. With a real client, a receipt issued during an outage would never reach the tax authority.

**Trigger.** The first real implementation of the fiscalization port. Must be closed before it is used with a live certificate.

---

### Everything paid out of a drawer goes to one expense account

**Why it's here.** Decided on 2026-12-08 with the user, without the accountant (ADR 0022, "Cash movements"). A payout from a till is booked to the one "paid out" account of the till's settings, which must be an expense account, so that the owner's overview shows it as the venue's cost. Two things follow. The owner sees one figure for flowers, the window cleaner and an emergency crate of lemons alike. And anything recorded as "paid out" that is not a cost of the venue (cash the owner took for himself, a deposit that will come back) shows as one; the screen has to steer such cash to "to the safe".

**What it'd take.** The accountant's view of which accounts payouts should land on, then a short list of payout categories per venue, each with its account, chosen when the payout is recorded. Possibly the supplier's receipt attached.

**Cost of not fixing.** The overview's expenses from the till are right in total and say nothing about what they were. A mis-recorded owner's draw overstates a venue's costs until someone reverses it, which is only possible while that shift is open.

**Trigger.** The accountant's answer. (The tablet app's screen for cash movements exists since 2026-12-08; the hint under "Take cash to the safe" says that it is also for cash the owner takes, and the one under "Pay for something" that it counts as a cost of the venue.)

---

### Cash paid to a business above 700 EUR is not refused

**Why it's here.** Surfaced on 2026-12-08. The Act allows cash to be paid to another taxpayer only up to 700,00 EUR per receipt (čl. 30 st. 3). A payout from a till records an amount and a description; it does not know whether the person paid is a business, so nothing is checked.

**What it'd take.** A question on the payout ("paid to a business?"), and then a refusal or a warning above the limit. Or the supplier as a Party on the movement.

**Cost of not fixing.** A venue can record a payout the law does not allow, and nothing tells it. A payout of that size from a cafe's drawer is rare. (The other direction is checked since 2026-12-23: a receipt issued to a business is refused in cash above 700.00 EUR; ADR 0022, "A receipt with a buyer".)

**Trigger.** Payout categories being built, or a question from an accountant.

---

### A till shift is not closed by the clock, and the cash maximum is not checked

**Why it's here.** Surfaced on 2026-12-08. A shift stays open until someone closes it. If nobody does, the next day's sales go into yesterday's shift and the count, when it comes, covers two days. Separately, the Act lets only cash up to the cash maximum stay in a till at the end of a working day and requires the rest to be banked by the next working day (čl. 31, čl. 30 st. 6; a serious offence). We store what was counted at closing and compare it with nothing. The amount of the maximum per category of taxpayer is in a rulebook that was not read.

**What it'd take.** For the clock: a warning on a shift open longer than a day, or closing with the business day as Remaris does; a decision, since a forced close has no count. For the maximum: the amount per legal entity (from the rulebook, confirmed by the accountant), a notice at closing when the count exceeds it, and the record of the deposit, which belongs with cash movements.

**Cost of not fixing.** A forgotten shift muddles two days' cash. An owner is not told that the drawer holds more than the law allows overnight.

**Trigger.** A shift found open the next morning at a real venue, or the accountant's answer about the cash maximum. (The tablet app's closing screen and cash movements, the triggers named first, were both built on 2026-12-08 without either.)

---

### The person counting a drawer sees what it should hold

**Why it's here.** Surfaced on 2026-12-08. `GET .../shifts/current` returns the expected cash, and a close that differs without a note answers with both amounts. Someone who is short can therefore see by how much before entering the count. A blind count, where the amount is entered first and compared afterwards, is the usual control; it cannot be enforced while everyone at the tablet has the same rights.

**What it'd take.** A third staff permission (who may see a shift's totals; the list is `STAFF_PERMISSIONS` since 2026-12-15), then hiding the expected amount from the others, and accepting a count that differs without telling the person by how much.

**Cost of not fixing.** The count is a check on honest mistakes only.

**Trigger.** The first owner who asks for a blind count. Staff permissions exist (ADR 0026, decision 16).

---

### An owner does not see cancellations without asking, and cannot approve one

**Why it's here.** Since 2026-12-15 only a staff member holding `cancel-receipts` may cancel (ADR 0026, decision 16), and nobody can say which staff members hold it but the API: no screen shows staff yet. Cancelling after taking the cash is the classic way money leaves a till. What stands against it: the permission, every cancellation recording who made it and why, and `GET .../till/receipts?kind=cancellation` listing them.

**What it'd take.** The route Remaris offers: a cancellation is requested at the till and approved by the owner. A place where the owner sees cancellations without asking for them: a count on the day's figures, or a notice. And the permissions on the Employees screen when it arrives.

**Cost of not fixing.** An owner has to look at the list to notice a waiter who cancels often, and sets permissions through the API.

**Trigger.** The cafe screens showing a day's receipts, Employees connected, or the first owner asking.

---

### A receipt's payment method can only be corrected by cancelling it

**Why it's here.** Surfaced on 2026-12-08 while checking the rulebook for cancellations. "Paid by card, rung up as cash" has a correction of its own in the law: a message that changes the payment method (and the buyer's OIB) of an already fiscalized receipt, accepted only on the day the receipt was issued (Rulebook čl. 11, Privitak 2 and 3). We have no such operation. The only way here is to cancel the receipt and ring it up again, which is allowed but puts two extra receipts into the sequence.

**What it'd take.** A model first: a receipt is immutable in our database, so the correction is a record beside it (what was changed, when, by whom), a second ledger entry that moves the amount between the cash and card accounts, a second kind of fiscalization request on the port, and the same-day rule.

**Cost of not fixing.** More cancellations than a venue would otherwise have, each of which looks like a taken-back sale in the list of cancellations.

**Trigger.** A venue complaining about how often it cancels for this reason, or the real tax-authority client, which needs the message anyway. (Since 2026-12-08 the tablet app offers "Ring up again" after a cancellation, which makes the detour two taps; it does not make it one receipt.)

---

### A receipt can only be cancelled on the register that issued it

**Why it's here.** Decided on 2026-12-08 (ADR 0022). The ledger entry of a cash sale names its register and the reversal copies it, so cancelling elsewhere would book cash against the wrong drawer. The foreign key `receipts_cancels_receipt_fk` holds the rule. Two things follow: a venue with several tills must walk to the right one, and a receipt from a register that was deactivated cannot be cancelled until that register is reactivated.

**What it'd take.** For another register: a posting of the cancellation's own (not a reversal), with the cash leg on the register that pays out, which then needs the original's accounts through the financial module's API; and replacing the foreign key. For a deactivated register: either the same, or letting a cancellation be issued from an inactive register, which the fiscal side does not obviously allow.

**Cost of not fixing.** None in a cafe with one till. An inconvenience in a night club; a dead end for receipts of a register that was physically replaced.

**Trigger.** The first venue that replaces a till, or shifts being built (they count cash per register and will make the rule visible).

---

### A cash register's linked account can be of any type

**Why it's here.** Surfaced on 2026-12-08. The till checks the type of the four accounts in its settings, because the overview counts as revenue what is credited to `revenue` accounts. Cash is debited to the cash register's linked account, which belongs to the financial core, and `createCashRegister` / `updateCashRegister` accept an account of any type there. Linked to a revenue account, every cash sale would debit revenue and the venue's takings would show as zero.

**What it'd take.** A rule in the financial core that a register's linked account is an `asset` account, a decision about registers that already break it, and a test.

**Cost of not fixing.** A setup mistake that no error points at: the figures are simply wrong.

**Trigger.** The screen where someone other than us links a register to an account.

---

### Whether a company is in the VAT system is not stored

**Why it's here.** Surfaced on 2026-12-08. The tax authority's receipt message says whether the issuer is a VAT payer (u sustavu PDV-a). A venue that is not charges no VAT and its receipts must say so. A legal entity here has no such field; the simulator does not ask.

**What it'd take.** A field on the legal entity (or a dated history of it, since the status can change on 1 January), the till refusing a tax class with VAT for a company outside the system, and the field in the fiscalization request.

**Cost of not fixing.** None with the simulator. A real client cannot build a correct message without it.

**Trigger.** The real implementation of the fiscalization port, or the first customer below the VAT threshold.

---

### Every sale of a company waits for one ledger number lock

**Why it's here.** Surfaced on 2026-12-08. Receipt numbers are locked per cash register, so two tills do not wait for each other there. But each sale also posts to the ledger, and the ledger numbers Transactions per legal entity and year under one lock (ADR 0016), held until the sale's transaction ends. All tills of one company therefore still take turns for the last part of a sale.

**What it'd take.** Measuring first. Then either accepting gaps in ledger numbers for `module_document` postings (ADR 0016 already tolerates gaps) and taking them from a sequence, or numbering them apart from manual entries.

**Cost of not fixing.** A few milliseconds per sale today. It grows with the number of tills selling at the same moment in one company.

**Trigger.** A venue with several busy registers reporting waits, or a load test before the first night club goes live.

---

### The simulator's list of VAT rates is fixed in code

**Why it's here.** Surfaced on 2026-12-08. `SIMULATED_ALLOWED_VAT_RATES_BP` in `packages/till` lists 0, 5, 13 and 25 %. The list was not checked against the law in force for any customer, and rates change by law (a proposal on VAT for food service was open in April 2026). The seed's two tax classes are placeholders for the same reason.

**What it'd take.** The client's accountant confirming the rates and which articles carry which, then correcting the list and the seed.

**Cost of not fixing.** The simulator could refuse a rate that is valid, or accept one that is not. The real tax authority decides in the end.

**Trigger.** The first conversation with a customer's accountant; before any demo in front of one.

---

### Deactivating a business unit leaves its outlets open

**Why it's here.** Surfaced on 2026-12-07. `deactivateBusinessUnit` does not cascade, like every other deactivation in the codebase, so a hotel can be closed while its restaurant stays open. `GET /v1/organization` then still lists the closed hotel, because an open outlet is inside it.

**What it'd take.** A decision: refuse to deactivate a unit that has active outlets, cascade, or leave it. Then a rule in the service and a test.

**Cost of not fixing.** A closed parent stays visible in the organization tree until its outlets are closed too. Nothing is wrong in the data.

**Trigger.** The first time an owner closes a unit that has outlets and asks why it is still shown, or the Administration screen gaining a "close venue" action.

---

### Web app: an account in more than one organization cannot choose

**Why it's here.** Surfaced on 2026-12-07 with the first piece of `apps/web`. The API answers `400 tenant_required` with the list of tenants when a user has access to several and sends no `x-tenant-id`. The web app sends no such header and has no screen to choose with, so such a user sees "This account belongs to more than one organization" and can only sign out.

**What it'd take.** A place to choose (the original frontend has none, so it is a new screen and needs the user's say), remembering the choice per browser, and the header on every request in `src/data/api/http.ts`.

**Cost of not fixing.** None while every account belongs to one tenant, which is every account today.

**Trigger.** The first person who needs access to two tenants, for example an accountant serving two owners.

---

### Web app: closed companies and venues look open

**Why it's here.** Surfaced on 2026-12-07. `GET /v1/organization` can list an inactive unit (while an open outlet is inside it) or an inactive legal entity, and marks them with `isActive`. The screens' view shapes have no such flag, so the web app shows them like any other.

**What it'd take.** An optional flag on the node and unit views, and a "Closed" chip in the context switcher and on Administration > Organization. A change to screens, so it needs the user's say.

**Cost of not fixing.** A closed hotel with an open restaurant looks open in the tree. Nothing can be done to it from the web app either way.

**Trigger.** With the entry "Deactivating a business unit leaves its outlets open", or the first time a venue is closed in a demo.

---

### Web app: API answer types are written by hand

**Why it's here.** Surfaced on 2026-12-07 (ADR 0021, "Settled with the first piece"). `apps/web/src/data/api/types.ts` repeats the shape of each answer the app reads. Nothing checks it against the route that produces the answer.

**What it'd take.** Either the API's serializers and the web app sharing types through a small package, or response schemas on the routes with types generated from them. The web app compiles with a different TypeScript version, which the choice has to survive.

**Cost of not fixing.** A route can change its answer and the web app finds out at run time. With three endpoints read, that is easy to keep in one's head.

**Trigger.** The first bug of that kind, or about ten endpoints read by the web app.

---

### Web app: the Menu cannot be switched off while the till is on

**Why it's here.** Surfaced on 2026-12-08. A cafe, restaurant or night club now starts with the till on, and the till depends on the catalog. Administration > Modules shows one switch that follows the catalog ("Menu"); switching it off for such a venue is refused by the server and the screen says that nothing was changed, without saying why. No screen switches the till.

**What it'd take.** A decision with the user on how the till appears in Administration (its own line, or switched together with the Menu), then a line in `SERVER_MODULE` or a second request, and a message that names the module in the way.

**Cost of not fixing.** An owner who tries to switch the Menu off for a venue that sells gets a message that explains nothing. Switching it off for a hotel still works.

**Trigger.** The user asking for the switch, or the next change to Administration > Modules. (The tablet app arrived on 2026-12-08; it lists only venues whose till is on and does not switch anything.)

---

### Web app and till app: no test opens them in a browser

**Why it's here.** Surfaced on 2026-12-07, and again on 2026-12-08 with `apps/till`. The original frontend has Playwright tests; they depend on its sample data and did not move. The first piece of the web app was checked in a headless browser by hand (sign-in, organization, a module switch, sign-out). The till app was checked by a script that works a whole day at the till against the real API with real sign-in: a wrong and a right PIN, a shift opened, a cash and a card sale, a reload, a close with a difference, log-out and sign-out. Neither check is in the repository, and CI runs only unit tests, typecheck, lint and build for both apps. The till matters more of the two: its screens are where a sale is made, and they share the design system and the request helper with the web app, so a change made for one can break the other.

**What it'd take.** Playwright in the workspace, a CI job that starts Supabase, the API and the built apps, runs `pnpm db:seed:organization` with a PIN, and runs the web app's sign-in flow with one screen per piece and the till's day.

**Cost of not fixing.** A change that breaks sign-in, routing or a sale in the browser passes CI.

**Trigger.** The next screen added to either app, or anyone other than the author changing `apps/web` or `apps/till`.

---

### Web app: the cafe's Today is missing three lists and the daily target

**Why it's here.** Decided on 2026-12-09 when Today moved in. The original shows, below the sales, what needs attention, low stock and open tasks, and beside the sales a target for the day. None has a backend: there is no inventory, no tasks, no record of findings, and nothing holds sales targets. The blocks were left out, not shown empty.

**What it'd take.** Each list returns as built (copy it from the original's `Today.tsx`) with its module: inventory for low stock, tasks for open tasks, and for "needs attention" a decision on what the first findings are; a pending fiscalization or a shift open since yesterday could be shown from what exists today. Targets need a place to enter them, per venue and month.

**Cost of not fixing.** Today is the sales and nothing else.

**Trigger.** The module behind each list; or the user asking for till findings on Today.

---

### Web app: the cafe's Menu has no margin, recipes or allergens

**Why it's here.** Decided with the user on 2026-12-09 when Menu moved in. The original shows per product its allergens, the recipe behind it, an estimated cost and margin, and a second tab that places products by volume against margin. Nothing here holds recipes, supplier prices or allergens, so those columns, two of the four figures above the table, and the tab were left out. What is shown: price, units sold and sales over 28 days.

**What it'd take.** Allergens are a field on an article in `catalog` and a screen to enter them. Cost and margin need recipes and supplier prices, or as a first step a cost entered by hand on the article. Each part returns as built: copy it from the original's `Catalogue.tsx` and `Portfolio.tsx`.

**Cost of not fixing.** The owner sees what sells, not what earns.

**Trigger.** Recipes or inventory being built, or the user asking for a cost on an article.

---

### The trading day compares with one day only

**Why it's here.** Surfaced on 2026-12-09. `readTradingDay` compares today with the business date seven days earlier, as the screen was built. When that day was a holiday, or the venue was closed, the comparison says little. A venue's first week has nothing to compare with and shows zeros beside its sales.

**What it'd take.** An average of the last four same weekdays, or saying on the screen that the earlier day had no sales at all. A decision with the user first: the screen's wording names one day.

**Cost of not fixing.** A misleading "+100 %" after a holiday.

**Trigger.** The first owner who asks why the arrow is wrong, or the analytics screens.

---

### Web app: Portfolio shows revenue and nothing else

**Why it's here.** Decided with the user on 2026-12-09 when Portfolio moved in. The original's group layer has four screens and judges a dozen measures: revenue against target, cost of goods, labour, an estimated contribution with a margin signal, utilization, guest ratings, open exceptions, the state of each venue's import. What this system records per venue today is revenue, so Portfolio shows revenue and its change, and Compare, Exceptions and the company page did not move. Expenses were left out on purpose although `GET /v1/overview` returns them: the only expenses in the ledger are cash paid out of a till.

**What it'd take.** Each measure returns as built (the original's `apps/group`) when something records it: targets need a place to enter them; costs need purchase invoices or the accountant's figures in the ledger, after which "result" can be shown honestly; exceptions need a decision on what the first findings are. The company page and Compare can come earlier, on revenue alone, if the user wants them.

**Cost of not fixing.** The owner sees which venue takes in how much, not which one earns.

**Trigger.** Costs reaching the ledger, or the user asking for Compare or the company page.

---

### Web app: decisions to make before it is hosted

**Why it's here.** Surfaced on 2026-12-07. Hosting is undecided (ADR 0021). Until it is, three things are in their development form: the sign-in session is kept in the browser's local storage (the Supabase client's default), the page is served without a content security policy, and `/v1` reaches the API through the dev server's proxy.

**What it'd take.** Choosing where the app is served from; then one origin for page and API or CORS rules on the API, security headers, and a decision on whether local storage is acceptable for the session or a server-side session is wanted.

**Cost of not fixing.** None in development. It must not go to a public address as it is.

**Trigger.** Choosing hosting, or the first address someone outside can open.

---

### Till app: one person at a tablet at a time

**Why it's here.** Decided with the user on 2026-12-08 for the first version of `apps/till`. A staff member logs in and stays logged in until they log out; a colleague logs in after that. Where several waiters share one till and each rings up their own sales, that means logging out and in between sales, or selling under whoever is logged in, which puts the wrong name and OIB on the receipt.

**What it'd take.** The tablet keeping several staff sessions at once (the server already allows a person several, and several people one venue) and a quick way to say who is selling: a tap on the name before a ticket, and a decision with the user on when the PIN is asked again.

**Cost of not fixing.** Sales under the wrong person: a shift's figures per staff member are wrong, and so is the operator the receipt reports to the tax authority.

**Trigger.** The first venue with more than one waiter at a till, or tables arriving (a tab belongs to a waiter).

---

### A company's invoice: only at a hotel's desk by card or cash, typed each time, for a Croatian OIB

**Why it's here.** Since 2026-12-23 a hotel's bill can be paid in a company's name: the receipt carries the buyer's name, address and OIB, the OIB goes to fiscalization, and cash above 700.00 EUR is refused (ADR 0022, "A receipt with a buyer"; ADR 0025, "A company's invoice paid at the desk"; CLAUDE.md, the web's thirty-third piece). What was left, each on purpose:

- **A company that pays by bank transfer gets nothing.** A supply to a taxable person paid by transfer is an e-invoice (eRačun; Fiscalization Act čl. 38), which only the exception for cash and card lets the till's receipt replace (čl. 39). An e-invoice needs an information intermediary, the financial core's Invoice and Payment (parked, ADR 0017), receivables, and a way to match the transfer. Such a guest leaves with "Check out without payment" and stays on the Unpaid tab.
- **The buyer is typed with each payment.** There is no register of companies: not on the reservation, not as a Party of the financial core. A company whose people stay every week is typed every week, and two spellings of one company are two buyers.
- **A Croatian OIB only.** A foreign company cannot be named. What is issued to one was not verified (it is outside the e-invoice; the Act says nothing else).
- **Only a hotel's desk names a buyer.** The tablet at a counter has no screen for one, so a company that wants an invoice ("R1") for a lunch gets a plain receipt. The receipt's columns and the till's rule are ready for it; `issueSaleInTx` passes no buyer.
- **A wrong buyer is corrected by cancelling the invoice and issuing another.** The rulebook has a correction of a recipient's OIB on a fiscalized receipt (čl. 11), which was not worked through.
- **Not verified, for the customer's accountant:** who chooses between the receipt and the e-invoice when a company pays at the desk; whether the 700 EUR limit, worded as the payer's duty, also binds the seller who takes the cash; whether tourist tax belongs on a company's invoice; whether a company's invoice must carry more than a guest's own (the VAT Act as in force from 1 January 2027 was not read).

**What it'd take.** For transfers: the e-invoice project, which opens with choosing an intermediary and reading its interface, and builds Invoice and Payment in the financial core. For the register: buyers as Parties (the financial core has them, with tax ids), offered by name on the payment form and on the reservation; a migration and a lookup through `@bi/financial-api`. For a counter: a "Račun na tvrtku" step in the till app before the payment, in Croatian, and a buyer on `IssueReceiptInput`. For foreign buyers: the accountant's answer first.

**Cost of not fixing.** A hotel whose corporate guests pay by transfer, which is most of them at a business hotel, still settles those stays outside the system. Typing a company each time is slow and invites two spellings. A restaurant cannot give a company an invoice at all.

**Trigger.** A hotel that invoices companies by transfer (the head of reception's answer will say how often); the first restaurant or cafe asked for an invoice in a company's name; the accountant's answers.

---

### Till: a printed receipt's issuer is today's, it has no QR code, and only the reception prints

**Why it's here.** Since 2026-12-23 the reception prints a guest's invoice, the receipt that takes one back and the bill preview (ADR 0022, "Printing a receipt"; CLAUDE.md, the web's thirty-second piece). What was left, each on purpose:

- **The issuer is read when the receipt is read, not stored on it.** A receipt holds the company's id and the premises' and register's codes as they were; the company's name and OIB and the premises' name and address are read from the financial core as they are now. A receipt printed again after a company was renamed or its premises moved would differ from the paper first handed over. Decided with the user for as long as fiscalization is simulated.
- **A company has no address of its own.** The page carries the premises' address. The VAT Act asks for the seller's "adresu" (čl. 79 st. 1 t. 2) and does not say whether that is the registered seat.
- **No QR code.** The rulebook (čl. 17, 18) gives its minimum content and size; the address of the tax authority's checking page, the separator and the formats are in a technical specification that was not found. While fiscalization is simulated there is nothing true to encode.
- **Which regulation gives a consumer receipt's content beyond čl. 7 of the Fiscalization Act was not read** (the General Tax Act, the VAT rulebook). The page carries what čl. 79 st. 1 of the VAT Act lists for a seller. The VAT Act as in force from 1 January 2027 was not read either.
- **No registration card.** Nothing found requires a guest's signature on one, and it would put guests' particulars on paper. Asked of the user, who left it out; a head of reception may say otherwise.
- **A till at a counter prints nothing** (see the next entry).

**What it'd take.** For the issuer: columns on `app.receipts` for the company's name and OIB and the premises' name and address, written when a receipt is issued, with `readReceiptIssuer` falling back to the financial core for receipts issued before; a migration on an insert-only table, strict work, about a day. For the seat: an address on the legal entity (or on its own party), which is the financial core. For the QR code: the technical specification, a small generator (a dependency or about two hundred lines), and a place on the page of at least 2 by 2 centimetres.

**Cost of not fixing.** None while fiscalization is simulated: every page says it is no fiscalized invoice. With a real client, an invoice without the QR code breaks čl. 7 of the Act (fines from 2,650 EUR), and a reprint after a change of name would not match the original.

**Trigger.** The real tax-authority client: all three belong before the first receipt it accepts. The accountant's answer on the seat, whenever it comes.

---

### Till app: no printing, no offline, no search in receipts

**Why it's here.** Agreed with the user on 2026-12-08. `apps/till` covers a working day: log-in, shift, sale, receipt, cancelling, cash in and out, close. Not there: printing a receipt (the buyer must be given one), working without a connection, installing to the home screen, and finding a receipt other than by scrolling back through the register's list ("Show earlier", 50 at a time).

**What it'd take.** Printing needs a decision on the printer and how the tablet reaches it. Offline is a design of its own (ADR 0017 postpones it). Search is a field over the existing route's filters (`businessDateFrom`, `businessDateTo`), or a new filter by number.

**Cost of not fixing.** A buyer gets no paper. Cancelling a receipt from last month means a lot of tapping.

**Trigger.** The first real counter for printing; the first complaint about finding an old receipt for search.

---

### Till app: a ticket changed after a lost answer is not rung up as changed

**Why it's here.** Noticed on 2026-12-08 while deciding how cash movements repeat. A ticket keeps one request id until a receipt comes back, and the server answers a repeated id with the receipt it already issued, without comparing the request. If the answer to a sale is lost on the way back and the person adds an article before paying again, they get the first receipt, without the added article. Nothing is charged twice and the receipt on screen is the true one, but nothing tells the person that it is not what they just rang up. (Cash movements take the other side: what is entered changing makes a new id.)

**What it'd take.** In `apps/till/src/screens/Sale.tsx` or the Counter: when the answer says `repeated` and its lines are not the ticket's, say so beside the receipt ("This ticket had already been rung up before your change"), and keep the difference on a new ticket.

**Cost of not fixing.** Rarely, an article that was handed over is on no receipt until someone notices.

**Trigger.** The next change to the sale screen, or working without a connection, where a lost answer stops being rare.

---

### Multi-currency support (Phase 3)

**Why it's here.** Surfaced in Session 1.5 alongside the Transaction/TransactionLeg domain-model.md update. Phase 2's Transaction will carry currency on the header (single-currency-per-Transaction); the TransactionLeg `currency`, `fx_rate`, and `amount_in_base_currency` columns are removed from the domain prose and deferred to Phase 3. Real Croatian businesses do have multi-currency transactions (EUR invoices from EU suppliers, HRK cash register, etc.), so this isn't a permanent gap.

**What it'd take.** Phase 3 work spans (1) FX rate ingestion and storage, (2) functional-currency declaration on `LegalEntity` (currently `default_currency` exists but isn't load-bearing for multi-currency math), (3) reintroduction of leg-level `currency` and `fx_rate` columns on `app.transaction_legs`, (4) `amount_in_base_currency` precomputation column with the `amount * fx_rate` invariant, (5) balance check moved from "sum of debits = sum of credits" to "sum of base-currency debits = sum of base-currency credits" (or a per-currency variant — TBD), (6) FX revaluation workflows for foreign-currency balances at period-end.

**Cost of not fixing.** Phase 2 ships a single-currency-per-Transaction limitation. Acceptable if early customers operate primarily in EUR (Croatia is on EUR since 2023), but the first real customer with cross-border transactions will hit this.

**Trigger.** First real consumer with a cross-border transaction need, OR Phase 3 begins (whichever is earlier).

---

### Table service: nothing can be handed to a guest before the receipt

**Why it's here.** Surfaced on 2026-12-09 (ADR 0023, decision 2). A guest who asks what they owe is told from the screen. A printed pre-bill is a document in its own right; `docs/modules/till.md` notes that it must carry »OVO NIJE FISKALIZIRANI RAČUN«, and what else the Fiscalization Act (NN 89/2025) requires of a document given before the receipt **was not checked**.

**What it'd take.** Reading the Act and its rulebook on this point, as was done for ADR 0022, then printing (which the till does not have at all), then the pre-bill itself.

**Cost of not fixing.** None in software. A venue that hands out handwritten totals does so at its own risk, as it does today.

**Trigger.** Printing; or the first venue that asks for a pre-bill.

---

### Table service: what was taken off a table is recorded and shown to nobody

**Why it's here.** Surfaced on 2026-12-09 (ADR 0023, decision 5). Every removal from a tab is a line with who did it, when and why, and a tab that was emptied stays on record. That is the control against a sale that disappears before it is paid. No route lists removals and no screen shows them, so today the control exists only for someone who reads the database.

**What it'd take.** A read over `tab_lines` where `removes_line_id` is set, per venue and day, with the tab's table and whether it was paid; then a place for it in the owner's app, which has no such screen in the original frontend.

**Cost of not fixing.** The record is kept and unused. An owner cannot see that one waiter empties three tables a night.

**Trigger.** The first owner who asks; or permissions per staff member, which raise the same question for cancelled receipts.

---

### Table service: a price changed during service changes what a table pays

**Why it's here.** Surfaced on 2026-12-09 (ADR 0023, decision 3). A tab stores what was ordered, not amounts; the price is read when the receipt is issued. If the price list is edited while a table is being served, the table pays the new price for what it ordered at the old one, and the total the waiter said earlier is no longer the total.

**What it'd take.** Either the tab line keeps the price it was ordered at and the till accepts that price from table service (a second place where a price is decided; rejected in ADR 0023), or the catalog refuses a price change while the venue has open tabs. Neither is decided.

**Cost of not fixing.** Nothing changes prices on a schedule, so this needs someone editing the price list in the middle of service. Then a guest is charged differently from what they were told.

**Trigger.** Happy hours or any priced-by-time feature; or the first complaint.

---

### Table service: a tab can stay open for days

**Why it's here.** Surfaced on 2026-12-09. Closing a till shift is not blocked by open tabs (ADR 0023, decision 9: the next shift takes the tables over), and nothing else looks at how long a tab has been open. A table that walked out, or a tab opened by mistake and forgotten, stays open until someone takes everything off it with a reason. The floor shows since when a table has been served, with the time only, not the day.

**What it'd take.** A decision first: is a tab left open at the end of the business day a mistake to be shown, or to be closed by someone with a reason ("guests left without paying")? Then the date on the floor, and that closing.

**Cost of not fixing.** A forgotten tab keeps a table looking occupied, and what was on it is neither sold nor written off.

**Trigger.** A real venue's first week; or the day's closing across registers, which is deferred for the till as well.

---

### Accommodation: guests are reported to a simulator, not to eVisitor

**Why it's here.** Built on 2026-12-14 (ADR 0027, decision 6). Every report of a guest goes to `createSimulatedGuestRegistration`, which refuses what eVisitor is documented to refuse and reports to nobody. The screens say so. A hotel using this registers its guests in eVisitor by hand as well.

**What it'd take.** A client of eVisitor's Web API behind `GuestRegistrationPort`: log-in with the hotel's credentials and an API key (test platform first), its code lists (towns of Croatia, document types, kinds of service, ways of arrival, payment categories allowed for the establishment), the establishment's code per venue, the border crossing and date for a resident outside the EU, cancelling a report, and the mode in `apps/api/src/guest-registration.ts`. And how a hotel gets test credentials, which was not found.

**Cost of not fixing.** Double entry at the reception. A guest not registered in eVisitor within a day is an offence of the hotel (Zakon o turističkoj pristojbi, čl. 27).

**Trigger.** The first real hotel; or a decision to connect to eVisitor's test platform.

---

### Accommodation: a pending report is sent again only when someone asks

**Why it's here.** Built on 2026-12-14. A report that was refused or found the register unreachable stays pending until something else about the stay happens or someone presses "Send again". Nothing tries again on a schedule; the same gap as a pending fiscal receipt.

**What it'd take.** A job that sends what is pending, with a limit and a backoff, run where the API runs.

**Cost of not fixing.** A report that failed at midnight waits for the morning shift; the law gives a day.

**Trigger.** A real eVisitor client; or a hotel whose reception is not staffed at night.

---

### Accommodation: three rules of the tourist tax are ours, not the law's

**Why it's here.** Decided on 2026-12-14 (ADR 0027, decision 4). The Act does not say on which day a person's age is counted, nor how half of an amount is rounded. We count age on the day of arrival and round a half cent up. And a booked adult not yet entered is charged the whole amount.

**What it'd take.** An answer from the client's accountant or the tourist board, and a change of `taxOfGuest` or `halfOf` if it differs.

**Cost of not fixing.** A cent per night here and there, or a teenager charged half a night too long. eVisitor works the hotel's obligation out itself from the reports, and the two figures are not compared.

**Trigger.** Before the first real guest is invoiced.

---

### Accommodation: a guest joins and leaves with the stay

**Why it's here.** Built on 2026-12-14. A guest's arrival and departure are the stay's check-in and check-out. A guest who comes a day later, or leaves a day early, is reported with the stay's moments and charged the tourist tax for every night of it.

**What it'd take.** An arrival and a departure per guest, defaulting to the stay's; the tax worked out per guest per night they were there; the reports sent per guest.

**Cost of not fixing.** A wrong night or two in the register and on the bill, for families and groups that do not arrive together.

**Trigger.** The first hotel that asks.

---

### Accommodation: a longer stay costs the same, and a full house stops an extension

**Why it's here.** Left out of changing a stay on 2026-12-21 (ADR 0024, "Changing a stay"; decided with the user). A reservation has one price per night, so a guest who extends pays for the added nights what they paid for the first, whatever the hotel charges that weekend. A guest in the house whose room is held for an added night is refused, and the receptionist moves the other reservation or the guest by hand with "Change room": nothing offers the rooms that are free for the whole longer stay. Since 2026-12-22 the room type, the rate plan and the price of a reservation **that has not arrived** can be changed (`changeReservationTerms`: the price kept, or the one a new booking would get; ADR 0024). For a guest in the house they still cannot, no price is typed at a desk (a negotiated price needs a reason and someone allowed to give it), and a stay cannot be split across two rooms.

**What it'd take.** For the price: a price per night on the stay (a table of nights, or a list on the reservation), which the bill, the invoice lines and the revenue figures would then read; strict work. For the rooms: a read of the rooms of the type that are free for given dates, and an optional room on the change of dates; about half a day. A change of room type for a guest in the house is a new price from tonight on and so comes after the first.

**Cost of not fixing.** A hotel that prices by the night loses the difference on every extension, or re-books the guest under a second number. On a busy night an extension takes two steps where one would do.

**Trigger.** Prices by season or by day of the week; or the first hotel that says how it prices an extension.

---

### Accommodation: nothing says how long a guest's name and contact are kept

**Why it's here.** Surfaced on 2026-12-10. A reservation holds a name and, when given, an e-mail and a phone number. They are never logged, but they are kept for good: nothing deletes or blanks them, and the application's roles cannot (no delete, and the guest columns cannot be updated).

**What it'd take.** A decision on how long a stay's personal data is needed (the tourist board keeps eVisitor's for ten years, rulebook čl. 7 st. 6; nothing says how long a hotel keeps its own copy, and the guest-book rulebook with its two years ends on 1 January 2027), and an audited erasure that blanks the guest of old reservations without removing the stay from the figures. CLAUDE.md already says erasure is a separate operation, not ordinary CRUD.

**Cost of not fixing.** None on demo data. On real guests it is a GDPR question from the first reservation.

**Trigger.** Before the first real guest is entered. Guest registration (ADR 0027) added a stay's guests with their documents' particulars; only the document number is erased, after the departure is reported. The rest is kept for good like the reservation's name.

---

### Accommodation: everything that books a room in a venue waits for one lock

**Why it's here.** Chosen on 2026-12-10 (docs/modules/accommodation.md, "The venue's booking lock"). Making a reservation, moving one, and taking a room or a type out of use all take one advisory lock per business unit, which is also what hands out reservation numbers. With the lock removed, the test that books five stays into two rooms at once fails on the exclusion constraint, so the database stays right without it; the lock is what turns a constraint error into "no room free".

**What it'd take.** A lock per room type, or no lock and a retry on the exclusion constraint, with the reservation number moved to its own sequence per venue.

**Cost of not fixing.** None for a reception: a handful of reservations a minute.

**Trigger.** A connection to a booking site, where many requests for one hotel can arrive at once.

---

### Accommodation: an invoice is cancelled whole, and the money goes back by hand

**Why it's here.** Built on 2026-12-11 (ADR 0025, "Cancelling an invoice"). A hotel invoice is cancelled as a whole and the bill is then paid again; part of an invoice cannot be taken back. Since 2026-12-15 the person at the desk must hold `cancel-receipts`, as at the till. Nothing records that the money went back: a cash invoice cancelled lowers what the open shift's drawer should hold, and a card is refunded on the terminal, outside the system. A cancellation is issued on the register that issued the invoice, in whatever shift is open there, however long ago the invoice was.

**What it'd take.** An owner's approval before a cancellation, which belongs with roles and is already listed for the till; a partial cancellation, which the till does not have either; a refund recorded as a payment, which belongs with the financial core's Payment.

**Cost of not fixing.** A receptionist who holds `cancel-receipts` can cancel any invoice of any past stay and take its cash out of today's drawer; the cancellation names them and the reason, and the closing of the shift shows it, but nothing stops it.

**Trigger.** The first hotel whose owner asks for approval or for partial cancellation.

---

### Accommodation: a bill is paid when the stay ends, never before

**Why it's here.** Decided for paying at departure on 2026-12-11: paying a bill of a guest in the house checks them out in the same transaction, so that the nights on the invoice are the nights stayed. A guest who wants to settle the evening before an early taxi cannot; neither can one who pays the extras as they go.

**What it'd take.** An invoice for nights not yet slept is an advance in law, which is step 3 of the bill (ADR 0025) and waits for the accountant's answer on how an advance is netted. Paying extras as they go would be a third bill, or a sale at the till that never touches the stay.

**Cost of not fixing.** The reception takes the payment at the moment of departure, or lets the guest leave "without paying" with a reason and takes it afterwards from the bill's page.

**Trigger.** Advances (ADR 0025, step 3).

---

### Accommodation: a paid bill is still worked out from today's settings

**Why it's here.** Surfaced on 2026-12-11. A bill has no row: it is worked out from the reservation, the charges and the venue's settings each time it is read, also after it is paid. Nights and charges of a paid bill cannot change, but the tourist tax is read from the settings as they stand, so entering next year's amounts changes what an old stay's bill adds up to. The invoice is a receipt and does not change; the bill beside it then shows another total. A paid bill's balance is zero whatever it adds up to (`serializeGuestBill`).

**What it'd take.** Show a paid bill from its receipt's lines and not from the calculation; or keep the tourist-tax amounts by date (a table of amounts with a "from" date), which the yearly change needs anyway.

**Cost of not fixing.** After a change of the tourist tax, the "Charges" figure of older paid stays differs from "Paid" by the difference in tax. Nothing in the ledger or on an invoice is wrong.

**Trigger.** The first January a hotel is live; or the settings screen.

---

### Accommodation: a stay that left unpaid stays listed until it is invoiced

**Why it's here.** Built on 2026-12-11. A guest may leave without paying at the desk, for a reason; the stay is then on the front desk's Unpaid tab until its bill has an invoice or nothing on it. A stay whose invoice was cancelled, or that got a charge after it ended, is listed the same way. There is no way to write a debt off, to send the bill to a company (an e-invoice, ADR 0025 step 4), or to take a transfer. Anyone at the reception may let a guest leave unpaid: there are no permissions yet.

**What it'd take.** Invoices to companies (step 4); a write-off with an owner's approval, which is an accounting decision for the user's accountant; a permission for leaving unpaid, with roles.

**Cost of not fixing.** A company's stay can only be settled by card or cash at the desk (since 2026-12-23 with the invoice in the company's name; see "A company's invoice: only at a hotel's desk by card or cash, typed each time, for a Croatian OIB"). A debt nobody will pay stays on the list.

**Trigger.** Business guests (ADR 0025, step 4); permissions for staff with a PIN (ADR 0026, third stage).

---

### Web app: a payment at the reception asks for a name and a PIN, and its shift is opened elsewhere

**Why it's here.** Decided with the user on 2026-12-11. An invoice must carry the OIB of the person who issues it, and the web app's signed-in user is not a staff member, so the reception says who they are with the name and PIN they use at a till (ADR 0025, "Who issues it", revised). The web app keeps that log-in in memory until the page is reloaded. The reception's drawer is counted in and out in the till app, on the reception's register; the web app has no screen for it and says "has not been counted in" when no shift is open.

**What it'd take.** Linking a sign-in account to a staff member, so that a receptionist signed in as themselves needs no PIN: the link is the second stage of roles (ADR 0026), the PIN-less payment the third. A way to open and close the reception's shift from the hotel's own screens, if hotels ask; it would be a new screen.

**Cost of not fixing.** Two apps at a reception: the till app in the morning and the evening, the web app all day. A page reload asks for the PIN again.

**Trigger.** The link from a sign-in account to a staff member (ADR 0026, second stage) and what follows it in the third; or the first hotel that finds the second app a nuisance.

---

### The demo hotel's reception shift is left open by the seed

**Why it's here.** Built on 2026-12-11. `pnpm db:seed:organization` with the staff PIN set pays the demo hotel's past stays at the reception and leaves a shift open for today, so that a payment can be tried from the web app at once. A shift it finds open it uses and never closes, also one it opened on an earlier day: that drawer may be somebody's. So on a database seeded day after day the reception has one shift that runs for days, until it is closed in the till app.

**What it'd take.** Nothing, or closing in the seed a shift that the seed itself opened on an earlier day, which needs a way to know it was the seed's.

**Cost of not fixing.** Demo data only: the closing screen of that shift shows several days of cash.

**Trigger.** If it confuses someone looking at the demo.

---

### Accommodation: housekeeping has departure cleans only

**Why it's here.** Built on 2026-12-14 as the first step of housekeeping (ADR 0024, "Housekeeping: cleaning tasks"). Two things were asked of the user and not answered, and were built as proposed: there are no stayover cleans, because how often an occupied room is cleaned is the hotel's own rule; and "Mark as clean" stays in a room's drawer. Since 2026-12-15 an attendant linked to a staff member has "My rooms" (ADR 0026, decision 17); an attendant without a sign-in still has their rooms started and marked as cleaned on the supervisor board.

**What it'd take.** The user's rule for stayover cleans (every day, every few days, on request), then a second kind of task and how it comes to exist without a nightly job. Then ask again whether "Mark as clean" stays.

**Cost of not fixing.** A room is cleaned only between guests as far as the system knows.

**Trigger.** The user's answer on stayover cleans.

---

### Accommodation: for a guest who leaves early, the bill on screen counts tonight and the payment does not

**Why it's here.** Found on 2026-12-23 while building the minibar; as old as paying at departure. A bill read for a guest in the house counts every night up to tonight. A payment ends the stay, so it charges the nights stayed. For a guest who leaves before the last night booked, the check-out dialog and the Guest bill show a night more than the receipt will. Since that day the payment form refuses to take a total nobody was told and shows the right one, so nothing wrong is charged; the first figure on the screen is still too high.

**What it'd take.** `GET reservations/:id/bill` with a flag for "as if checked out now" (`loadBill` has it: `asCheckedOutOn`), asked by the check-out dialog and the payment form. The Guest bill keeps showing tonight, and says so.

**Cost of not fixing.** An extra press, and a receptionist who first reads out the wrong amount.

**Trigger.** Next change to check-out.

---

### Accommodation: the minibar keeps no stock and cannot collect from a guest who has left

**Why it's here.** Built on 2026-12-23 (ADR 0025, "The minibar, from the housekeeper's phone"). What was used is recorded; what to put back is not. Guests who stay on are not checked, which waits for the hotel's rule for occupied rooms. What is found after the guest has paid is a debt on the Unpaid tab, or is taken off. The seed's prices and tax classes are placeholders.

**What it'd take.** Refilling: a list of what was used per room, from the checks' own lines (a check stores only how many). Daily checks: the rule for stayover cleans first. Collecting: a card kept on file, which is a payment provider and a legal question.

**Trigger.** The head of reception's answers: when the minibar is checked, and what happens to what is found too late.

---

### Accommodation: lost and found has no photo, no period, and the hotel's venues only

**Why it's here.** Built on 2026-12-23 (ADR 0024, "Lost and found"). Left out on purpose: a photo; valuables logged apart, with a safe and two people; what posting an item cost and who paid; a reminder that something has been kept long; found things at a restaurant or a cafe, which have no rooms and no stays. Nothing says how long a record is kept, although its description and its closing note can name a person. The Property Act was read in the 2015 consolidated text only.

**What it'd take.** A photo needs file storage, which nothing here uses yet. A reminder needs the hotel's own period; then it is one more kind of exception. Lost property elsewhere means a table that knows no rooms, probably beside `tasks`. Erasure belongs with the guests' own (ADR 0027).

**Cost of not fixing.** Items can sit for years with nobody told. The status filter and the date show them to whoever looks.

**Trigger.** The head of reception's answers: how long things are kept, who decides on disposal, whether valuables are logged apart, whether items are posted.

---

### Accommodation: a clean has no checklist and uses nothing

**Why it's here.** Left out of the first step of housekeeping on 2026-12-14. The frontend's task has a checklist (Tasks and checklists), a room standard and what the clean used (Room standards, Linen, inventory), and beside the board maintenance faults. (Its lost-and-found register was built on 2026-12-23.) Here a finished clean carries an optional note and nothing else; a note is not a maintenance request and nobody is told of it. Since 2026-12-18 a housekeeper can report a fault from the room being cleaned ("Report an issue"), which is a task for maintenance; the note itself is still only a note.

**What it'd take.** Each has its own data to decide first: checklists are a shared module of the frontend; consumables need an inventory; maintenance is a module of its own.

**Cost of not fixing.** A broken lamp written into a clean's note, and not reported as an issue, is a line in the task's drawer. Nothing counts what cleaning uses.

**Trigger.** The frontend's Tasks and checklists, Inventory or Maintenance.

---

### Accommodation: when a room was out of order is not kept

**Why it's here.** Chosen on 2026-12-10 to keep the second slice narrow (ADR 0024). A room's row holds since when and why it is out of order now; returning it to service clears that, and nothing records the period.

**What it'd take.** A table of out-of-order periods per room (since, until, reason, by whom), written by the two operations that exist, with the present state read from the open period.

**Cost of not fixing.** Occupancy for a past day cannot leave out the rooms that could not be sold that day, which is how the frontend defines it. Since 2026-12-15 the group view shows a hotel's occupancy (`countRoomNights`), with every room not deactivated counted as available every night; its definition says so.

**Trigger.** The hotel's Today or Revenue screen; maintenance; or an owner who finds the group view's occupancy too low for a hotel with rooms out of order.

---

### Accommodation: a room move is not in a reservation's history

**Why it's here.** True since the first slice and sharper since 2026-12-10: taking a room out of order moves every reservation that holds it to another room. The answer says which went where and the screen shows it once; the reservation's own history says nothing, because the history holds statuses only.

**What it'd take.** A second kind of event in `metadata` (from which room to which, when, by whom, why), written by `changeReservationRoom`, a check-in that names another room, and `setRoomOutOfOrder`; and the drawer showing it.

**Cost of not fixing.** A guest told "room 204" at booking finds another number at check-in and nobody can say when or why it changed.

**Trigger.** The first real reception; or the audit-log entity.

---

### Accommodation: nobody is made a no-show or checked out by the clock

**Why it's here.** Chosen on 2026-12-10. A guest who does not come stays among the arrivals, with the room held, until the stay's last night. After that the reservation is simply no longer listed, and stays `confirmed` for good. A guest who does not leave stays in the house and keeps the room. Both wait for a person. The demo seed checks forgotten guests out when it runs; nothing does in a real hotel.

**What it'd take.** A nightly job per venue (the first scheduled work in the codebase) that marks no-shows after the first night, as most hotels do, and at least lists overstays; and the user's say on whether a no-show keeps its room for the remaining nights.

**Cost of not fixing.** Reservations left `confirmed` for stays that never happened, and a room that cannot be sold for any night of such a stay until someone marks the no-show.

**Trigger.** The guest's bill, where a no-show is often charged; or the first real reception.

---

### Accommodation: one department, one tax class; no price list for extras

**Why it's here.** Decided on 2026-12-10 (ADR 0025, decision 6), following the frontend, where a charge is a department, words and an amount. A restaurant charge with food and wine in it has two VAT rates and must be typed as two charges. (What a minibar item costs comes from the hotel's list since 2026-12-23, when housekeeping records it; a charge typed at the reception still has it typed.) The VAT rate on a minibar, on laundry and on parking **was not verified**.

**What it'd take.** Extras as articles of the catalog (a price and a tax class each), which the till's receipt already understands; or charges that arrive from the restaurant's and the bar's own tills as a way of paying there ("to the room").

**Cost of not fixing.** Typing, and the chance of a charge under the wrong department carrying the wrong rate onto an invoice.

**Trigger.** The first real hotel with a restaurant; or the step that issues the invoice, if the accountant asks for item-level lines.

---

### Accommodation: nobody is charged for not coming, or for leaving early

**Why it's here.** Decided with the user on 2026-12-10: an early departure pays the nights stayed. A cancelled reservation and a no-show have an empty bill. Hotels commonly charge the first night of a no-show, a late cancellation, or the nights booked on an early departure.

**What it'd take.** The user's rules for each, probably per rate plan ("Non-refundable" already promises one), and a fee line worked out like a room night; and a check of how such a fee is taxed, which **was not looked at**.

**Cost of not fixing.** A fee can only be typed by hand under "Other", and only while the guest is in the house, so not at all for a no-show.

**Trigger.** Advances (ADR 0025, step 3), where a non-refundable booking is paid before arrival; or the first hotel that asks.

---

### Web app: a new hotel cannot be set up from screens alone

**Why it's here.** Since 2026-12-22 whoever runs a hotel sets up its room types, rooms and rate plans on tabs of Rooms, and an owner its bill settings (CLAUDE.md, the web's thirty-first piece). What is left, each because it was not part of that change:

- **Tax classes and ledger accounts have no screen.** The bill settings choose from the company's tax classes and liability accounts, which the seed makes. A company with no tax class is told so on the tab and can do nothing there.
- **The reception's premises, cash register and till settings have no screen** either (nor do a cafe's): without them no bill can be paid.
- **A manager cannot set the tourist tax.** The server lets a manager save the bill settings (`accommodation.setup`), but the tab shows the tax classes and the account by name, and only an owner may read those (`ledger.read`). A read of the names for whoever sets a hotel up would open the two amounts to a manager.
- **No reordering.** A new room type or rate plan goes after the last one. The web app sends that place itself, because `createRoomType` and `createRatePlan` put one added without a place at 0, before the others, as `createTaskTemplate` did until 2026-12-21.
- **A changed tourist tax or tax class applies to nights already stayed** on every bill not yet invoiced, because a bill is worked out when it is read. The tab says so before anything is saved. Fixing the amounts per night as they are stayed is the same work as "Accommodation: a paid bill is still worked out from today's settings".

**What it'd take.** A screen for a company's tax classes (and, for accounts, at least a choice from the chart), which is the financial core and strict work; a setup screen for a venue's till (premises, register, accounts); a small read in accommodation that names the tax classes and the account already set; "after the last" as the server's own default, with its test.

**Cost of not fixing.** A hotel that is not the demo is still set up partly through the API. Each January the owner, not the manager, enters the new tourist-tax amounts.

**Trigger.** The first hotel that is not the demo.

---

### Web app: the hotel's three screens show less than the original's

**Why it's here.** Moved on 2026-12-10 with accommodation, and brought closer on 2026-12-11 with paying at departure: the guest bill has its payments, paid and balance back, and check-out takes the payment. Two things it has that the original has not: an invoice can be cancelled, and a charge can be added after check-out. Still less than the original: Front desk has no expected time of arrival and no balance column; a bill is paid whole, by card or cash, with no deposit and no bank transfer; Reservations has no balance or guest profile; a room's drawer has its stays and no maintenance or consumption. `apps/web/README.md` lists each difference.

**What it'd take.** Each returns as built in the original (`aidea-systems/AIDEA-HoReCa`, commit `a878006`) with the step that gives it data: deposits with advances, bank transfers with invoices to companies, the guest's profile and what a clean used with guest registration and housekeeping, maintenance with its own module.

**Cost of not fixing.** None for a private guest who pays at departure. A deposit or a company's stay is handled outside the system.

**Trigger.** Each later step of accommodation.

---

### Web app: a switched-off screen shows for a moment after a reload

**Why it's here.** Found on 2026-12-10 by the browser check of the hotel's screens; it is as old as the first piece. `useDisabledModules` answers "nothing is off" until the switches have been read, so a screen opened by its address right after a full reload is drawn, asks the server, is refused (403) and shows its error for about 200 ms before the switches arrive and the screen and its links go away. Nothing is disclosed: the server refuses the read.

**What it'd take.** The shell waiting for the switches before it draws a unit's screens and navigation, the way it already waits for the organization (`src/app/shell/AppShell.tsx`), with an error state for when they cannot be read.

**Cost of not fixing.** A flicker and one 403 in the browser's console, only for a module that is off and only by its address.

**Trigger.** Before the web app is hosted; or the first time someone reports it.

---

### Roles: a person cannot be removed, and a change leaves no history

**Why it's here.** Built on 2026-12-14 (ADR 0026, second stage). Administration > Users hands roles out and takes them back. Two things it leaves:

- Nobody is removed. Taking back every role closes everything to a person; their profile stays in the list with "No role", and their access row stays on. A user whose access row was switched off in the database is still listed.
- A change of a name leaves no history. Who was handed which role, by whom, and when it was taken back is in `app.access_grants` for good, but no screen shows a grant that was taken back.

**What it'd take.** For removal: a service-mode write to the access row behind a route for an owner, and the list reading that row. For history: a tab in the user's drawer over the grants, standing and taken back.

**Cost of not fixing.** A list that grows with everyone who ever had a role.

**Trigger.** The first customer who lets someone go.

---

### Roles: people are added by a command, not invited

**Why it's here.** Decided with the user on 2026-12-14 (ADR 0026, decision 10). Creating a sign-in account needs the Supabase service key, and an invitation needs mail delivery. Neither is in the API process. `pnpm users:add` creates the account with a password read from the environment, which someone then has to tell the person.

**What it'd take.** With hosting decided: the service key available to one narrow part of the API (or a separate small process), Supabase's invitation by e-mail, mail delivery set up, and a screen for it in Administration > Users. And a way to remove a person: today the access row can only be switched off in the database.

**Cost of not fixing.** A password travels by hand. Nobody can change their own password from the app (no such screen exists either).

**Trigger.** Choosing hosting; the first customer with more than a few users.

---

### Roles: a manager cannot add staff or set a PIN

**Why it's here.** Decided on 2026-12-14 (ADR 0026, decision 6). Staff records and PINs are asked at the group, because one staff member works at several venues with one PIN: a manager who set a PIN at their venue would set it for the others. So only an owner manages staff. A manager sees the names at the venue.

**What it'd take.** A rule for who may change a person shared between venues: a manager may add a person and assign them to venues the manager reaches, and may change or reset only someone all of whose venues the manager reaches. `staff.manage` then splits in two.

**Cost of not fixing.** The owner adds every waiter.

**Trigger.** Permissions for staff with a PIN (ADR 0026, third stage), where staff are looked at again; or the first manager who is not the owner.

---

### Roles: the ledger's routes are open to an owner only

**Why it's here.** Decided on 2026-12-14 (ADR 0026, decision 6). `/v1/accounts`, `/v1/transactions`, `/v1/periods` and the rest of the financial core list across companies, with the company as an optional filter. They ask `ledger.read` or `ledger.manage` at the group. A finance user at one company therefore cannot read that company's ledger; such a user sees the Portfolio and nothing else.

**What it'd take.** Each listing restricted to the companies the caller reaches, each read and write by id checked against the row's company, and the routes asked "anywhere" with that filter. Then the finance role gains `ledger.read`.

**Cost of not fixing.** None today: no screen calls these routes.

**Trigger.** The first finance screen (the frontend's Finance, Reports), or an accountant who is given an account.

---

### Roles: the frontend's templates and the server's roles are two lists

**Why it's here.** Built on 2026-12-14. `apps/web/src/core/access/roles.ts` says which screens a role opens; `apps/api/src/access.ts` says which routes it may call. They agree because each role's permissions were written from what its screens call, and a browser run signed in as a receptionist and a housekeeper found nothing refused. Nothing checks it again. A screen that gains a request, or a role given a new screen on one side only, shows as a refusal in the browser and in no test.

**What it'd take.** A test that walks each role's connected screens against a running API and fails on any `not_permitted`, kept with the other browser checks once those are in CI. Or a single list of "this screen calls these permissions" that both sides read.

**Cost of not fixing.** A person meets "Your role does not include this" on a screen their role shows them.

**Trigger.** The browser checks moving into CI; the first such report.

---

### Roles: logging in with a PIN returns the person's whole staff record

**Why it's here.** Noticed on 2026-12-14. `POST .../staff/:id/sessions`, `verify-pin` and `GET .../staff-sessions/current` answer with the staff member as the owner's staff screen sees them: OIB, every venue, metadata. A receptionist and a till's tablet may call these (`staff.identify`) and may not read staff records (`staff.manage`). What they get is the record of the one person who just entered a correct PIN, which is that person's own. Both apps read the id and the name only.

**What it'd take.** The three answers narrowed to `{ id, name }`, and the API's tests of them updated.

**Cost of not fixing.** A person's OIB reaches the device they logged in on. Their own, and only with their PIN.

**Trigger.** Permissions for staff with a PIN (ADR 0026, third stage); or a review of what a till device can learn.

---

### Roles: a refused request leaves no record

**Why it's here.** Built on 2026-12-14. The access check answers `403 not_permitted` and writes nothing. Who was handed which role, by whom and when, is in `app.access_grants` for good; that someone tried what they may not is nowhere but the server's log, and the check does not log it either.

**What it'd take.** A log line per refusal (user, route, permission; never a body), and if an owner is to see them, the audit log this backlog already waits for.

**Cost of not fixing.** A misconfigured role is found by the person it stops, not by anyone watching.

**Trigger.** The audit-log entity; the first hosted environment.

---

### Roles: a till tablet's account is narrow, the tablet is not locked

**Why it's here.** Surfaced on 2026-12-08, narrowed on 2026-12-14. The tablet's account can now hold the role `till-device` at its venue: it reads the price list, staff names and registers and does a register's work, and nothing else (ADR 0026). What is left: the staff session token sits in the browser's local storage beside the sign-in, the browser itself is an ordinary one, and nothing stops an owner from signing a tablet in with an owner's account.

**What it'd take.** The decisions that come with hosting, and for a real tablet a browser locked to the app. Perhaps a refusal, in the till app, of an account that holds more than the device role.

**Cost of not fixing.** None in development.

**Trigger.** The first tablet used outside development.

---

### Roles: the `roles` array of the tenant access row is dead

**Why it's here.** ADR 0010 put `roles text[]` on `app.user_tenant_access` and `roles` on `TenantContext`. ADR 0026 reads neither. They were left so that nothing built on the context changes: every `runWithTenantContext({ ..., roles: [] })` in seeds and tests would otherwise have to.

**What it'd take.** Dropping the field from `TenantContext` (a wide, mechanical change across packages and tests), `/whoami` no longer returning it, and a migration that drops the column.

**Cost of not fixing.** A field that looks as if it meant something. The amendment to ADR 0010 says it does not.

**Trigger.** The next change that touches `TenantContext` anyway.

---

### Tasks: a locked phone or a closed app is told nothing

**Why it's here.** Tasks were built on 2026-12-18 with nothing that tells anybody (ADR 0028, "Consequences"). Since 2026-12-21 the web app has a bell (CLAUDE.md, twenty-seventh piece): whoever has the app open is told within ten seconds of new work on their list, of a handover note for their department, that a task they added is done, and (whoever hands work out) that a task's time has passed with nobody on it, with the count in the tab's title, a sound and a small notice; an urgent task sounds again every twenty seconds until someone looks. It is made in the browser from what the routes already answer. So a phone with the app open in front rings. A locked phone, a closed browser, or a phone on another app is told nothing, and a browser slows a hidden tab down to a check a minute. That last step is what hotels buy a staff-task tool for.

**What it'd take.** A decision first: the web app installed on the phone with web push (a service worker, keys, and on an iPhone "Add to Home Screen"), or a separate staff app like the till's; and in which language. Then the first thing in the codebase that delivers something outside a request: something on the server has to know that a task was added and to whom it matters, which today only the browser works out. The bell's rules (`apps/web/src/modules/shared/notifications.ts`) say who is told what and can be moved to the server as they stand.

Smaller things the bell leaves open, none decided: "not started in time" is worked out in the browser, so it is told only to someone with the app open and is not among the group's exceptions, which the server finds; a task that was started and runs late is told to nobody; it keeps nothing, so there is no list of what one was told earlier and no "read"; "done" is told only to the person who added the task and only for half an hour; a cancelled request is told to nobody; an owner is not told who caused an exception, so a room they took out of order themselves is on their own bell; nothing says on screen that the browser has not allowed sound yet (it does after the first touch, which signing in is).

**Cost of not fixing.** A request waits until someone looks at a phone that is locked. The receptionist still phones for anything urgent when the phone is in a pocket.

**Trigger.** The user's decision on the staff's phones, expected after the meeting of 2026-12-23.

---

### Tasks: a person's department comes from their role

**Why it's here.** Decided with the user on 2026-12-18 for the first demonstration (ADR 0028, decision 5). A staff record has no department, so `apps/api/src/access.ts` says which departments a role works in (`housekeeping`, `front-office`, and since the faults of 2026-12-18 `maintenance`). A manager's role works in none. Someone who cleans and also carries luggage cannot be in two departments unless they hold two roles.

**What it'd take.** A department on the staff member's assignment to a venue (an `org` migration), set on the Employees screen, which brings back the column the original has; `departmentsAtUnit` then reads the staff member instead of the roles, and the role map goes. Replace, not keep beside.

**Cost of not fixing.** Departments exist only for the three roles that have one, and a department needs a role of its own before anyone can work in it: the technician's role, `maintenance`, was added for exactly that (ADR 0026, amendment of 2026-12-18), and a kitchen or a bar would need the same.

**Trigger.** A fourth department that needs people (room service to the kitchen is the likely one); or the Employees screen gaining departments.

---

### Tasks: a venue's list of request types cannot be reordered or copied

**Why it's here.** Since 2026-12-21 a venue keeps its own list on a tab of Tasks (CLAUDE.md, the web's twenty-eighth piece): whoever runs it adds a kind, changes one and switches one off or on. Left out, with the user's agreement: setting the order on the screen (a new kind goes last; the server takes `sortOrder` on `PATCH`, no screen sends it), copying a list from one venue to another, a quantity per kind ("2" towels is free text under "Anything more"), a default person per kind, titles in more than one language, and a list a guest picks from by a code in the room.

**What it'd take.** For the order: a route that writes the whole order at once (a list of ids, one transaction) and "Move up" / "Move down" on the tab. For copying: a service that reads one venue's active templates and creates those the other lacks by title. The rest are fields and decisions of their own.

**Cost of not fixing.** A hotel with thirty kinds scrolls to the newest. A group with three hotels types its list three times.

**Trigger.** A hotel that asks for either; or the second hotel of one group.

---

### Tasks: a guest's name can be typed into a task

**Why it's here.** Known on 2026-12-18 (ADR 0028, decision 6). A task's detail is free text and is shown to the whole department, housekeeping included, which otherwise sees nothing that leads to a guest. The system itself never puts a name on a task and never shows a stay to a person doing the work; the form's hint asks for the room only.

**What it'd take.** Nothing technical stops free text. Either no free text for a guest's request (a quantity and a choice of notes), or a rule for the hotel's staff.

**Cost of not fixing.** A receptionist can write "for Mr Horvat" and a housekeeper reads it.

**Trigger.** A hotel's data-protection review; or a request type that needs more than a number.

---

### Tasks: the database does not hold what a task is about

**Why it's here.** Chosen on 2026-12-18 (ADR 0028, decision 2): a link names a room or a stay by module, kind and id, with no foreign key, so that `tasks` and `accommodation` do not depend on each other. So a link outlives a deactivated room, a guest who moves rooms leaves their open requests naming the old room, and a stay that ends leaves its open requests open.

**What it'd take.** For the room move and the end of a stay: `accommodation` would have to tell `tasks`, which is what the event bus is for (not built), or the screens would say it ("2 requests still open") at check-out and at a move.

**Cost of not fixing.** Towels brought to a room the guest left an hour ago.

**Trigger.** The event bus; or the first complaint.

---

### Tasks: an overdue task is nobody's exception

**Why it's here.** Left out on 2026-12-18. The group's exceptions (`GET /v1/exceptions`) ask `till` and `accommodation` for findings and not `tasks`. An overdue request shows as overdue on the Tasks screen and on the stay, and nowhere above the venue.

**What it'd take.** `readTaskFindings` in `@bi/tasks` (tasks overdue by more than some minutes, counted, the oldest named), a kind in `buildExceptions`, a sentence in the web app.

**Cost of not fixing.** The owner and the manager do not see that requests are being left.

**Trigger.** The hotel's Today, whose "Needs attention" is the natural place; or maintenance, whose overdue work orders want the same.

---

### Tasks: a fault is a task, with nothing of a repair shop's

**Why it's here.** Chosen on 2026-12-18 (ADR 0028, "Faults"; the user left the choice open with "do as you think is best"). A fault is a task for the maintenance department, with a priority that sets when it is due. So the frontend's work order is here without its number, its "Waiting for parts" status, the piece of equipment it is for, what it cost and its preventive kind, and the equipment register (code labels, service dates) did not move at all. A fault carries no photo. The four due times (4 hours, 24 hours, 3 days, 7 days) are the frontend's numbers, not a hotel's.

**What it'd take.** Each is its own decision. "Waiting for parts" is a status every task would gain or a note on the task; a number needs a counter per venue; equipment is a register of its own (an entity, a screen, and a link kind in `task-subjects.ts`); cost touches the ledger and is strict work; a photo needs somewhere to keep files, which nothing here has yet. The due times become a venue's setting.

**Cost of not fixing.** A technician who waits for a part leaves the fault "in progress" and overdue. Nobody can ask what the lift has cost this year. A hotel that works to its own response times sees ours.

**Trigger.** What the head of reception says on 2026-12-21 about how faults were followed in the staff-task tool; or the first hotel with a technical service that plans preventive work.

---

### Tasks: a fault and its room know nothing of each other

**Why it's here.** Chosen on 2026-12-18 (ADR 0028, "Faults"). Reporting a fault changes nothing about the room, and finishing one does not return a room to service: `tasks` and `accommodation` do not depend on each other, and whether a room can still be sold with a dripping tap is the reception's call. The screens carry the connection instead: a work order links to its room, and the room's out-of-order form then starts with the fault's title as the reason. A room out of order does not name the fault that put it there, and a fault finished while its room is still out of order tells nobody.

**What it'd take.** Without the event bus: the room's drawer could say "1 fault still open" beside "Return to service", and a finished fault's drawer could say that its room is still out of order. With it: `tasks` publishes "fault done" and the reception gets a line. An urgent fault taking the room out of order by itself was considered and left out, because it would move reservations without anyone deciding to.

**Cost of not fixing.** A repaired room stays out of order until someone at the reception notices; a room sold with a fault nobody at the desk looked at.

**Trigger.** The first hotel that says how its reception learns a repair is done; or the event bus.

---

### Tasks: a handover note is read by one person, and can be read by its writer

**Why it's here.** Kept as the frontend has it on 2026-12-18 (ADR 0028, "Handover notes"; decided with the user as a first version). "Mark as read" is pressed once, by one person, and the note then says who. A desk with three people on the next shift has one reader and two who may never have looked. And the person who wrote a note may mark it, because a desk that shares one sign-in could otherwise never clear one; so "read" can be said by the one person who did not need to read it.

**What it'd take.** A table of readers in place of the two columns (one row per note and user), "read by 2 of 3" on the note, and somebody to say who the three are: the staff on the next shift, which needs the rota. Refusing the writer is one line in `acknowledgeHandoverNote`, once every person at a desk signs in as themselves.

**Cost of not fixing.** A note counts as handed over when one person saw it.

**Trigger.** What the head of reception says on 2026-12-21 about how a handover was confirmed at their hotel; or the staff rota.

---

### Tasks: a handover note names no room and no stay, and is kept for good

**Why it's here.** Left out on 2026-12-18. A note is free text: "the guest in 204 waits for a taxi" does not open room 204 or the stay, and a note that needs something done is not turned into a task, it is followed by one. The text will name guests, and nothing says how long notes are kept: a note leaves the list seven days after it is read and stays in the database. Only the note's department limits who reads it.

**What it'd take.** For the room and the stay: the links a task already has, resolved by the same `task-subjects.ts`, on a second link table or a shared one, and a note's row on the stay's drawer. For "make a task of this": a button that opens "Add task" with the note's text. For retention: a rule from the hotel and a job that erases the text of notes older than it (the first scheduled job in the codebase).

**Cost of not fixing.** The next shift reads a room number and types it into the search. Guests' names accumulate in notes with no end date.

**Trigger.** The first hotel's data-protection review; or the head of reception asking for the note to open the stay.

---

### Web app: Tasks is the hotel's only, and two of its four tabs are missing

**Why it's here.** Moved on 2026-12-18 trimmed; the shift handover followed the same day. The original's Tasks also has tabs for checklists and incidents, and a card for each; neither has a backend. The screen is connected for the hotel alone, and the `tasks` switch is offered only there, because nobody has looked at it with a cafe's or a restaurant's configuration. The guest is not told that a request is done; the reception sees it and says so.

**What it'd take.** Incidents and checklists are each a model of their own. A cafe's Tasks needs only a look and two lines.

**Cost of not fixing.** A hotel's daily checklists and its incident log stay on paper.

**Trigger.** A hotel that asks for either; or a cafe or restaurant that wants Tasks.

---

## Decisions explicitly not tracked

### Separate receipts for the guests of one table (not built, by decision)

**The decision.** A table gets one receipt. `payTab` charges everything on a tab at once, and there is no way to pay part of it. Decided with the user on 2026-12-09, when a slice for guests paying separately had been proposed: it is not done in Croatian venues. The guests settle the money among themselves; the venue issues one bill.

**Why not build it.** Nobody would use it, and it is not small: a tab with several receipts, a payment kind of tab line, a second migration and a screen for choosing what one guest pays.

**When to revisit.** A customer who asks for it, by name. Until then it is not a gap.

---

### Service-layer lifecycle helpers extraction (not extracted by design)

**The decision.** Session 1.4 extracted a *route-layer* lifecycle helper (`apps/api/src/http/lib/lifecycle-routes.ts`) and closed the original backlog item ("Lifecycle service helpers extraction when third entity needs lifecycle operations"). The *service-layer* near-duplication — `deactivate-{party,account,bank-account}.ts` and the matching reactivate trio share ~80% of their structure (load → idempotency check → no-op-no-touch → history-append → state-change → refresh) — is not being extracted, and is not on the backlog.

**Why not extract.** Each service has entity-specific context that resists a clean generic: tagged-error variants (Party adds `CannotDeactivateSelfParty`; Account/BankAccount don't), repository function names, the idempotency-check shape (Party's self-Party rejection runs before the idempotency check; Account/BankAccount don't have an equivalent guard), and JSDoc that documents entity-specific reasoning. A higher-order function abstracting these would either expose so many type parameters and callbacks that it's harder to read than three near-identical services, or paper over the entity-specific differences in a way that hides legitimate divergence the next entity might need. The route-layer extraction worked because the route logic is shape-uniform and the entity-specific 409 mapping is a closure parameter that fits cleanly; the service-layer logic has more entity-specific structural variation.

**When to revisit.** If a fourth entity gets lifecycle operations *and* its service body is structurally identical to an existing one (no new entity-specific guards, no new ordering wrinkles), reconsider. Or: if a cross-cutting change to lifecycle semantics (e.g., switching from `metadata.lifecycle_history` jsonb to a dedicated audit-log entity per the existing backlog item) means three near-identical changes instead of one. Until then, the duplication is acceptable.

---

### Full Croatian standard Kontni plan import

**Why it's here.** Session 1.3b ships a curated 42-account subset of the Croatian Kontni plan in `packages/financial/src/seed-data/kontni-plan.json`. The full standard chart (~200-500 accounts depending on completeness) lands when there's a customer-facing reason to want it complete.

**What it'd take.** Sourcing the full Kontni plan from an authoritative Croatian reference, expanding the JSON, and verifying the importer handles the larger input (which it should — the algorithm is the same, the topo sort is O(n²) but n is still bounded). Optional: split the full plan into category-specific JSON files (assets, liabilities, etc.) so the curated subset is one selection from a richer source.

**Cost of not fixing.** Customers without an existing chart of accounts get the curated subset and extend it manually. Bounded.

**Trigger.** First customer onboarding without an existing chart, or first ask for Croatian-standard-compliance reporting that requires the full code set.

---

### Pagination for tree subtree queries when trees exceed ~1000 nodes

**Why it's here.** Surfaced in Session 1.3b. Tree read endpoints (`GET /v1/accounts/:id/{descendants,ancestors,subtree}`) deliberately skip ADR 0014's pagination convention because tree results are bounded by the tree's structure, not by user filtering. The recursive CTE bounds depth at 1000; a real consumer hitting a 1000+ node subtree would face large response payloads.

**What it'd take.** Decision on pagination shape for trees: depth-bounded (`?maxDepth=N`), subtree-by-page (cursor on `(depth, code, id)`), or descendant streaming. Each has different semantics for "what's a complete page" vs "complete tree."

**Cost of not fixing.** Croatian charts of accounts go 4-5 levels with ~50-500 accounts at the leaves — well under the 1000-node bound. Becomes a concern only with a customer chart that exceeds typical sizes or with a different entity type that has deeper hierarchies (project breakdowns, location hierarchies, etc.).

**Trigger.** First subtree query observed to return >500 nodes, or first request from a UI for type-ahead-like incremental expansion.

---

## Recently closed

- `Accommodation: a venue's bill settings have no screen` — closed 2026-12-22 by the Bill settings tab of Rooms, for an owner (CLAUDE.md, the web's thirty-first piece), together with tabs for a hotel's room types, rooms and rate plans. What remains (tax classes, the reception's register, a manager's tourist tax, reordering) is under "Web app: a new hotel cannot be set up from screens alone".
- `Accommodation: the dates, the room type and the guest of a reservation cannot be changed` — closed 2026-12-21 by changing a stay (ADR 0024, "Changing a stay"; accommodation migration 0008). `changeReservationDates` lets a guest in the house stay longer or leave earlier and moves a reservation that has not arrived, under the venue's booking lock; `updateReservation` corrects the guest's name, contact and the number of adults and children. Each change has its line in `metadata.change_history`. What remains (the price of added nights, offering other rooms, the room type and the rate plan) is under "Accommodation: a longer stay costs the same, and a full house stops an extension".

- `Accommodation: a guest is checked in without being registered` and `Accommodation: the tourist tax is charged for adults only, and nobody is exempt` — closed 2026-12-14 by ADR 0027 (accommodation migrations 0006 and 0007): a stay's guests with the particulars the eVisitor rulebook lists, the tourist tax worked out per person with the basis of each exemption on the invoice, and the reports through a port with a simulator. What is left is in the entries "guests are reported to a simulator", "a pending report is sent again only when someone asks", "three rules of the tourist tax are ours", "a guest joins and leaves with the stay".

- `Anyone logged in at a till can cancel a receipt` — closed 2026-12-15 by staff permissions (ADR 0026, decision 16; org migration 0009): cancelling asks `cancel-receipts`, taking a cash movement back `take-back-cash`. What remains is under "An owner does not see cancellations without asking, and cannot approve one".

- `Roles: no screen hands out or takes back a role` and `Web app: a reservation's history names only the person reading it` — closed 2026-12-14 by the second stage of roles (ADR 0026, decisions 11 to 14; org migration 0008). `app.user_profiles` holds a name per user and an optional staff member; an owner lists users and hands roles out and takes them back in Administration > Users; `GET /v1/user-names` gives the roles whose screens show a history each user's name. What is left is the entry "Roles: a person cannot be removed, and nothing follows from the staff link".

- `Future: role-based authorization for lifecycle operations on entities` — closed 2026-12-14 by ADR 0026. Every authenticated route asks a permission of the caller's grants; the financial core's writes ask `ledger.manage` at the group, which only an owner holds. The check is in the API, not in the services, for the reason the ADR gives (decision 5).

- `Till app: the tablet is signed in with an ordinary account` and `Till app: the list of names comes from a route that says more than names` — closed 2026-12-14 by ADR 0026: the role `till-device`, and `GET /v1/business-units/:unitId/staff-names`, which returns ids and names only and is what both apps now ask. What is left of the first is the entry "Roles: a till tablet's account is narrow, the tablet is not locked".

- `Accommodation: rooms are marked clean by hand, and nothing inspects` — closed 2026-12-14 by housekeeping tasks (ADR 0024, "Housekeeping: cleaning tasks"; accommodation migration 0005). A task is written in the transaction that makes a room dirty, so a room is dirty exactly when it has a task still to do; finishing it makes the room clean and inspecting it makes the room inspected. Who finished and inspected each clean, and when, is on the task. "Mark as clean" stays and finishes the room's task. What stayed open has its own entries: departure cleans only and no attendant's own list; no checklist, consumables, lost and found or maintenance.

- `Accommodation: a hotel invoice cannot be cancelled` — closed 2026-12-11 (ADR 0025, "Cancelling an invoice"; ADR 0022, "Receipts for another module's document", as amended; accommodation migration 0004). `cancelStayInvoice` has the till issue the receipt that takes an invoice back, in accommodation's name, and marks the invoice's row cancelled in the same transaction. The bill is then open: it can be corrected and paid again. A charge can now be added after check-out too, on a bill with no standing invoice. What stayed open has its own entry: whole invoices only, anyone at the desk, money back by hand.

- `Accommodation: a guest can be checked out owing anything` — closed 2026-12-11 by paying at departure (ADR 0025, "Paying at departure"; accommodation migration 0003, till migration 0004). Paying a stay's bill has the till issue the invoice, at the reception's register, and ends the stay in the same transaction; `checkOutGuest` refuses a stay with something to pay unless a reason is given, and such a stay is listed until it is invoiced. Stays checked out before this existed keep a bill with no invoice and are not on that list; they can be paid from the bill's page. What stayed open has its own entries: cancelling an invoice, paying before the stay ends, and stays that left unpaid.

- `Cash taken out of or put into a drawer during a shift is not recorded` — closed 2026-12-08 by till migration 0003 and `recordCashMovement` / `reverseCashMovement`. Three kinds (to the safe, from the safe, paid out), each a record on the open shift and a ledger entry, each counted in the cash the shift expects. Booking cash out of a register also ends the drift in which a register's ledger balance only grew. What stayed open has its own entries: one expense account for every payout, and the 700 EUR limit.

- `The database does not check that a receipt's lines add up to its totals` — closed 2026-12-08 by till migration 0001. `app.check_receipt_consistency()` runs as a deferred constraint trigger on `receipts`, `receipt_lines` and `receipt_taxes`: at commit a receipt must have lines and tax lines that add up to its totals, quantities of the sign its kind needs, and a cancellation must be the negative of the sale it cancels. The trigger it waited for was the second code path that writes receipts, which cancelling is.

- `Source kind for postings made by operational modules` — closed 2026-12-08 (ADR 0022, decision 4). One kind for every module, `module_document`, with the module's key in the new column `source_module` and the document's id in `source_id` (financial migration 0019). `PostTransactionInput` accepts both with that kind. A document causes at most one Transaction: `postTransaction` refuses a second with `SourceDocumentAlreadyPosted`, and a unique index catches a race.

- `Time zone of a business unit` — closed 2026-12-08. `app.business_units.time_zone` (org migration 0005, default `Europe/Zagreb`), `TimeZone` and `parseTimeZone` in `@bi/core`, and `businessDateOf` there, tested at midnight, at the start hour, across month and year ends and at both daylight-saving changes. Closing hour and trading hours stay open under their own entry.

- `CashRegister entity + FK from transaction_legs.cash_register_id` — closed 2026-12-07. Migration 0018 in `financial` ships `app.business_premises` and `app.cash_registers` and adds `transaction_legs_cash_register_in_legal_entity_fk`; the posting service accepts a cash register on a leg. The register carries no `location_tag` and no opening balance: which business unit uses a register is recorded by the till, and the float belongs to a shift (see `docs/domain-model.md`, CashRegister).

- `Reversal-of-reversal guard` — closed 2026-12-04. `reverseTransaction` refuses a Transaction whose `source_kind` is `reversal` (`CannotReverseAReversal`) and one that is already reversed (`TransactionAlreadyReversed`); the rule is written down in `docs/domain-model.md`, Transaction, *Reversal*.

- `RLS policies raise instead of returning no rows on a reused connection` — found and closed 2026-12-04. Every policy now wraps the GUC in `nullif(..., '')` before the uuid cast (migration 0016 in `financial`, 0001 in `org`); see the 2026-12-04 section of ADR 0010. `apps/api/test/rls-policies.integration.test.ts` guards the form for every module.

- `Decide whether app should remain in PostgREST's [api] schemas` — closed 2026-12-04 by removing `app` from `[api] schemas` in `supabase/config.toml`. The trigger fired: with Supabase CLI 2.95.5 on a fresh database, PostgREST cannot load its schema cache before migrations create the `app` schema, its health check returns 503, and `supabase start` aborts and stops every container. That blocked first-time local setup and the CI "Start Supabase" step. Nothing in the codebase calls PostgREST or `supabase-js`; the API reaches Postgres directly through Drizzle.

- `Automated DB-level invariant tests` — closed by Session 1.3b commit 6: `packages/financial/test/schema-invariants.integration.test.ts` exercises five DB-layer constraints directly via service-mode raw SQL (cross-field coupling both directions, cross-LE parent composite FK, currency CHECK, party_tax_ids self-Party CHECK).

- `removePartyTaxId: permission denied for table party_tax_ids` — fixed by migration 0008 in Session 1.3a's verification follow-up. Migration 0005 had granted `select, insert, update` but not `delete` to `app_user` / `app_service`; the latent bug went undetected because Session 1.2c's runtime gate was never cleared. ADR 0009's "no hard deletes" rule has a documented carve-out for operational sub-rows like `party_tax_ids` (per `removePartyTaxId` JSDoc), so the grant is consistent with the rule's intent.