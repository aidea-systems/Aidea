-- A cause for ledger entries made by operational modules (ADR 0022,
-- decision 4; docs/domain-model.md, Transaction, "Postings made by
-- operational modules").
--
-- Until now a caller could only say 'adjustment', 'opening_balance' or
-- 'system'. A module that posts on behalf of one of its own documents
-- (the till, for a receipt) now says 'module_document' and names itself
-- and the document. One kind serves every module, so the financial core
-- never has to learn a module's name.

alter table app.transactions
  -- The key of the module whose document caused the Transaction, e.g.
  -- 'till'. The document's id goes into the existing source_id column.
  add column source_module text;

-- The closed set gains one value. Paired with SOURCE_KINDS in
--   packages/financial/src/infrastructure/db/tables/transactions.ts
-- (re-exported by packages/financial/src/domain/transaction.ts).
-- Adding a value (ADR 0012): update that list, and write a migration
-- that drops and recreates this CHECK, as this one does.
alter table app.transactions
  drop constraint transactions_source_kind_check;

alter table app.transactions
  add constraint transactions_source_kind_check
    check (source_kind in (
      'invoice_issued', 'invoice_received',
      'payment_received', 'payment_sent',
      'adjustment', 'opening_balance', 'period_close',
      'fx_revaluation', 'reversal', 'system',
      'module_document'
    )),

  -- A module key, in the same format as everywhere else. Paired with
  -- MODULE_KEY_PATTERN in packages/core/src/runtime/module-registry.ts
  -- and with business_unit_modules_module_key_format_check (org
  -- migration 0002).
  add constraint transactions_source_module_format_check
    check (source_module is null or source_module ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),

  -- 'module_document' names a module and a document; no other kind
  -- names a module. (source_id stays free for the other kinds: Invoice
  -- and Payment will use it.)
  add constraint transactions_module_document_source_check
    check (
      (source_kind = 'module_document' and source_module is not null and source_id is not null)
      or (source_kind <> 'module_document' and source_module is null)
    );

-- A document causes at most one Transaction. This is the database's own
-- guarantee that a receipt cannot be posted twice; the posting service
-- checks first and reports it as a typed error, and this index catches
-- two postings that race. A reversal has source_kind = 'reversal' and is
-- not covered: it is a different Transaction about the same event.
create unique index transactions_module_document_unique
  on app.transactions (tenant_id, source_module, source_id)
  where source_kind = 'module_document';
