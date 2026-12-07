-- Domain entities: app.article_groups and app.articles (catalog module).
--
-- What a business unit sells and at what price. See
-- docs/modules/catalog.md for the prose model.
--
-- First migration of the catalog module, recorded in its own journal
-- table, app.__drizzle_migrations_catalog. It runs after the org and
-- financial modules' migrations because `catalog` declares both as
-- dependencies (ADR 0018), and it references their tables:
-- app.business_units (org) and app.tax_classes (financial). Foreign keys
-- in that direction are allowed; neither of those modules may reference
-- these tables.

-- ============================================================================
-- app.article_groups
-- ============================================================================

create table app.article_groups (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer. Plain FK: it
  -- guarantees existence, not same-tenant (FK checks do not go through
  -- RLS). The services look the business unit up under RLS first.
  business_unit_id uuid not null
    constraint article_groups_business_unit_fk
    references app.business_units(id),

  -- Display name. Stored trimmed. The length limit is paired with
  -- ARTICLE_GROUP_NAME_MAX_LENGTH in
  --   packages/catalog/src/domain/article-group.ts
  -- Changing it (per ADR 0012) means updating that constant and a new
  -- migration that drops and recreates article_groups_name_check.
  name text not null,

  -- Lower comes first on screens. The API returns it; ordering is the
  -- client's job.
  sort_order integer not null default 0,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  -- Hosts lifecycle_history (ADR 0013); otherwise free for callers.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint article_groups_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 120),

  constraint article_groups_sort_order_check
    check (sort_order >= 0),

  -- is_active and deactivated_at move together (ADR 0009).
  constraint article_groups_deactivation_consistency_check
    check (is_active = (deactivated_at is null))
);

-- One name per business unit, ignoring letter case, and counting
-- deactivated groups. tenant_id leads per CLAUDE.md; this index also
-- serves "the groups of this business unit".
create unique index article_groups_unit_name_unique
  on app.article_groups (tenant_id, business_unit_id, lower(name));

-- Composite-FK target on (id, business_unit_id): lets articles require
-- that an article's group belongs to the article's business unit.
create unique index article_groups_id_business_unit_unique
  on app.article_groups (id, business_unit_id);

alter table app.article_groups enable row level security;

create policy tenant_isolation on app.article_groups
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.article_groups to app_user, app_service;
-- No DELETE per ADR 0009: groups are deactivated, never deleted.

-- ============================================================================
-- app.articles
-- ============================================================================

create table app.articles (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer.
  business_unit_id uuid not null,

  -- The business unit's legal entity, denormalized. No caller sends it:
  -- the service copies it from the business unit. It exists so that the
  -- two composite FKs below can tie the article's tax class to the same
  -- company as the article's business unit.
  legal_entity_id uuid not null,

  article_group_id uuid not null,

  -- Display name, as printed on a receipt. Stored trimmed. The length
  -- limit is paired with ARTICLE_NAME_MAX_LENGTH in
  --   packages/catalog/src/domain/article.ts
  name text not null,

  -- The price for one piece, tax included, as integer minor units plus
  -- currency (Money). Zero is allowed; negative is not.
  price_amount bigint not null,

  -- The currency CHECK is paired with CURRENCY_EXPONENTS in
  --   packages/core/src/values/currency.ts
  -- and mirrors the CHECKs in the financial module. Adding a currency
  -- recreates all of them (ADR 0012).
  price_currency text not null
    constraint articles_price_currency_check
    check (price_currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  tax_class_id uuid not null,

  sort_order integer not null default 0,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint articles_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 120),

  constraint articles_price_not_negative_check
    check (price_amount >= 0),

  constraint articles_sort_order_check
    check (sort_order >= 0),

  constraint articles_deactivation_consistency_check
    check (is_active = (deactivated_at is null)),

  -- "Business unit exists" and "legal_entity_id is that unit's legal
  -- entity" in one FK, via business_units_id_legal_entity_unique (org
  -- migration 0000).
  constraint articles_business_unit_in_legal_entity_fk
    foreign key (business_unit_id, legal_entity_id)
    references app.business_units(id, legal_entity_id),

  -- The group belongs to the same business unit as the article.
  constraint articles_group_in_business_unit_fk
    foreign key (article_group_id, business_unit_id)
    references app.article_groups(id, business_unit_id),

  -- The tax class belongs to the same legal entity as the article's
  -- business unit, via tax_classes_id_legal_entity_unique (financial
  -- migration 0017). Together with the first FK this makes "a venue
  -- sells under its own company's tax rates" a fact of the schema.
  constraint articles_tax_class_in_legal_entity_fk
    foreign key (tax_class_id, legal_entity_id)
    references app.tax_classes(id, legal_entity_id)
);

-- One name per business unit, ignoring letter case, and counting
-- deactivated articles.
create unique index articles_unit_name_unique
  on app.articles (tenant_id, business_unit_id, lower(name));

-- "The articles of this group", the till's main read.
create index articles_tenant_unit_group_idx
  on app.articles (tenant_id, business_unit_id, article_group_id);

alter table app.articles enable row level security;

create policy tenant_isolation on app.articles
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.articles to app_user, app_service;
-- No DELETE per ADR 0009: articles are deactivated, never deleted.
