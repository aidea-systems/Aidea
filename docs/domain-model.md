# Domain Model - Financial Core

This document is the prose source of truth for the financial module's domain. Code implements this document. When code and document disagree, one is wrong - decide which and fix it.

The financial module is the single ledger for every business a customer runs on, or connects to, the platform (ADR 0017). Operational modules such as the till post to it as they work; connectors mirror external systems into it. It is a management ledger: the customer's accountant keeps the statutory books, and for a connected business the external system remains authoritative. For a sale made on our own till, the receipt we issue is the legal document; that record belongs to the till module, not to this one. The ledger must be internally correct - double-entry, immutable, balanced - because the owner's overview and every module's reporting read from it.

## Core principles

**Double-entry bookkeeping is the law.** Every financial fact is recorded as at least two entries whose debits and credits sum to zero per currency. This is not optional and not a later addition - single-entry breaks down within weeks, and the retrofit is catastrophic.

**Money is never a float.** All monetary amounts are stored as integer minor units (e.g., cents) with an explicit currency. Floating-point arithmetic produces silent errors in financial code and is never acceptable.

**Every amount has a currency.** Even in single-currency deployments, the currency is explicit. Retrofitting multi-currency is painful; building it in from the start costs nothing.

**Time has two dimensions.** Every transaction has an effective date (when it happened in the business sense) and a recorded date (when we wrote it to the ledger). These differ in practice and both matter for reporting.

**Posted entries are immutable.** Once a transaction is finalized, it is never edited. Corrections are made by posting a reversing transaction plus a new correct transaction. This matches real accounting practice, preserves audit trails, and is required by Croatian accounting law.

**Tags are the bridge to other modules.** The financial core knows nothing about venues, projects, or cost centers. Other modules attach tags to transaction legs, and query the ledger by tag. The financial module's ignorance is the feature.

**Tenant-scoped entities don't get deleted.** Once an entity is created, it remains queryable. Lifecycle is managed via an is_active flag plus a deactivated_at timestamp (and richer state machines where needed, like Invoice). Hard delete is reserved for genuine GDPR erasure operations, which are rare and audited. See ADR 0009.

**Validation happens at the boundary.** Identifiers like OIB, VAT ID, IBAN, and currency codes have specific format rules. Parsers in `@bi/core` validate at construction; once a value carries a branded type (`Oib`, `Currency`, etc.), downstream code trusts it. Re-validating downstream is a code smell.

**Nothing from an external source is ever discarded.** Every piece of data entering the system from an ERP, POS, bank, or fiscal provider is preserved as a SourceRecord with its raw payload. This enables audit, reprocessing, and reconciliation.

---

## Entity overview

The financial core contains the following entities:

- **LegalEntity** - one of the customer's legal companies
- **Party** - anyone on the other side of a transaction (customer, supplier, employee, tax authority, self)
- **Account** - a bucket in the chart of accounts (e.g., "Cash", "Revenue from coffee sales")
- **BankAccount** - an actual bank account where money sits
- **BusinessPremises** - a place of business registered with the tax authority, where receipts are issued
- **CashRegister** - a till inside a business premises: part of a receipt's identity, and where physical cash sits
- **TaxClass** - a named combination of tax rates that a price can be sold under
- **Transaction** - an atomic, balanced posting to the ledger
- **TransactionLeg** - one side of a transaction (a debit or credit to one account)
- **Invoice** - a commercial document; generates transactions when posted
- **InvoiceLine** - one line item on an invoice
- **Payment** - the movement of money against invoices
- **PaymentAllocation** - links a payment to one or more invoices it settles
- **FiscalDocument** - record of fiscal reporting to the tax authority
- **Period** - a named accounting period (month, quarter, year) with open/closed status
- **SourceRecord** - any piece of data received from an external system, preserved verbatim

Each entity is documented below with its purpose, fields (with justification), and invariants.

---

## LegalEntity

**Purpose.** Represents one of the customer's legal companies. The target customer has two: the coffee shop company and the construction company, each with its own OIB and its own accounting. Every Transaction, Invoice, Account, and BankAccount belongs to exactly one LegalEntity. Reports are scoped per LegalEntity by default; consolidation across entities is an explicit operation.

**Why it's separate.** Many BI systems get this wrong by assuming "one customer = one company." For our target market (small-to-medium Croatian business owners with multi-LOB operations), multi-entity is the common case, not the exception. Baking it in from the start avoids a structural migration later.

**LegalEntity and its self-Party are created together.** Every LegalEntity has a corresponding Party of type `self` representing it as a counterparty in external-facing data. Creation is atomic: `createLegalEntity` creates both rows in one transaction. The schema enforces this with a non-nullable FK from LegalEntity to its base Party, and a non-nullable FK from Party to its parent LegalEntity. Both tables are created in the same migration to avoid bootstrap problems.

**Fields.**

- `oib` - Croatian tax ID (11 digits). Stored as `Oib` branded type at the application layer; `text` with format constraint at the DB layer. Validated via `parseOib` at construction. See `@bi/core` for the `Oib` branded type and `parseOib` parser, with documented MOD 11,10 validation and lenient input normalization. The universal business identifier in Croatia; required for virtually all integrations and reporting.
- `vat_id` - structured `{ country: string, value: string }` stored as jsonb. `country` is ISO 3166-1 alpha-2 (`HR`, `SI`, `IT`, `DE`, ...); `value` is the country-specific identifier portion. For Croatian entities, `value` typically equals the OIB. Structured rather than a single concatenated string because cross-border invoices and EU VIES validation need them separated.
- `fiscal_year_start` - `{ month: 1-12, day: 1-31 }` stored as jsonb. Defaults to `{ month: 1, day: 1 }`. Almost all Croatian companies use Jan 1, but the structure permits non-calendar fiscal years without a future migration.
- `default_currency` - `Currency` (constrained to the supported set: `EUR`, `USD`, `HRK`, `GBP`, `CHF`). DB representation is `text` with a CHECK constraint. EUR for all post-2023 Croatian entities. HRK retained for historical data.
- `base_party_id` - non-nullable FK to the Party record representing this LegalEntity as counterparty (`type='self'`). Created in the same transaction as the LegalEntity itself.
- `is_active` - boolean. Inactive entities can no longer receive new postings via this LegalEntity but historical data remains queryable. See ADR 0009.
- `deactivated_at` - timestamp set when is_active flips to false; null otherwise.
- `created_at`, `updated_at` - standard audit timestamps.

**Invariants.**

- `(tenant_id, oib)` is unique. Cross-tenant uniqueness would leak existence; per-tenant uniqueness is what we actually need.
- `(tenant_id, vat_id->>'country', vat_id->>'value')` is unique when `vat_id` is set.
- `base_party_id` is non-nullable and references a Party row in the same tenant with `type='self'`.
- `oib` always passes MOD 11,10 checksum validation (enforced by `parseOib` at construction; not enforced at the DB layer because the validity rule is application-domain).
- LegalEntity is never deleted. Deactivation is via `is_active = false`. See ADR 0009.

---

## Party

**Purpose.** Represents any entity that can be on the other side of a transaction - customers, suppliers, employees, tax authorities, banks, and the customer's own legal entities. One unified concept because the same legal entity is often simultaneously a customer and a supplier.

**Why single table with type discriminator.** A construction subcontractor is often both a supplier (you pay them for work) and a customer (they buy materials from you on a different project). Separate tables force duplication and miss this. Retailers, restaurants, and hospitality businesses all exhibit this same pattern. One Party, multiple roles, same data.

**Why "self" is a Party.** Your own LegalEntity appears on the counterparty side of external-facing data (e.g., when you look at an incoming invoice, the "from" is the supplier but the "to" is you). Modeling "us" as a Party makes external data uniform - every transaction has two parties, one of them is us. The self-Party for a LegalEntity is created together with the LegalEntity in a single transaction; it cannot exist standalone, and its parent LegalEntity cannot exist without it.

**Fields.**

- `id` - internal UUID.
- `legal_entity_id` - which of our legal entities this Party belongs to. Parties are scoped per LegalEntity; the same supplier might be a Party for both the coffee shop entity and the construction entity, with separate internal records, because they're transacted with separately. (An alternative is tenant-scoped parties; we default to entity-scoped for simpler reporting and isolation.)
- `type` - one of `company`, `individual`, `government`, `self`. Used for display and for selecting the right tax handling.

For self-Parties, the `addresses`, `contacts`, and `bank_accounts` arrays represent the *LegalEntity's own* details — its registered address, our contact people, our bank accounts. For non-self Parties, the same arrays represent the counterparty's details — their address, their contact people, their bank accounts (used for outgoing payments and incoming-payment matching). The schema doesn't distinguish; the meaning is determined by `type`.

- `legal_name` - the full registered name (e.g., "KAVANA PRIMORKA d.o.o.").
- `display_name` - shorter form for UI (e.g., "Primorka"). Often the same as legal_name.
- `tax_ids` - stored in the normalized `party_tax_ids` child table (extracted from jsonb in Session 1.2a per ADR 0013's migration safety pattern). Domain type exposes as `Party.taxIds: readonly PartyTaxId[]`. Each tax_id row carries `{ kind, value, country }` plus referential data (`party_id`, `legal_entity_id`, denormalized `party_type`) for uniqueness enforcement. Per-LegalEntity uniqueness is enforced by a partial unique index on `(legal_entity_id, kind, value) WHERE kind = 'oib' AND party_type != 'self'`. Self-Parties carry no tax_id rows (DB CHECK); the OIB of a self-Party lives on its parent LegalEntity.
- `addresses` - array of `{ kind, street, city, postal_code, country }`. Kind is `billing`, `shipping`, or `registered`. Array because real parties have multiple addresses; registered address is legally significant, billing is for invoices, shipping is for deliveries.
- `bank_accounts` - array of `{ iban, swift, bank_name, currency, is_primary }`. Needed for outgoing payments and for matching incoming payments. Primary flag because most parties have one main account but may have fallbacks. Note: `Party.bank_accounts` (jsonb on this entity) is distinct from the `BankAccount` entity introduced later. `Party.bank_accounts` stores counterparty banking details for transacting with them. `BankAccount` represents *our own* bank accounts where money sits. For self-Parties, `bank_accounts` may overlap with `BankAccount` rows; the canonical representation of our accounts is the `BankAccount` entity, and `Party.bank_accounts` on the self-Party is a convenience view that mirrors them.
- `contacts` - array of `{ name, email, phone, role }`. For communications; not used for accounting logic but essential for any workflow that reaches out (invoice reminders, document requests).
- `relationships` - `{ is_customer, is_supplier, is_employee, is_tax_authority, is_bank, is_self }`. Booleans because a Party can play multiple roles. Used for filtering in UIs ("show me all suppliers") and for validating postings ("an invoice can only be issued to a Party with is_customer=true").
- `metadata` - jsonb for module-specific data (e.g., the till module might store a loyalty ID here). Kept deliberately loose.
- `is_active` - boolean. Deactivated parties are hidden from default queries but historical references remain valid. See ADR 0009.
- `deactivated_at` - timestamp set when is_active flips to false; null otherwise.
- `created_at`, `updated_at` - audit timestamps.

**Invariants.**

- A Party with `type='self'` has `relationships.is_self = true` and is linked from exactly one LegalEntity's `base_party_id`.
- Each LegalEntity has exactly one `self` Party (enforced by the FK plus a unique constraint on `(legal_entity_id, type)` filtered to `type='self'`).
- A self-Party cannot be created or deleted independently; it lives and dies with its LegalEntity.
- Within a LegalEntity, OIBs across non-self Parties are unique (you can't have two suppliers with the same OIB).
- Party is never hard-deleted. Deactivation via `is_active = false`. See ADR 0009.

---

## Account (Chart of Accounts)

**Purpose.** A bucket in the general ledger. "1000 - Cash", "4100 - Revenue from coffee sales", "6110 - Material costs". The Account is how a TransactionLeg is classified for reporting. It answers "what kind of money movement is this?"

**Why a hierarchy.** Real charts of accounts are trees. Croatian accounting uses a standard numeric coding system where the first digit indicates the top-level category (1=assets, 4=revenue, 6=expenses, etc.), and deeper digits narrow it down. Hierarchy lets you report at different levels (total revenue vs. revenue broken down by product line).

**Why separate from BankAccount.** An Account is a classification; a BankAccount is a physical place money sits. A coffee shop's "Cash in bank" account (GL code 1020) might be backed by three different physical bank accounts. The Account is one; the BankAccounts are many. Conflating them makes multi-bank operations impossible to model.

**Fields.**

- `id` - internal UUID.
- `legal_entity_id` - charts of accounts are per LegalEntity because the coffee shop company and the construction company will have different structures and different codes.
- `code` - the account code (e.g., "1020", "4100"). String because some codes have leading zeros or letters in specific schemes. Unique within a LegalEntity.
- `name` - human-readable name (e.g., "Cash in bank - current account").
- `parent_id` - nullable; references another Account. Null means top-level. Used for tree traversal and rollup reporting.
- `account_type` - one of `asset`, `liability`, `equity`, `revenue`, `expense`. The five canonical accounting categories. Drives reporting layout (balance sheet vs. P&L) and sign conventions.
- `normal_balance` - `debit` or `credit`. Derivable from `account_type` (assets/expenses are debit-normal; liabilities/equity/revenue are credit-normal) but stored explicitly because it's queried constantly and derivability is brittle.
- `is_postable` - boolean. Some accounts are summary nodes used only for rollup (e.g., "4 - Revenue" as a parent for all revenue sub-accounts); you don't post directly to them. False means this node is structural only.
- `is_active` - boolean. Inactive accounts can't receive new postings but historical data remains queryable. Used for closing out retired accounts without losing history.
- `deactivated_at` - timestamp set when is_active flips to false; null otherwise.
- `currency` - nullable. Most accounts are multi-currency (amounts stored in their original currency with FX conversion at posting time). Some accounts are pinned to one currency (e.g., a USD cash account). Null = multi-currency; set = pinned.
- `description` - free text. Usage notes, policy hints for bookkeepers.
- `created_at`, `updated_at`.

**Invariants.**

- `code` is unique within `legal_entity_id`.
- `parent_id` must reference an Account in the same LegalEntity.
- No cycles in the parent hierarchy.
- Postings cannot be made to accounts where `is_postable = false` or `is_active = false`.

**Seed data.** Each LegalEntity is initialized with a Croatian standard chart of accounts (Kontni plan) via an importer. The customer's accountant can extend or customize it. For the coffee shop LegalEntity, we preload hospitality-relevant accounts; for construction, project-cost-relevant accounts.

---

## BankAccount

**Purpose.** A real bank account owned by one of our LegalEntities. Distinct from an Account (GL classification); this represents a physical location of money. When cash moves in or out, the movement affects both a BankAccount (physically) and an Account (accounting classification).

**Fields.**

- `id` - internal UUID.
- `legal_entity_id` - which of our entities owns this.
- `party_id` - links to the Party representing the owner. Usually the "self" Party of the same LegalEntity. Stored as a link rather than derived because in edge cases (shared accounts, trust accounts) it may differ.
- `iban` - the IBAN. Used for outgoing payments and for matching incoming bank feeds.
- `swift` - SWIFT/BIC code. Needed for international transfers.
- `bank_name` - display string (e.g., "Erste&Steiermärkische Bank"). Useful in UIs.
- `currency` - the account's currency. Most Croatian accounts are EUR since 2023; some businesses still hold foreign currency accounts.
- `linked_account_id` - the GL Account this bank account posts to (usually the cash account, e.g., "1020 - Cash in bank"). When money lands in the bank, the transaction debits this Account.
- `is_active` - closed accounts stay in history but can't receive new postings.
- `deactivated_at` - timestamp set when is_active flips to false; null otherwise.
- `adapter_config` - jsonb holding integration credentials/config for the banking adapter (PSD2 consent IDs, API keys). Encrypted at rest. Kept here (not in a separate secrets table) because it's naturally per-bank-account; referenced by secret manager in real deployments.
- `opening_balance` - the starting balance when this account was onboarded into our system. Posted as an opening-balance transaction.
- `created_at`, `updated_at`, `archived_at`.

**Invariants.**

- `iban` is unique within a tenant.
- `currency` must match `linked_account_id.currency` if the linked Account is currency-pinned.

---

## BusinessPremises

**Purpose.** A place of business as the tax authority knows it (poslovni prostor): a cafe, a restaurant, a shop, or the registered seat for a business that sells from no fixed place. Every fiscalized receipt names the premises it was issued in; the premises' code is the middle part of the receipt number (`1234/POSL1/2`).

**Why it is in the financial core.** It is part of the legal identity of a receipt and belongs to a legal entity, not to a module (ADR 0017). The till refers to it; it does not define its own.

**How it relates to a business unit.** It does not, here. A business unit (`org`) is how the owner looks at the business; a business premises is how the tax authority does. One venue is usually both, but a hotel may register one premises for several outlets. Which business unit sells from which premises and register is recorded by the module that sells (the till), because the financial core must not know about business units.

**Fields.**

- `id` - UUID. `BusinessPremisesId` in `@bi/core`.
- `tenant_id` - tenant scope.
- `legal_entity_id` - the company the premises belongs to. Set at creation and never changed.
- `code` - the code under which the premises is registered with the tax authority (oznaka poslovnog prostora). Letters and digits only (`0-9`, `a-z`, `A-Z`), 1 to 20 characters. `BusinessPremisesCode` in `@bi/core`. Set at creation and never changed: issued receipts carry it.
- `name` - display name, e.g. "Caffe bar Centar". Stored trimmed, 1 to 120 characters.
- `address` - `street` (with the house number), `postal_code`, `city` and `country` (ISO 3166-1 alpha-2). All required and stored trimmed. Printed on receipts.
- `is_active`, `deactivated_at` - lifecycle per ADR 0009.
- `metadata` - jsonb. Holds `lifecycle_history` (ADR 0013); otherwise free for callers.
- `created_at`, `updated_at`.

**Invariants.**

- A premises belongs to exactly one legal entity, in the same tenant.
- `code` is unique within the legal entity, counting deactivated premises. The rule in law is uniqueness per taxpayer (OIB); we also ignore letter case, so `POSL1` and `posl1` cannot coexist.
- `code` and `legal_entity_id` are immutable. A premises registered under a new code is a new premises.
- A premises is never deleted. It is deactivated, and can be reactivated.
- A deactivated premises cannot be edited, and no cash register can be added to it. Reactivate it first.

**Source of the code format.** Pravilnik o fiskalizaciji računa u krajnjoj potrošnji (NN 153/2025), Privitak 1: "Može sadržavati samo znamenke i slova 0-9, a-z, A-Z", "Mora biti jedinstvena na razini OIB-a obveznika", Varchar(20).

**Operations.**

- `createBusinessPremises` - requires an existing, active legal entity in the caller's tenant.
- `updateBusinessPremises` - changes `name`, `address` and/or `metadata`. `address` is replaced as a whole.
- `deactivateBusinessPremises`, `reactivateBusinessPremises` - idempotent, with an optional reason. Deactivating a premises does not deactivate its cash registers.

**Deferred.**

- Registering the premises with the tax authority. The taxpayer does that in ePorezna; we store the code they were given.
- Working hours, working days and the activity carried out, which the taxpayer also reports there.
- Receipt numbers that run per premises. They run per cash register (ADR 0022, decision 2; `docs/modules/till.md`).

---

## CashRegister

**Purpose.** A till inside a business premises (naplatni uređaj). It has two roles. Its code is the last part of the receipt number, so together with the premises it is the fiscal identity of a receipt (ADR 0017). And it is where physical cash sits, so cash takings and deposits can be reconciled per register.

**Fields.**

- `id` - UUID. `CashRegisterId` in `@bi/core`.
- `tenant_id` - tenant scope.
- `legal_entity_id` - the company. Always the legal entity of the premises; stored on the row so that other tables can require "same legal entity" with a foreign key.
- `business_premises_id` - the premises the register is in. Set at creation and never changed.
- `code` - the register's number within the premises (oznaka naplatnog uređaja). Digits only, no leading zero, 1 to 20 digits. `CashRegisterCode` in `@bi/core`. Set at creation and never changed.
- `name` - display name, e.g. "Šank". Stored trimmed, 1 to 120 characters.
- `currency` - the currency of the cash in the register.
- `linked_account_id` - nullable. The ledger Account the register's cash is posted to (typically "Cash on hand" or a sub-account per register).
- `is_active`, `deactivated_at` - lifecycle per ADR 0009.
- `metadata` - jsonb. Holds `lifecycle_history` (ADR 0013); otherwise free for callers.
- `created_at`, `updated_at`.

**Invariants.**

- A register belongs to exactly one premises, and its legal entity is the premises' legal entity. The database enforces the second with a composite foreign key.
- `code` is unique within the premises, counting deactivated registers.
- `code`, `business_premises_id` and `legal_entity_id` are immutable. A register moved to another premises is a new register.
- The linked Account, if set, belongs to the same legal entity. If that Account is pinned to a currency, it is the register's currency.
- A register is never deleted. It is deactivated, and can be reactivated.
- A deactivated register cannot be edited. Reactivate it first.

**No opening balance.** Unlike BankAccount, a register carries no balance of its own. The float a shift starts with belongs to the shift, which the till owns; the cash in a register at any moment is the balance of its ledger legs.

**Changing the linked account** is an ordinary edit. It decides where postings go from then on; legs already posted keep the account they were posted to.

**Source of the code format.** NN 153/2025, Privitak 1: "Može sadržavati samo znamenke 0-9. Nisu dozvoljene vodeće nule", "Mora biti jedinstvena na razini jednog poslovnog prostora obveznika", Varchar(20). We also refuse the single digit `0`, which the text does not settle either way.

**Operations.**

- `createCashRegister` - requires an existing, active premises in the caller's tenant; the legal entity is taken from it.
- `updateCashRegister` - changes `name`, `linked_account_id` and/or `metadata`.
- `deactivateCashRegister`, `reactivateCashRegister` - idempotent, with an optional reason.

**On ledger legs.** A TransactionLeg may name the cash register it concerns (`cash_register_id`). The register must belong to the Transaction's legal entity; the database enforces it.

---

## TaxClass

**Purpose.** A named combination of the tax rates that can sit inside a selling price: "Drinks", "Food", "Not taxed". Whatever is sold through the till carries a tax class, and the class says how a price that includes tax is split into the net amount and the taxes (ADR 0020).

**Why it is data.** VAT rates are set by law and change. Consumption tax is set by each town and applies only to drinks served in hospitality venues. A company's accountant knows which rates it charges; the code must not.

**Why it lives in the financial core.** The split of a price decides what is posted to the ledger and what is reported to the tax authority. Operational modules refer to a tax class; they do not define rates of their own.

**Fields.**

- `id` - UUID. `TaxClassId` in `@bi/core`.
- `tenant_id` - tenant scope.
- `legal_entity_id` - the company whose rates these are. Set at creation and never changed.
- `name` - display name, e.g. "Piće" or "Hrana". Stored trimmed, 1 to 120 characters.
- `vat_rate_bp` - the VAT rate in basis points (2500 is 25%). 0 to 10000.
- `consumption_tax_rate_bp` - the consumption tax rate in basis points (300 is 3%). 0 to 10000. 0 when the tax does not apply, which is the default.
- `is_active`, `deactivated_at` - lifecycle per ADR 0009.
- `metadata` - jsonb. Holds `lifecycle_history` (ADR 0013) and `rate_history`; otherwise free for callers.
- `created_at`, `updated_at`.

**Invariants.**

- A tax class belongs to exactly one legal entity, in the same tenant.
- `name` is unique within the legal entity, ignoring letter case, and counting deactivated classes. Two companies of one owner may each have a class called "Piće".
- `name` has no leading or trailing whitespace. The database rejects one that does; callers trim.
- Both rates are whole numbers of basis points between 0 and 10000.
- A tax class is never deleted. It is deactivated, and can be reactivated.
- A deactivated tax class cannot be edited. Reactivate it first.

**One class is one combination of rates.** Consumption tax is part of the class, not a setting of a venue. A company with venues in two towns that charge different local rates has two classes for drinks, one per town.

**Rates can be edited.** Changing a rate takes effect for everything calculated afterwards. It never changes a document that was already issued: whoever issues a document stores the rates and the amounts it used (ADR 0020). Each change of a rate is recorded in `metadata.rate_history` with the old and new values, who made it and when. Scheduling a change for a future date is not supported yet.

**A rate of 0** means the tax is not charged. The difference between zero-rated, exempt and not subject to tax, which the fiscal message needs, is added with fiscalization.

**How a price is split.** `splitTaxInclusive` in `@bi/core` takes a price that includes tax and the two rates. Each tax is its exact share of the price, rounded half away from zero; the net amount is what is left, so the parts always add up to the price. For a price of 10,00 at 25% VAT and 3% consumption tax: VAT 1,95, consumption tax 0,23, net 7,82. The rule and the reasons are in ADR 0020.

**Operations.**

- `createTaxClass` - requires an existing, active legal entity in the caller's tenant. An inactive or foreign legal entity is reported as not found.
- `updateTaxClass` - changes `name`, either rate, and/or `metadata`. An empty change is a no-op that returns the current state.
- `deactivateTaxClass`, `reactivateTaxClass` - idempotent, with an optional reason appended to `metadata.lifecycle_history`.

**For other modules.** `TaxClassLookup` in `@bi/financial-api` returns a class's legal entity, name, rates and whether it is active. The catalog uses it to check the tax class of an article.

**Deferred.**

- Ledger accounts per class. The till posts VAT and consumption tax to one account each per business unit, set in its settings (ADR 0022, decision 4).
- Whether something that still refers to a deactivated class can be sold. The catalog refuses to assign a deactivated class to an article but lets an article keep one; the till refuses to sell such an article.

---

## Transaction

**Purpose.** The atomic unit of the ledger. A balanced, immutable record of a financial event. Every money movement, every invoice, every accrual, every adjustment ultimately becomes one or more Transactions.

**Why Transactions are not the same as Invoices or Payments.** An Invoice is a commercial document; a Payment is a physical money movement; a Transaction is the *accounting representation* of either. One Invoice may generate multiple Transactions over its lifecycle (issuance, VAT recognition, payment, possibly write-off). Separating them keeps each entity's lifecycle clean and reversible.

**Fields.**

- `id` - UUID.
- `tenant_id` - tenant scope. Standard for tenant-scoped tables.
- `legal_entity_id` - every transaction belongs to exactly one entity.
- `transaction_number` - human-readable sequential ID, per entity, per year (e.g., "2026-001247"). Assigned at posting time, not before. Required by Croatian accounting regulations. Stored explicitly rather than derived from auto-increment so we can assign gaps, reset per year, and survive re-import. Generation strategy in ADR 0016 (advisory transaction lock per (LE, year)).
- `effective_date` - when the transaction happened in the business sense (the invoice date, the payment date). Date, not timestamp, because it's about the business day, not the clock time.
- `year_of_effective_date` - generated STORED column derived from `effective_date` via `extract(year from effective_date)::int`. Backs the per-LE-per-year `transaction_number` unique index without callers having to pass year explicitly. INSERT/UPDATE cannot specify it directly.
- `posted_at` - when it was finalized in our ledger. Timestamp with timezone. Differs from effective_date when bookkeeping catches up after the fact. In Phase 2 (no draft), always set at insert time.
- `currency` - the single currency for this Transaction. Phase 2 ships single-currency-per-Transaction; multi-currency is deferred to Phase 3 (see *Deferred* below).
- `description` - free text summary. Not the legal record but useful for humans scanning the ledger.
- `source_kind` - what caused this transaction: `invoice_issued`, `invoice_received`, `payment_received`, `payment_sent`, `adjustment`, `opening_balance`, `period_close`, `fx_revaluation`, `reversal`, `system`, `module_document`. Drives posting rules and enables "show me all transactions caused by invoices" queries.
- `source_module` - nullable. The key of the operational module whose document caused this Transaction (`till`). Set if and only if `source_kind` is `module_document`.
- `source_id` - nullable UUID. References the entity that caused this Transaction (an Invoice, a Payment, a module's document). Polymorphic — interpretation depends on `source_kind`. No FK by design (a polymorphic FK isn't possible in standard SQL). Null for opening balances and ad-hoc adjustments. NOT a reference to SourceRecord; SourceRecord-to-Transaction lineage runs through Invoice/Payment.
- `status` - Phase 2 ships `posted` and `reversed`. `draft` is reserved-future per the closed-enum CHECK comment block; it lands when a real consumer needs draft semantics (mid-creation editing, batch import staging). Posted cannot be edited; reversed means a later Transaction mirrors this one out.
- `reversed_by_transaction_id` - if this Transaction has been reversed, points to the reversal. Null otherwise. Composite-self-FK enforces same-LE invariant for reversal pairs.
- `reverses_transaction_id` - if this Transaction *is* a reversal, points to the original. Null otherwise. Composite-self-FK enforces same-LE.
- `created_by` - user ID of whoever posted it (or the adapter ID if posted automatically). Accepts `SYSTEM_ACTOR_ID` for system-originated postings (opening-balance imports, future scheduled jobs). No FK; mirrors the Period and SourceRecord precedents.
- `metadata` - jsonb for module-specific or adapter-specific context that doesn't fit elsewhere. Kept deliberately loose.
- `created_at`, `updated_at`.

**Invariants.**

- Sum of debits equals sum of credits across the Transaction's legs (single currency in Phase 2). Enforced by a `DEFERRABLE INITIALLY DEFERRED` constraint trigger on `transaction_legs` that fires at COMMIT.
- A posted Transaction has at least two legs (transitive consequence of the balance invariant: a single positive leg can't sum to zero).
- A posted Transaction cannot be edited; any update attempt must fail. The exception is the pair `status` and `reversed_by_transaction_id`, which change once, when a reversal is posted against the original.
- A Transaction's `effective_date` must not fall inside a closed or locked Period of its LegalEntity. A date that no Period covers is accepted. See *Posting* below and the Period section.
- `reverses_transaction_id` and `reversed_by_transaction_id` are mutually exclusive - a Transaction is either an original or a reversal, never both. Enforced by `transactions_reversal_mutual_exclusion_check`.
- `source_kind = 'reversal'` if and only if `reverses_transaction_id IS NOT NULL`. Enforced by `transactions_reversal_source_kind_consistency_check` (cross-field CHECK).
- `transaction_number` is unique within `(legal_entity_id, year_of_effective_date)`. Backed by the index of the same name; advisory-lock strategy in ADR 0016.

**Posting (`postTransaction`).** The only way a Transaction is written. It runs inside the caller's open tenant transaction and does not open its own, so a module can store its own record (a till receipt) and post it in one atomic step (ADR 0017). Other modules reach it through `LedgerPosting` in `@bi/financial-api`.

The caller gives the legal entity, the effective date, a description, the source kind, optional metadata and the legs. Each leg carries its amount as `Money`; the Transaction's currency is the currency the legs share.

Every rule is checked before anything is written. A refused posting therefore leaves no rows behind and does not disturb the caller's transaction:

- The legal entity exists and is active.
- There are at least two legs, every amount is positive, all legs are in one currency, and debits equal credits. The balance trigger stays as the database's own check of the last rule.
- Every leg's Account exists in that legal entity, is active and postable, and, if the Account is pinned to a currency, that currency is the Transaction's.
- A leg's Party, BankAccount or CashRegister, if given, exists in that legal entity. None has to be active: money still moves with a customer we no longer trade with, and a shortage in a closed till is still booked against it.
- The effective date does not fall inside a closed or locked Period.
- The effective date is a calendar date (UTC midnight). Anything else is a programming error and throws, because a timestamp would silently land on the wrong business day.

Then the number is assigned (ADR 0016) and the header and legs are inserted. Legs are numbered from 1 in the order given, and errors about a leg name that number.

Because the number lock is held until the caller's transaction ends, a caller that does other work in the same transaction should post last.

The source kinds a caller may use today are `adjustment`, `opening_balance`, `system` and `module_document`. `reversal` is set only by `reverseTransaction`. The remaining kinds wait for Invoice and Payment.

**Postings made by operational modules (`module_document`).** A module that posts on behalf of one of its own documents (the till, for a receipt) uses the one kind `module_document` and names itself and the document: `source_module` is its module key and `source_id` the document's id (ADR 0022). The financial core does not know which modules exist; it only requires both values with this kind and neither module name with any other. A document can cause at most one Transaction. `postTransaction` looks first and refuses a second posting with `SourceDocumentAlreadyPosted`, naming the Transaction that exists, without disturbing the caller's transaction. `(tenant_id, source_module, source_id)` is also unique among `module_document` Transactions in the database, which catches two postings of one document that race past that look; the second of those throws. A malformed module key or document id is the calling module's bug and throws before anything is read. A reversal of such a Transaction is an ordinary `reversal` and carries no module.

**Reversal (`reverseTransaction`).** The only correction mechanism. It also runs inside the caller's transaction.

- The reversal is a new Transaction with the original's legs, each with its direction flipped. Accounts, parties, bank accounts, cash registers, amounts and tags are copied unchanged, so every total sliced by account or by tag nets to zero.
- Its effective date is the original's, unless the caller gives another. The Period rule applies to that date: to reverse an entry whose Period has since been closed, give a date in an open one.
- The original becomes `reversed` and points to the reversal; the reversal has `source_kind = 'reversal'` and points back.
- A Transaction can be reversed once. A reversal cannot itself be reversed: reversing a reversal would leave the original pointing at a cancelled cancellation. To undo a reversal made by mistake, post the original's content again.
- Accounts are not re-checked. A correction must stay possible after an Account has been deactivated.
- An optional reason is stored in the reversal's `metadata.reversal_reason`.
- **A Transaction caused by a module's document is reversed only by that module.** Such a Transaction (`source_kind = 'module_document'`) is half of something the module owns: the till's receipt and its entry exist together. Reversing the entry by hand would take a sale out of the books while its receipt still stands. So `reverseTransaction` refuses it (`TransactionOwnedByModule`) unless the caller names the module that caused it, which only that module does, as part of cancelling its own document. The manual endpoint names no module.

**Not done at posting yet.** No event is published (the outbox does not exist; see *Event contracts*), and tag keys are not checked against a registry.

**Schema notes.**

- The full 10-value `source_kind` set ships from day one (matching the Currency precedent: declare the closed set once even though some values aren't yet reachable in Phase 2 because their originating entities don't exist yet).
- `source_id` is unFK'd by design (polymorphic). Future entity-scoped composite-target uniques on Invoice and Payment will eventually allow `source_id` to gain a same-LE invariant via composite FK; that's an Invoice/Payment-session concern.
- TransactionLeg's `tenant_id` and `legal_entity_id` are denormalized (rather than inherited via the parent Transaction). Standard tenant-leading composite indexes per CLAUDE.md; RLS uses the standard tenant clause shape (no subquery against the parent). The cross-row "leg's tenant matches parent's tenant" invariant is enforced by RLS WITH CHECK + service-layer discipline; the cross-row "leg's LE matches parent's LE" invariant is enforced by the composite parent FK.
- The balance trigger is the codebase's first `SECURITY INVOKER` plpgsql function with explicit `search_path`; future triggers reference its comment block as the canonical form.

**Deferred (Phase 3).** Multi-currency Transactions — leg-level `currency`, `fx_rate`, and `amount_in_base_currency` columns reintroduced; FX revaluation workflows; balance check in functional currency. Phase 2 ships single-currency-per-Transaction with the currency on the header. See `docs/backlog.md` for the trigger and prerequisites.

---

## TransactionLeg

**Purpose.** One side of a Transaction. The actual movement: "debit 100 EUR to account 1020". A Transaction with N legs encodes an N-sided posting. Most transactions have exactly two legs (simple case); invoices with multiple VAT rates or expense splits have more.

**Why amounts are always positive.** Direction (`debit` or `credit`) is stored explicitly rather than using signed amounts. This avoids sign confusion in aggregations - "sum debits minus sum credits for account X" is unambiguous. Signed amounts invite "just negate it" bugs that get the sign wrong half the time.

**Fields.**

- `id` - UUID.
- `tenant_id` - tenant scope, denormalized onto the leg row. Standard tenant_id-leading composite indexes per CLAUDE.md; RLS uses the standard `tenant_id = current_setting(...)::uuid` clause shape rather than a subquery against the parent Transaction. The cross-row "leg's tenant matches parent's tenant" invariant is enforced by RLS WITH CHECK + service-layer discipline (writes happen inside `withTenantTx` where the GUC matches the parent's tenant_id).
- `legal_entity_id` - denormalized for composite-FK targets. Required by every composite FK out of this table (parent transaction, account, party, bank_account). The composite parent FK on `(transaction_id, legal_entity_id) → transactions(id, legal_entity_id)` enforces the same-LE invariant.
- `transaction_id` - parent Transaction.
- `line_number` - ordering within the Transaction. Presentation only. Unique within `(transaction_id)`.
- `account_id` - the GL Account this leg posts to. The core classification. Composite FK to `accounts(legal_entity_id, id)` enforces same-LE.
- `direction` - `debit` or `credit`.
- `amount` - positive bigint, minor units. Always positive. Currency is the parent Transaction's `currency` (single-currency-per-Transaction in Phase 2).
- `party_id` - nullable. The counterparty for this specific leg. Usually matches the Transaction's overall counterparty but can differ for complex splits (e.g., a payment covering two different suppliers' invoices). Composite FK MATCH SIMPLE so the FK is skipped when null.
- `bank_account_id` - nullable. If this leg involves a specific bank account (most cash-movement legs), the link. Enables bank reconciliation. Composite FK to `bank_accounts(legal_entity_id, id)` MATCH SIMPLE.
- `cash_register_id` - nullable. If this leg concerns a specific cash register (cash taken at a till, a deposit from it), the link. Enables cash reconciliation per register. Composite FK to `cash_registers(legal_entity_id, id)` MATCH SIMPLE.
- `tags` - jsonb. This is the critical field for module integration. Every leg posted on behalf of a business unit carries `org.unit_id`, which is what the owner's overview groups by; modules add their own tags under their module key (e.g., `till.shift_id`) and filter the ledger with them. See *Tagging conventions* and ADR 0018. GIN-indexed.
- `description` - optional free text for this leg specifically.
- `created_at` - audit timestamp.

**Invariants.**

- `amount > 0` always.
- `direction` is strictly `debit` or `credit`.
- `line_number > 0` always.
- `account_id` must reference an Account where `is_postable = true` and `is_active = true` at the time of posting. The legs of a reversal are exempt (see Transaction, *Reversal*).
- If the Account is pinned to a currency, the leg is in that currency.

**Deferred (Phase 3).** Leg-level `currency`, `fx_rate`, and `amount_in_base_currency` columns reintroduced for multi-currency Transactions. The Transaction header carries the currency in Phase 2; Phase 3's reintroduction of leg-level currency is paired with FX rate ingestion, functional-currency declaration on LegalEntity, and revaluation workflows. See the Transaction section's Deferred subsection and `docs/backlog.md`.

---

## Invoice

**Purpose.** A commercial/legal document - either one we issued (outgoing) or one we received (incoming). Invoices have their own lifecycle independent of the Transactions they generate. The distinction between Invoice (the document) and Transaction (the accounting record) is load-bearing: a cancelled-and-reissued invoice is a common operation that doesn't change historical accounting, and that's only coherent if the two entities are separate.

**Fields.**

- `id` - UUID.
- `legal_entity_id` - our LegalEntity involved.
- `direction` - `outgoing` (we issued it) or `incoming` (we received it).
- `invoice_number` - the invoice number as it appears on the document. For outgoing, this is a number we generate (formatted per Croatian regulations: e.g., "2026-1-001"). For incoming, this is the supplier's number (we store it as-is for matching and search).
- `internal_number` - our own tracking number, always assigned, always unique within LegalEntity. Useful because incoming invoice numbers collide across suppliers.
- `counterparty_id` - Party on the other side. For outgoing invoices, the customer; for incoming, the supplier.
- `issue_date` - date on the document.
- `delivery_date` - when the goods/services were delivered. Nullable; often same as issue_date. Matters for VAT timing in certain cases.
- `due_date` - when payment is expected. Derived from issue_date + payment_terms or set explicitly.
- `currency` - invoice currency.
- `subtotal` - sum of line net amounts (before VAT). Stored rather than computed because historical rounding needs to be preserved exactly.
- `vat_total` - sum of line VAT amounts.
- `total` - what's actually owed (subtotal + vat_total, possibly plus rounding adjustments).
- `paid_amount` - running total of payments allocated against this invoice. Updated when allocations change.
- `status` - `draft`, `issued`, `partially_paid`, `paid`, `overdue`, `cancelled`, `written_off`. State machine; transitions are strictly defined.
- `payment_terms` - free text (e.g., "30 days net").
- `reference_numbers` - jsonb: `{ model: "00", reference: "2026-1-001" }`. Croatian payment reference format. Used by the payer to identify which invoice they're paying.
- `fiscal_data` - jsonb. For outgoing invoices after fiskalizacija: `{ jir, zki, fiscalized_at }`. Null before fiscalization or for incoming invoices.
- `external_references` - jsonb array of `[{ system, id }]`. Links to the invoice as it exists in other systems (the customer's ERP, eRačun, the POS that generated it). Enables cross-system navigation and reconciliation.
- `tags` - jsonb. Header-level tags; line-level tags take precedence for posting. Other modules use these for overall invoice classification.
- `notes` - free text for internal annotation.
- `created_at`, `updated_at`, `issued_at`, `cancelled_at`.

**Lifecycle (states and transitions).**

- `draft` - editable, no accounting impact.
- `issued` - posted to the ledger; immutable. Can be cancelled (transitions to `cancelled`) or partially/fully paid.
- `partially_paid` - some payments allocated but not full amount.
- `paid` - fully covered by allocated payments.
- `overdue` - past due_date, not fully paid. Computed lazily or by scheduled job.
- `cancelled` - original posting has been reversed. Terminal state; a cancelled invoice is not reissued but superseded by a new Invoice.
- `written_off` - marked as uncollectible; the receivable is written off to a bad-debt expense account via an adjustment Transaction. Terminal.

**Invariants.**

- `total = subtotal + vat_total` (modulo rounding adjustments explicitly recorded).
- `paid_amount ≤ total` (overpayments become a separate Payment with unallocated residual).
- Transitions out of `issued` only via explicit operations (payment allocation, cancellation, write-off). State doesn't change spontaneously.
- `internal_number` is unique within `legal_entity_id`.
- Once `issued`, the associated Transaction exists and is posted.
- Cancellation creates a reversing Transaction; the original Transaction is not deleted.

---

## InvoiceLine

**Purpose.** One line item on an Invoice. Carries the posting information (which Account, which tags) so that when the Invoice is issued, the posting rules know which GL legs to generate.

**Why this matters architecturally.** The bridge from commercial document to accounting is at the line level, not the invoice level. A single invoice may have lines posting to different revenue accounts and tagged to different shops. Putting account assignment and tags on the line makes multi-dimensional analysis possible.

**Fields.**

- `id` - UUID.
- `invoice_id` - parent Invoice.
- `line_number` - ordering.
- `description` - free text describing what was sold/purchased.
- `quantity` - decimal. Supports fractional units (0.5 hours, 2.5 kg).
- `unit` - string. Croatian norms: `kom` (piece), `kg`, `l`, `h`, `m`, `m2`, `m3`. Free text because there's no universal enum and new units appear.
- `unit_price` - bigint minor units, pre-tax.
- `discount_percent` - decimal. Line-level discount.
- `net_amount` - bigint. Pre-tax line total after discount. Stored explicitly for rounding fidelity.
- `vat_rate` - decimal. Croatian rates: 0, 5, 13, 25. Stored per line because different lines on one invoice may have different rates (e.g., food at 13% and alcohol at 25% on a restaurant invoice).
- `vat_amount` - bigint. Stored rather than computed.
- `total` - bigint. `net_amount + vat_amount`.
- `account_id` - the GL Account this line posts to when the Invoice is issued. For outgoing invoices, usually a revenue account; for incoming, an expense or asset account. Set either manually or via rules during invoice entry.
- `vat_account_id` - nullable. Which VAT account this line's VAT posts to. Usually derivable from direction and rate (e.g., "VAT payable 25%" for outgoing, "VAT receivable 25%" for incoming); stored for explicit override.
- `party_id` - nullable. Usually inherits from the Invoice's counterparty but can override (expense splits).
- `tags` - jsonb. The line-level tags that flow into the Transaction legs when posted. This is where `shop_id` or `project_id` is typically set. Tags here are merged with (and override) invoice-header tags.
- `product_code` - nullable string. For future inventory linkage - SKU or internal product ID.
- `external_reference` - nullable. The line's ID in the source system, for reconciliation.

**Invariants.**

- `total = net_amount + vat_amount`.
- `net_amount = round(quantity * unit_price * (1 - discount_percent/100))`.
- `vat_amount = round(net_amount * vat_rate / 100)`.
- Rounding happens at the line level, then sums roll up to the Invoice totals, matching Croatian VAT rules.

---

## Payment

**Purpose.** The physical movement of money against obligations. A Payment represents "1000 EUR arrived in bank account X on date Y from party Z" (incoming) or the outgoing equivalent. Payments are allocated against one or more Invoices via PaymentAllocation.

**Why separate from Invoice and Transaction.** One Payment can cover multiple Invoices (a supplier paying their monthly batch of your invoices with one transfer). One Invoice can be covered by multiple Payments (partial payments over time). The allocation layer is the only clean way to model this many-to-many reality. Separating Payment from Transaction lets us handle the "payment received but not yet matched to an invoice" state, which is a daily reality.

**Fields.**

- `id` - UUID.
- `legal_entity_id` - our entity.
- `direction` - `incoming` or `outgoing`.
- `payment_date` - when the money moved (value date from the bank).
- `amount` - total payment amount, minor units.
- `currency` - payment currency.
- `counterparty_id` - Party who sent (incoming) or received (outgoing) the payment.
- `bank_account_id` - nullable. The bank account involved. Set for bank-based payments; null for cash payments.
- `cash_register_id` - nullable. For cash payments.
- `method` - `bank_transfer`, `cash`, `card`, `direct_debit`, `other`. Drives UI and some posting rules.
- `reference` - free text. Whatever reference was on the payment (the payer's reference number).
- `parsed_reference` - jsonb: `{ model, reference }` if we parsed a Croatian payment reference. Enables automated invoice matching.
- `external_id` - nullable. The bank's transaction ID or the card processor's transaction ID. Used for idempotency (don't import the same payment twice).
- `external_source` - which system this payment came from (`erste_bank`, `manual`, `mikrocop_pos`).
- `status` - `pending_allocation`, `partially_allocated`, `allocated`, `posted`, `reversed`.
- `unallocated_amount` - running balance. Starts equal to `amount`; decreases as allocations are made.
- `notes` - free text.
- `metadata` - jsonb.
- `created_at`, `updated_at`, `posted_at`.

**Invariants.**

- `amount > 0`.
- `unallocated_amount = amount - sum(allocations.amount)`.
- `status = allocated` iff `unallocated_amount = 0`.
- A Payment cannot be allocated beyond its `amount`.
- Posting creates the Transaction(s) that move money between the bank/cash account and accounts receivable/payable.

---

## PaymentAllocation

**Purpose.** Links a specific amount of a Payment to a specific Invoice. The many-to-many resolution between Payments and Invoices.

**Fields.**

- `id` - UUID.
- `payment_id` - parent Payment.
- `invoice_id` - target Invoice.
- `amount` - how much of the Payment is allocated to this Invoice. Positive minor units.
- `allocated_at` - timestamp.
- `allocated_by` - user ID or adapter ID. Automated matching records the adapter; manual matching records the user.
- `match_method` - `exact_reference`, `fuzzy_match`, `manual`. Helps audit and tune matching logic.

**Invariants.**

- `amount > 0`.
- `amount ≤ payment.unallocated_amount` at time of allocation.
- `amount ≤ invoice.total - invoice.paid_amount` at time of allocation (can't over-allocate).
- Deleting an allocation restores `payment.unallocated_amount` and decreases `invoice.paid_amount`, and if the Payment was posted, generates reversing Transactions.

---

## FiscalDocument

**Purpose.** The record of fiscal reporting to the Croatian tax authority (Porezna uprava). For outgoing invoices subject to Fiskalizacija, every issuance is reported in real time and receives a JIR (unique fiscal identifier). For e-Račun submissions, the confirmation data. Kept separate from Invoice because: (a) fiscal rules and protocols change independently of invoice logic, (b) a single invoice may have multiple fiscal submissions (retries after failures), (c) this is where external-system idempotency and error handling lives.

**Note on scope.** For a business in native mode, the till generates fiscal submissions through its fiscalization port (ADR 0017). For a connected business, this entity records fiscal data produced by the customer's existing system. The design supports both. As written here FiscalDocument is tied to Invoice (`source_invoice_id`); how a till receipt's fiscal record relates to it is decided when the till's domain model is written.

**Fields.**

- `id` - UUID.
- `legal_entity_id`.
- `kind` - `fiskalizacija_racun`, `fiskalizacija_predracun`, `e_racun_submission`, `e_racun_response`, etc.
- `source_invoice_id` - the Invoice this relates to.
- `submission_date` - when submitted to the tax authority.
- `jir` - Jedinstveni identifikator računa. The unique ID assigned by the tax authority upon successful fiscalization. Null until confirmed.
- `zki` - Zaštitni kod izdavatelja. The issuer protection code, computed locally. Always set for Fiskalizacija records.
- `payload` - jsonb. The exact payload sent to the tax authority. Stored verbatim for audit.
- `response` - jsonb. The tax authority's response. Stored verbatim.
- `status` - `pending`, `submitted`, `confirmed`, `rejected`, `superseded`.
- `error` - nullable. If rejected, the error details.
- `retry_count` - how many submission attempts have been made. Drives backoff.
- `created_at`, `updated_at`.

**Invariants.**

- For `confirmed` status, `jir` is non-null.
- `zki` is always set (it's computed locally before submission).
- Superseded records are kept for audit; not deleted.

---

## Period

**Purpose.** A named accounting period (month, quarter, year) with an explicit open/closed status. Closed periods cannot receive new postings without special authorization, which is what makes consistent period-over-period reporting possible. Month-end and year-end closing is a real operational workflow that affects everything downstream.

Period uses a `status` enum rather than the `is_active` boolean from ADR 0009. The carve-out is documented in ADR 0015.

**Fields.**

- `id` - UUID.
- `legal_entity_id` - periods are per LegalEntity (different entities may close on different schedules).
- `period_kind` - `month`, `quarter`, `year`. Separate records for nested periods (January 2026 as a month, Q1 2026 as a quarter, 2026 as a year).
- `start_date`, `end_date` - inclusive date range.
- `status` - `open`, `closed`, `locked`. Closed: no new postings without authorization. Locked: no postings even with authorization (truly final - e.g., after tax filing).
- `closed_at`, `closed_by` - when it was closed and who closed it. Both populated together when status leaves `open`.
- `locked_at`, `locked_by` - when it was locked and who locked it. Both populated together when status reaches `locked`.
- `notes` - free text for why it was closed, any anomalies, etc. Editable in any status (notes are operator annotations, not ledger data).
- `metadata` - jsonb. Hosts `status_history` (one entry per transition: `{ event, from, to, reason, occurredAt, by }`).
- `created_at`, `updated_at`, `created_by`.

**Invariants.**

- Periods do not overlap within the same `(legal_entity_id, period_kind)`. Different-kind periods overlap by design (a year contains its quarters and months).
- A Transaction cannot be posted with an `effective_date` inside a closed or locked Period. Every Period covering the date counts (its month, quarter and year), not only the most specific one. There is no override for closed Periods yet; it is added when a customer needs to correct a closed month (see `docs/backlog.md`).
- A Transaction whose `effective_date` no Period covers is accepted. Periods exist to stop changes to months that are finished; a sale must never be refused because nobody created next month's Period.
- Posting holds a shared lock on the Periods covering its date until its transaction ends. Closing a Period therefore waits for postings in flight, and no posting can arrive in a Period after it has been closed.
- Periods transition monotonically: open → closed → locked. Never backwards in Phase 1.
- A Period cannot be closed while any contained finer-kind Period (months and quarters inside a year; months inside a quarter) is still `open`. Operators must close children explicitly before closing the parent. Closing the parent does NOT auto-close children.
- A Period cannot be closed until two days after its last day: a Period that ends on 31 January can be closed from 2 February. Before that `closePeriod` answers `PeriodNotYetClosable` with the first day it can be closed, and changes nothing. The day is taken from the clock in UTC. This is what keeps a sale from ever being refused by bookkeeping: an operational module dates its postings with a business day, which can be the day before the calendar day (a night club's sale at 02:00), and that day's Periods must still be open. The margin covers business units whose local time is at or ahead of UTC, which is all of continental Europe; a unit west of UTC would need a third day (see `docs/backlog.md`).

**Deferred (Phase 6).** Closing-entries Transaction generation (revenue-to-retained-earnings, accrual rollups), the `closing_transactions uuid[]` column referencing those Transactions, the `reopenPeriod` operation (closed → open with closing-entries reversal), auto-creation of next-period-on-close, a cascading `deactivateAccountTree`-equivalent close operation, and a DB trigger for the close-order constraint as defense-in-depth alongside the service-layer enforcement. See `docs/backlog.md`.

---

## SourceRecord

**Purpose.** Every piece of data that enters our system from an external source (ERP, POS, bank, fiscal provider) is preserved as a SourceRecord. The raw payload is stored verbatim, plus metadata about when it arrived, where from, and what we did with it. This is the entity that makes auditability, reprocessing, and reconciliation possible.

**Why this is first-class, not a bolt-on.** For a business in connected mode our ledger mirrors a system that remains authoritative, so tracing every record back to its source is essential. When someone asks "why does your system show this transaction?" the answer is "click here - this is the exact bank statement row / POS receipt / ERP invoice export that produced it." When our normalization logic has a bug, we can re-run it against stored raw payloads without re-fetching. When reconciling, we can show "ERP had 147 invoices, bank had 143 payments, here's the 4 unmatched."

**Fields.**

- `id` - UUID.
- `legal_entity_id` - which entity this data pertains to (inferred at ingestion time).
- `source_system` - adapter identifier (`erste_bank`, `remaris_pos`, `pantheon_erp`, `fiskalizacija`, `manual_entry`). Closed enum at the application layer; mirrored by a DB CHECK paired via ADR 0012. (1.6 ships `'manual_entry'` only; future adapter values land alongside the adapters.)
- `source_record_type` - per-source type. Open text with format constraint `^[a-z][a-z0-9_]*$` enforced by DB CHECK. NOT a closed enum — the recommended canonical values are `bank_transaction`, `pos_receipt`, `erp_invoice_export`, `erp_payment_export`, but adapter-specific types are admissible without a schema change. Format constraint catches typos like mixed case or hyphens.
- `external_id` - the record's unique ID in the source system. Composite with `source_system` and `tenant_id` forms a tenant-scoped natural key for idempotency (cross-tenant duplicates are allowed).
- `received_at` - when we received/fetched it. Defaults to `now()` at ingestion.
- `source_timestamp` - the timestamp from the source system itself (may differ from received_at by hours or days). Nullable.
- `raw_payload` - jsonb. The original data, unmodified. Top-level value can be object, array, string, number, boolean, or `null` — anything JSON-serializable. This is the source of truth for what we received; normalization errors can be corrected by re-running against this.
- `payload_hash` - SHA-256 hex of canonical-JSON-stringified `raw_payload`. Deterministic across object key permutations (see `@bi/core/utils/canonical-json.ts`). Computed at ingestion. Indexed for duplicate-detection lookups; the listing endpoint exposes `?payloadHash=` for finding duplicate-shaped payloads.
- `normalized_data` - jsonb. Post-normalization result. Nullable - if normalization failed or is deferred, this is null.
- `processing_errors` - jsonb array. Any errors encountered during normalization or matching. Enables the "unmapped items review queue" UI. For manual entries, always `[]` (preservation = processing; no async normalization). Typed shape (`ProcessingErrorEntry`) defined at the application layer; no DB-level shape constraint.
- `processed_at` - nullable. When normalization and matching completed. For manual entries, equals `received_at` (set at ingestion). Future adapters with deferred normalization set this when normalization completes.
- `notes` - free text for manual annotations during review. Editable indefinitely (notes are operator annotations, not external data; editing them does not violate the preservation rule). Empty string and `null` are stored distinctly, not normalized.
- `metadata` - jsonb. Loose-context bucket for adapter-specific or operator-supplied metadata. Replace-on-update per ADR 0013.
- `created_at`, `updated_at` - audit timestamps.
- `created_by` - non-null uuid; no FK. Accepts a real `auth.users.id` for user-initiated ingestion or `SYSTEM_ACTOR_ID` for system-originated ingestion (seed, future scheduled adapters). Mirrors the `periods.created_by` precedent.

**Deferred to Phase 4.** The matching/reconciliation cluster lands when the matching code does, via a Phase 4 migration:

- `matched_entity_type` - nullable. What internal entity this became (`invoice`, `payment`, `transaction`). Null if unmatched.
- `matched_entity_id` - nullable UUID of the matched entity.
- `match_confidence` - `exact`, `fuzzy`, `manual`, `unmatched`. Closed enum (CHECK).
- `reconciliation_status` - `matched`, `pending_review`, `conflict`, `ignored`, `superseded`. Closed enum (CHECK).

The `superseded` status on `reconciliation_status` is the corrective path for typo'd manual entries: ingest a fresh corrected record, mark the original as `superseded`. The original is preserved per the append-only rule.

**Invariants.**

- `(tenant_id, source_system, external_id)` is unique (idempotency; tenant-scoped per ADR 0010 conventions).
- Append-only. SourceRecords are never deleted or deactivated, including unlinked records (operator typos). Correction is via ingesting a fresh corrected record. ADR 0009 carves SourceRecord out of soft-delete; ADR 0008's "Field-set clarifications" amendment broadens the original linked-only rule to all records.
- For manual entries, `source_system = 'manual_entry'` and `processed_at = received_at` (preservation = processing).
- A SourceRecord in `matched` status (Phase 4) has `matched_entity_type` and `matched_entity_id` set.

---

## Tagging conventions

Tags are the mechanism that lets other modules slice the ledger without the financial core knowing anything about them.

**Storage.** JSONB field on TransactionLeg, Invoice header and InvoiceLine. GIN-indexed.

**Namespace discipline.** Each module owns the namespace equal to its module key: the till uses `till.*` (e.g., `till.shift_id`, `till.payment_method`), a future projects module would use `projects.*`. This prevents collisions when several modules attach tags to the same Transaction.

**The business-unit tag.** `org.unit_id` is owned by the `org` module and is the one tag every module must set on every leg it posts on behalf of a business unit (ADR 0018). It is what lets the owner's overview compare a cafe, a restaurant and a construction company without knowing which module posted.

**Tag registry.** Each module declares the tag keys it owns and their expected value types in a tag registry. The financial core validates that unknown tag keys aren't posted (or warns, configurable). This catches typos and enforces namespacing.

**Tag precedence (Invoice posting).** When an Invoice is posted, tags flow to the resulting Transaction legs with this precedence: line-level tags override header-level tags override defaults. This lets a supplier invoice with materials for two different projects be split by line while keeping common header-level tags (supplier category, fiscal year, etc.).

**Example tag sets.**

- Till sale revenue leg: `{ "org.unit_id": "uuid", "till.shift_id": "uuid", "till.payment_method": "card" }`
- Material purchase leg from a future projects module: `{ "org.unit_id": "uuid", "projects.project_id": "uuid", "projects.phase": "foundation" }`
- Shared overhead (rent across several venues): multiple legs, each tagged with one `org.unit_id` and its share.

---

## Revenue and expenses by tag

The first summary read from the ledger, and what the owner's overview is built on.

**What it answers.** For a date range: how much revenue and how much expense, per value of one tag key, per day or per month. Asked with the key `org.unit_id` it is "how is each business unit doing". The financial core does not know what the tag means; it groups by whatever key the caller names.

**Definitions.**

- **Revenue** is credits minus debits on legs whose Account has `account_type = 'revenue'`.
- **Expenses** is debits minus credits on legs whose Account has `account_type = 'expense'`.
- A leg belongs to the period that contains its Transaction's `effective_date`. Both ends of the range are inclusive.
- Legs on asset, liability and equity accounts are not counted. This is what keeps tax out: the VAT and consumption tax inside a sale are posted to liability accounts, so revenue is the amount without tax, provided the sale was posted that way.
- A reversal counts like any other Transaction, on its own effective date. A sale and its reversal on the same day net to zero; a reversal dated in a later month lowers that month.
- Amounts are never added across currencies. Every row is for one currency.
- Either figure can be negative (a month with more reversals than sales).

**Grouping.**

- By legal entity, always. One Transaction belongs to one legal entity.
- By the value of the tag key on the leg. Legs without the key form their own group, reported with no value. Nothing is dropped, so the groups of a legal entity always add up to the legal entity's total.
- By period: `day` (the effective date) or `month` (the first day of the effective date's month). With `month`, the first and last period of a range that starts or ends mid-month are partial.

**What it is not.** It is not gross takings (what guests paid, tax included), and it knows nothing about what was sold or at what time of day. Those come from the selling module's own records. It is not a statutory profit and loss either: this is a management ledger.

**Operation.** `summarizeRevenueAndExpenses`, a read on the caller's tenant transaction. It is not behind `@bi/financial-api`: its only caller is the overview endpoint in the composition root. An interface is added when a module needs it.

---

## Identifiers and validation

A handful of identifier types appear repeatedly across entities. They have specific validation rules and are represented as branded types in `@bi/core`. Always parse at the boundary; never accept raw strings downstream where a branded type exists.

**`Oib`** - Croatian tax ID. 11 digits, MOD 11,10 checksum. Parser: `parseOib(input: string): Result<Oib, OibError>`. Used by LegalEntity and by Croatian Parties.

**`VatId`** - structured `{ country: string, value: string }`. Country is ISO 3166-1 alpha-2; value is country-specific. Format validation per country (HR is 11 digits; SI is 8; etc.). For countries we don't have specific rules for, we accept the value as-is and reject only obvious garbage. Live validation via VIES is a separate adapter concern, not part of construction.

**`Currency`** - string literal union of supported ISO 4217 codes. Current set: `EUR`, `USD`, `HRK`, `GBP`, `CHF`. Adding a currency requires a code change (the union) and a migration (DB CHECK constraint). HRK is retained for historical data only; new HRK transactions should be flagged at the application layer.

**`Iban`** - to be added when BankAccount is implemented. Format validation per country (length and checksum) plus the universal MOD 97 check.

The pattern for all of these:

1. The branded type lives in `@bi/core`.
2. A parser returns `Result<BrandedType, ValidationError>`.
3. DB schema stores as `text` (with a format-level CHECK constraint where cheap, like `length(oib) = 11`).
4. Domain entities carry the branded type, not raw strings.
5. Adapters and request handlers parse at ingestion; everything downstream is type-safe.

---

## Event contracts

The financial module emits events that other modules subscribe to. Each event carries IDs and tags; subscribers query back for detail. Events are stored in the outbox table for reliable delivery.

**Status: none of these is emitted yet.** The outbox table does not exist, and `postTransaction` publishes nothing (decided 2026-12-04: nothing subscribes, and the owner's overview reads the ledger directly). The contracts below are the design for when the first subscriber appears.

**Core events (v1).**

- `financial.transaction.posted` - any Transaction reaching posted status. Payload: `{ transaction_id, legal_entity_id, source_kind, source_id, effective_date, legs_summary: [{ account_id, direction, amount, tags }] }`. The high-volume event; most subscribers filter by source_kind or tag. (Phase 3 will reintroduce `amount_in_base_currency` once leg-level currency lands.)
- `financial.invoice.issued` - Invoice transitions to issued. Payload: invoice IDs, counterparty, total, tags.
- `financial.invoice.paid` - Invoice fully paid.
- `financial.invoice.cancelled` - Invoice cancelled (reversal posted).
- `financial.payment.received` - incoming Payment registered (may be before allocation).
- `financial.payment.allocated` - Payment allocations updated.
- `financial.payment.sent` - outgoing Payment registered.
- `financial.period.closed` - Period closed.
- `financial.source_record.unmapped` - SourceRecord arrived but couldn't be auto-matched; review needed.

All events carry `legal_entity_id` and are scoped to one tenant.

---

## Things explicitly not included yet (and why)

- **Budget / forecast entities.** Useful for reporting comparisons ("actual vs budget") but not needed for core posting. Defer until a specific customer use case requires them.
- **Multi-currency FX revaluation workflows.** The current model supports multi-currency postings and stores fx_rate per leg. Period-end revaluation of foreign-currency balances is a specialized workflow that we'll add when needed.
- **Recurring invoice templates.** UI/workflow concern, not a domain concern. A recurring invoice is just an Invoice factory; no new entity required.
- **Credit notes as a distinct entity.** In Croatian practice, a credit note (odobrenje) is either a cancellation-reissuance pair or a negative-total Invoice. We model it as an Invoice with negative line amounts where necessary, rather than a separate entity.
- **Approval workflows.** Cross-cutting concern. Handled by a workflow module when needed; the financial core just respects a `requires_approval` flag at posting time.
- **Audit log.** Every entity has created_at/updated_at/created_by. A full event-sourced audit log is a future enhancement; for MVP, the combination of SourceRecord, Transaction immutability, and standard audit fields is sufficient.
- **Hard deletes for GDPR erasure.** Article 17 ("right to be forgotten") requests are a real obligation but rare and require explicit handling outside normal CRUD. For MVP, the operation is "manual + audited"; we'll define the formal workflow when we have a customer who needs it.
- **Multi-tenant access for users.** The `user_tenant_access` table supports it (one user can have rows for multiple tenants), but the UX of "switch tenant" is not part of MVP. For now, every authenticated request resolves to exactly one tenant.

---

## Evolution policy

This document is living. When you change the model in code, change it here first. Process:

1. Propose the change in prose here (edit this doc on a branch).
2. Get the design right at this level before writing code.
3. Implement the change.
4. Merge doc and code together.

When reality drifts (you notice the code does something this doc doesn't describe, or vice versa), that's a signal to investigate. One of them is wrong. Find out which and fix it the same day.
