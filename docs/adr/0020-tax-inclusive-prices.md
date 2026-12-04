# ADR 0020: Tax rates in basis points, and how tax is taken out of a price

**Status:** Accepted
**Date:** 2026-12-04

## Context

The till (ADR 0017) sells at prices that already include tax. A cafe's price list says "espresso 2,50", and that is what the guest pays. To issue a receipt and to post it to the ledger, the 2,50 has to be split into the net amount and the tax inside it.

Two taxes can sit inside one price in Croatian hospitality:

- **VAT (PDV).** A national rate that depends on what is sold: 25% in general, with reduced rates for some goods and services.
- **Consumption tax (porez na potrošnju).** A local tax of up to 3%, set by each town, charged on drinks served in hospitality venues.

Both are calculated on the same base, the price without either tax. A drink in a town with a 3% consumption tax therefore costs `net × (1 + 0.25 + 0.03)`.

Rates change (by law for VAT, by a town's decision for consumption tax), and which reduced VAT rate applies to food service has been the subject of repeated changes to the law. Rates cannot be constants in code.

Money is integer minor units (CLAUDE.md, "Monetary amounts"), so the split has to be defined exactly, including what happens to the fraction of a cent.

## Decision

1. **A rate is an integer number of basis points.** 2500 is 25%, 300 is 3%, 150 is 1.5%. The type is `BasisPoints` in `@bi/core`, an integer from 0 to 10000, constructed with `parseBasisPoints`. No floats and no decimal strings anywhere a rate is stored or passed.

2. **Rates are data.** They live on a TaxClass in the financial core (see `docs/domain-model.md`), per legal entity, and can be edited. Nothing in code names a rate.

3. **The split is one function, `splitTaxInclusive` in `@bi/core`.** Given a price that includes tax and the two rates, with `d = 10000 + vatRateBp + consumptionTaxRateBp`:

   - `vat = round(gross × vatRateBp / d)`
   - `consumptionTax = round(gross × consumptionTaxRateBp / d)`
   - `net = gross − vat − consumptionTax`

   Each tax is the correctly rounded value of its exact share. The net amount takes whatever is left, so the three parts always add up to the price, to the cent.

4. **Rounding is half away from zero**, in integer arithmetic. A refund of −2,50 splits into exactly the negatives of what a sale of 2,50 splits into.

5. **A rate of 0 means the tax is not charged.** A business outside the VAT system has classes with a VAT rate of 0.

6. **Whoever issues a document keeps the rates and the amounts it used.** Editing a TaxClass changes what is calculated from then on and nothing already issued. This is the till's obligation when it stores a receipt.

## What this does not decide

- **What the function is applied to.** A receipt reports one base and one tax amount per rate. Splitting the receipt's total per tax class gives those figures directly; splitting each line and adding up can differ from them by a cent. The till decides this when it is built; the expectation is per receipt and tax class.
- **Zero-rated, exempt and not-subject-to-tax.** The fiscal message distinguishes them. Here all three are a rate of 0; the distinction is added with fiscalization.
- **Quantity times unit price.** `Money` has no multiplication yet. It is added with the till, together with the decision on fractional quantities.
- **Ledger accounts for the tax amounts.** Which account receives VAT and which receives consumption tax is decided with the till's posting rules.

## Alternatives considered

- **Percent as a decimal number (`25`, `2.5`).** Rejected. It invites floating-point arithmetic on money and leaves the precision undefined.
- **Round the net amount first, then calculate each tax from it.** Rejected. `net = round(gross / 1.28)`, `vat = round(net × 0.25)` and `consumptionTax = round(net × 0.03)` do not always add back up to the price, and a receipt whose parts do not sum to its total is wrong on its face.
- **Distribute the rounding remainder across all three parts.** Rejected. It would move a tax amount away from its correctly rounded value to make the sum work, when the net amount can absorb the difference without anyone being owed a wrong figure.
- **A generic list of taxes instead of two named rates.** Deferred. Two named rates keep every call site readable (`vat`, `consumptionTax`) and match what exists in law. A third tax inside a price would be added as a third named rate.
- **Dated rate versions on a TaxClass.** Deferred. Because every issued document keeps its own rates, history is correct without them. Scheduling a rate change in advance is a convenience that can be added when a customer asks.

## Consequences

**Positive:**
- The parts of a price always sum to the price, by construction.
- Tax amounts match the "recalculated rate" method Croatian tills and tax guidance use (for 25% and 3%: 19.53% and 2.34% of the price).
- One function to test and to trust; every module that needs the split calls it.

**Negative:**
- Rates finer than 0.01% cannot be represented. No tax in scope needs it.
- The net amount is not `round(gross / 1.28)` in every case; it can differ by a cent. That is the intended trade.
- Two named rates is a Croatian shape. Another country's tax structure may need a different function next to this one.
