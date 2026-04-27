# ADR 0007: Outbox-backed event bus for inter-module communication

**Status:** Accepted
**Date:** 2026-04-24

## Context

Modules need to react to events in other modules without tight coupling. The financial core posts an invoice; the coffee shop module wants to update its revenue dashboard; the inventory module wants to post stock receipts. The publisher should not know who's listening.

For a modular monolith with future extraction in mind, the event mechanism needs to be:
- Reliable (events are not lost if the process crashes)
- Atomic with the state change that produced them (no "state updated but event dropped")
- Observable (who processed what, when, with what errors)
- Portable (same code works when we later swap transports)

Options considered:

- **In-process EventEmitter.** Simple, no durability. Lost if the process crashes mid-processing.
- **External broker (Kafka, NATS, RabbitMQ).** Durable and fast. Adds infrastructure we don't need yet.
- **Postgres outbox pattern.** Events written to a table as part of the same transaction as the state change; a dispatcher picks them up and delivers to subscribers.

## Decision

Implement an outbox-backed event bus over Postgres.

Pattern:

1. When a module posts a state change (e.g., `postTransaction`), it writes both the state rows AND an `outbox_events` row in the **same DB transaction**.
2. A background dispatcher polls or uses `LISTEN/NOTIFY` to pick up unprocessed events.
3. Each subscriber has its own consumer-group record. Subscribers receive events in order (per aggregate); delivery is at-least-once.
4. After a subscriber processes an event successfully, its consumer-group progress is advanced.
5. Failed processing is retried with backoff; persistent failures go to a dead-letter state for inspection.

Event contracts:

- Events are named hierarchically: `financial.invoice.issued`, `financial.payment.received`, etc.
- Events carry IDs and tags; subscribers query back for detail. Events are not used as bulk data transport.
- Every event carries `tenant_id`. Subscribers filter by tenant when processing.
- Event schema changes are additive. Removing or repurposing fields requires a new event type.

The `EventBus` interface is defined in `@bi/core`. The Postgres-backed implementation lives in `@bi/financial/infrastructure/events` for now; it may move to its own package when a second module needs to emit events.

## Alternatives considered

- **In-process EventEmitter.** Rejected: a process crash between "state written" and "subscribers invoked" loses events. This happens and it's hard to recover from without an outbox.
- **External broker from day one.** Rejected: adds a second infrastructure component, requires operational knowledge we don't have time for, and Postgres-based outbox handles our volume comfortably.
- **Change Data Capture via Postgres logical replication.** Interesting but requires fragile coupling to table shapes; outbox is cleaner because events are explicit, not derived.

## Consequences

**Positive:**
- Events and their causing state changes commit together - no split-brain.
- Observability is trivial: the outbox table IS the event log.
- At-least-once delivery is built in.
- No new infrastructure for MVP.
- Future upgrade to Kafka/NATS swaps the dispatcher without touching modules.

**Negative:**
- Poll or LISTEN/NOTIFY adds a small ongoing DB load.
- Subscribers must be idempotent (at-least-once, not exactly-once).
- Event ordering guarantees are per-aggregate, not global.

**Neutral:**
- The outbox table will grow. A retention/archival policy is needed before production scale.
