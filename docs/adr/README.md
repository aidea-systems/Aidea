# Architectural Decision Records

ADRs document significant architectural choices. Each ADR is a short markdown file recording the context, decision, alternatives considered, and consequences of a single decision.

## When to write an ADR

- A structural choice that affects multiple modules
- A choice between meaningful alternatives where the reasoning is non-obvious
- A decision you'd want to revisit if circumstances changed

## Format

See existing ADRs for examples. Keep them short (1-2 pages). The value is in writing them down, not in detailed prose.

## Numbering

ADRs are numbered sequentially. Never renumber. Superseded ADRs stay in place with a status note linking to the superseding ADR.

## Statuses

- `Proposed` - under discussion
- `Accepted` - active
- `Superseded by NNNN` - replaced by a later ADR
- `Deprecated` - no longer relevant

## Current ADRs

- 0001 - Modular monolith over microservices
- 0002 - Double-entry ledger
- 0003 - Supabase as managed platform
- 0004 - Shared database with RLS for tenancy
- 0005 - Drizzle-owned migrations against Supabase Postgres
- 0006 - Business tables live in the `app` schema
- 0007 - Outbox-backed event bus
- 0008 - SourceRecord preservation
- 0009 - No deletes for tenant-scoped entities; use `is_active`
- 0010 - Multi-tenant access control: roles, RLS, and tenant context
- 0011 - Errors as tagged plain objects, not class hierarchies
- 0012 - Schema-level patterns for entity creation and identity
- 0013 - Update operation conventions
- 0014 - Read-side conventions (pagination, search, filtering)
- 0015 - Period uses status, not `is_active`
- 0016 - Transaction number generation strategy
- 0017 - Operational modules alongside connectors
- 0018 - Capability modules, presets, and per-unit switches
- 0019 - One web app for all module screens
- 0020 - Tax rates in basis points, and how tax is taken out of a price
- 0021 - The frontend arrives piece by piece; the till is its own app
- 0022 - Receipts of the till: numbering, tax, posting, fiscalization
- 0023 - Table service: tabs, and how a tab becomes a receipt
- 0024 - Accommodation: rooms, and reservations that hold a room
- 0025 - Accommodation: the guest's bill, and who issues a hotel's invoice
- 0026 - Roles: who may do what, and where
- 0027 - Accommodation: the guests of a stay, their tourist tax, and reporting them
- 0028 - Tasks, and how a task names what it is about
