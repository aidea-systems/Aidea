# ADR 0017: Operational modules alongside connectors

**Status:** Accepted
**Date:** 2026-12-04

## Context

The product's purpose has not changed: an owner with several lines of business sees how all of them are doing in one place.

What has changed is how a business gets into the platform. Until now the only route was additive: we read from the customer's ERP, POS, bank and fiscal provider, mirrored that data into our ledger, and were never the system of record. `docs/architecture.md`, `docs/domain-model.md` and `CLAUDE.md` all stated this, and `FiscalDocument` only recorded fiscal data produced elsewhere.

Work paused on 2026-05-08 after Session 2.1. It resumes because prospects want the operational tools themselves, starting with a till for cafes and restaurants. The commercial position is now: we offer the tool for whatever line of work the customer is in, and what we do not offer yet we build with them, for them and for the customers after them.

A till issues receipts. Under the Fiscalization Act (NN 89/2025), since 2026-01-01 every receipt in final consumption is fiscalized regardless of payment method, and carries the issuer's ZKI, the tax authority's JIR and a QR code. Whoever issues the receipt is the system of record for that sale, which contradicts "we are never the system of record".

Most of what is built does not depend on the old route: tenancy, auth and RLS (ADR 0004, ADR 0010), LegalEntity, Party, Account, Period, the ledger schema (ADR 0002), and the value types in `@bi/core`.

## Decision

1. **A business joins the platform in one of two modes.** *Native*: it runs on our operational modules and we are the system of record for what those modules produce. *Connected*: it keeps its existing system and a connector mirrors the data in through SourceRecord (ADR 0008). Native modules are built first; a connector is built when a customer needs one. The owner's overview covers both, because both end in the same ledger.

2. **For native sales we are the system of record.** We issue receipts, number them, and are responsible for fiscalizing them. The customer's accountant stays responsible for statutory bookkeeping; our ledger remains a management ledger.

3. **Operational features are small capability modules, switched on per business unit.** There is no "hospitality" or "coffee shop" module. A cafe, a restaurant or a night club is a preset of capabilities. The mechanics are in ADR 0018.

4. **Sales documents belong to the `till` module, not to the financial core.** A Receipt is not an Invoice: it has no due date or payment terms, its customer is usually anonymous, it is paid when issued, and its prices include VAT. The Invoice entity in `docs/domain-model.md` stays as designed for B2B documents.

5. **Every receipt posts to the ledger when it is issued.** The till calls the financial module's posting service inside the same database transaction that stores the receipt, so a receipt and its ledger entry cannot diverge and the owner's overview is current to the last sale. The rule that only the financial module writes financial data is unchanged.

6. **The financial core gains the till's fiscal and money-side entities:** tax classes, business premises and cash registers. They carry the fiscal identity of a receipt and say where cash sits. Field-level design goes into `docs/domain-model.md` before implementation.

7. **Clients are web applications that are online against the API** (ADR 0019). There is no offline mode yet. A till in production must keep working without a connection; that design gets its own ADR before the first paying customer.

8. **Fiscalization sits behind a port.** The till calls a fiscalization interface. The first implementation is a simulator that returns realistic ZKI and JIR values and marks every receipt it handles as simulated, on screen and in print. The real tax-authority client replaces it later without changing callers. Which implementation runs is explicit configuration; there is no automatic fallback from the real client to the simulator.

9. **Parked, not deleted.** Connectors and SourceRecord matching, Invoice, Payment and PaymentAllocation, and multi-currency get no new work until a customer needs them. Existing code and tests stay.

## Alternatives considered

- **Start a new repository.** Rejected. The finished parts (tenant isolation, auth, money handling, DB-enforced ledger invariants, test harness) are the ones that are slow to get right, and none of them conflict with running operational modules.
- **Stay connector-only.** Rejected. Prospects are asking for the tools, and an overview that depends on other vendors' export formats is a weaker product than one fed by our own modules.
- **Native only, no connectors.** Rejected. Some systems will not be replaced (a hotel's booking system, the accountant's software), and a business that is missing from the overview defeats the purpose.
- **One module per business type** (cafe, restaurant, night club). Rejected. Each would carry its own copy of selling, receipts and fiscalization. A hotel with a restaurant and a bar, or an owner with a night club and cafes, needs the same till in different combinations.
- **Model receipts as Invoices.** Rejected. The Invoice lifecycle (issued, partially paid, overdue, written off) and its net-price VAT arithmetic do not fit a receipt.
- **Post to the ledger once per shift close.** Rejected. It keeps ledger volume low, but a venue would be missing from the overview until closing time, and the overview is the point of the product.

## Consequences

**Positive:**
- The multi-business overview stays the centre of the product and needs no per-module code: anything that posts to the ledger appears in it.
- The existing foundation is reused as is; the ledger posting service that was next in May is still next.
- A demo can be built without a fiscal certificate, and the real integration has a defined seam.

**Negative:**
- We take on legal responsibility for receipt numbering and fiscalization correctness, and operational responsibility for till uptime.
- Ledger volume grows with every receipt. Transaction numbering (ADR 0016) serializes postings per legal entity and year; acceptable at till volumes, to be watched.
- A sale must never be blocked by bookkeeping administration. The posting service has to define what happens when no accounting period covers the day of sale.
- `Money` needs VAT extraction from gross prices and proportional allocation; today it only adds and subtracts.
- The seeded chart of accounts needs accounts for card receivables, VAT per rate, consumption tax and tips.

**Forward-looking:**
- An offline-operation ADR and the real fiscalization client are prerequisites for production use, not for the demo.
- Current rules for consumption tax and packaging deposit must be confirmed before the receipt tax model is written.
