/**
 * Coffee shop LOB module.
 *
 * Depends on @bi/core (primitives) and @bi/financial-api (public financial
 * interface). Never imports from @bi/financial directly — module boundary
 * is enforced by package dependencies.
 *
 * Owned entities (see docs/domain-model.md once expanded):
 *   - Shop, Shift, MenuItem, Recipe
 *
 * Tag namespace: `coffee_shop.*` (e.g., `coffee_shop.shop_id`).
 */

export {};
