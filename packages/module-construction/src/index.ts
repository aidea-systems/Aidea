/**
 * Construction LOB module.
 *
 * Depends on @bi/core (primitives) and @bi/financial-api (public financial
 * interface). Never imports from @bi/financial directly — module boundary
 * is enforced by package dependencies.
 *
 * Owned entities (see docs/domain-model.md once expanded):
 *   - Project, Phase, Budget, Subcontractor, Commitment
 *
 * Tag namespace: `construction.*` (e.g., `construction.project_id`).
 */

export {};
