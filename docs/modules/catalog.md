# Module: catalog

The prose model for the `catalog` module. Code implements this document; when they disagree, one is wrong.

`catalog` is a switchable module (ADR 0018): it is on or off per business unit. It depends on `org` (an article belongs to a business unit) and on `financial` (an article names a tax class).

## Purpose

`catalog` holds what a business unit sells and at what price: the menu of a cafe, the price list of a restaurant. The till rings up articles from it. Nothing here is about a cafe in particular; a shop or a service business has articles and groups too.

## Entity overview

- **ArticleGroup** - a named group of articles, such as "Kava" or "Pivo".
- **Article** - one thing that can be sold, with its price and tax class.

## Decisions that shape the model (2026-12-07)

- **Each business unit has its own articles and prices.** Nothing is shared between units. Copying a price list from one unit to another can be added later.
- **One price per article, tax included.** Changing a price is an edit; whoever issues a receipt keeps the price it used.
- **Groups are one level deep.** A group has no parent.
- **Articles are sold by the piece.** There is no unit of measure and no fractional quantity yet.

---

## ArticleGroup

**Purpose.** Groups articles for two readers: the person at the till, who finds an article by its group, and the owner, who wants sales split by group (coffee, soft drinks, spirits, beer).

**Fields.**

- `id` - UUID. `ArticleGroupId` in `@bi/core`.
- `tenant_id` - tenant scope.
- `business_unit_id` - the business unit the group belongs to. Set at creation and never changed.
- `name` - display name. Stored trimmed, 1 to 120 characters.
- `sort_order` - a whole number from 0, default 0. Lower comes first on screens; groups with the same value are ordered by name. The API returns it; ordering is the client's job.
- `is_active`, `deactivated_at` - lifecycle per ADR 0009.
- `metadata` - jsonb. Holds `lifecycle_history` (ADR 0013); otherwise free for callers.
- `created_at`, `updated_at`.

**Invariants.**

- A group belongs to exactly one business unit, in the same tenant.
- `name` is unique within the business unit, ignoring letter case, and counting deactivated groups.
- A group is never deleted. It is deactivated, and can be reactivated.
- A deactivated group cannot be edited, and no article can be created in it or moved into it. Articles already in it stay where they are.

---

## Article

**Purpose.** One thing a business unit sells: "Espresso", "Točeno pivo 0,5". It carries what the till needs to ring it up: a price that includes tax, and the tax class that says how that price splits into net amount and tax (`docs/domain-model.md`, TaxClass; ADR 0020).

**Fields.**

- `id` - UUID. `ArticleId` in `@bi/core`.
- `tenant_id` - tenant scope.
- `business_unit_id` - the business unit the article belongs to. Set at creation and never changed.
- `legal_entity_id` - the business unit's legal entity. Never sent by a caller; stored so that the database can require the tax class to belong to the same company.
- `article_group_id` - the group the article is in. Always a group of the same business unit.
- `name` - display name, as printed on the receipt. Stored trimmed, 1 to 120 characters.
- `price` - `Money`: the price for one piece, tax included. Zero is allowed (something given free of charge still appears on a receipt); negative is not.
- `tax_class_id` - the tax class. Always one of the same legal entity.
- `sort_order` - as on ArticleGroup, within the group.
- `is_active`, `deactivated_at` - lifecycle per ADR 0009.
- `metadata` - jsonb. Holds `lifecycle_history`; otherwise free for callers.
- `created_at`, `updated_at`.

**Invariants.**

- An article belongs to exactly one business unit, and its group belongs to that same unit. The database enforces the second with a composite foreign key.
- The tax class belongs to the legal entity of the article's business unit. The database enforces it with a composite foreign key.
- `name` is unique within the business unit, ignoring letter case, and counting deactivated articles.
- The price is not negative.
- An article is never deleted. It is deactivated, and can be reactivated.
- A deactivated article cannot be edited.

**What is checked when an article is created or edited.**

- The business unit exists and is active. A closed venue's catalog is read-only.
- The group exists in that business unit and is active.
- The tax class exists in the unit's legal entity and is active. An article keeps a tax class that is deactivated later; whether such an article can still be sold is the till's rule.

**Price and tax class changes** take effect for sales made afterwards. Nothing already issued changes, because a receipt stores the price, the rates and the amounts it used. No history of an article's prices is kept here.

---

## How catalog relates to other modules

- **org.** `business_unit_id` is a foreign key to `app.business_units`. To learn a unit's legal entity and whether it is active, `catalog` calls `BusinessUnitLookup` from `@bi/org-api`.
- **financial.** `tax_class_id` is a foreign key to `app.tax_classes`. To check a tax class, `catalog` calls `TaxClassLookup` from `@bi/financial-api`.
- **till.** Reads the articles of a sale through `ArticleLookup` from `@bi/catalog-api` (each with its group's name, price and tax class) and copies what it needs onto its receipt lines. `till` cannot be on while `catalog` is off, so the catalog cannot be switched off for a unit whose till is on.

## What switching the module off does

Every catalog route for that business unit answers `403 module_not_enabled`, reads included. Nothing is deleted; switching it back on brings the same articles back. A module that depends on `catalog` cannot be on while `catalog` is off (ADR 0018).

## HTTP

Routes live in `apps/api`, under the business unit and behind the module guard:

- `GET  /v1/business-units/:unitId/catalog/article-groups` - cursor-paginated by name; `includeInactive`.
- `GET  /v1/business-units/:unitId/catalog/article-groups/:id`
- `POST /v1/business-units/:unitId/catalog/article-groups`
- `PATCH /v1/business-units/:unitId/catalog/article-groups/:id`
- `POST /v1/business-units/:unitId/catalog/article-groups/:id/deactivate` and `/reactivate`
- `GET  /v1/business-units/:unitId/catalog/articles` - cursor-paginated by name; `articleGroupId`, `includeInactive`.
- `GET  /v1/business-units/:unitId/catalog/articles/:id`
- `POST /v1/business-units/:unitId/catalog/articles`
- `PATCH /v1/business-units/:unitId/catalog/articles/:id`
- `POST /v1/business-units/:unitId/catalog/articles/:id/deactivate` and `/reactivate`

A group or article of another business unit is reported as not found under this unit's path. A price is sent and returned as `{ "amount": 250, "currency": "EUR" }`, integer minor units.

## Deferred

- Copying a catalog from one business unit to another.
- Units of measure and fractional quantities.
- Article codes, barcodes, images, modifiers ("with milk"), and prices that depend on the time of day.
- Stock and recipes. Those belong to an inventory module.
- A history of price changes.
