/**
 * Public API of the financial module.
 *
 * This package contains only types and interfaces — no implementation.
 * LOB modules import from here. The implementation in @bi/financial is
 * wired in at the composition root (apps/api).
 *
 * This separation is load-bearing: it prevents accidental imports into
 * financial internals and keeps the module boundary machine-enforced.
 *
 * Entries will be added incrementally as the financial module grows.
 */

export {};
