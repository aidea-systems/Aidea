-- A table's outline and its place on a floor plan.
--
-- The frontend's Floor screen draws each table by a shape and a
-- position. Both become fields of app.dining_tables. See
-- docs/modules/table-service.md, "DiningTable", and
-- docs/adr/0023-table-service-tabs.md, decision 11.
--
-- Existing tables keep working: every one becomes `square` and has no
-- position, which is what "nobody has placed it" looks like. No grant
-- changes: the application roles already have select, insert and
-- update on the table.

alter table app.dining_tables
  -- The outline a plan draws.
  --
  -- MIGRATION COUPLING (ADR 0012). The set is paired with
  -- DINING_TABLE_SHAPES in
  --   packages/table-service/src/domain/dining-table.ts
  -- Adding a shape means: a new migration that replaces this CHECK, the
  -- constant, and the frontend's floor plan, which draws each one.
  add column shape text not null default 'square',

  -- Where the table's centre stands on its area's plan, as whole
  -- percentages of the plan's width and height. Both or neither: a
  -- table without them has not been placed. The range is paired with
  -- TABLE_POSITION_MAX in the same file.
  add column plan_x smallint,
  add column plan_y smallint,

  add constraint dining_tables_shape_check
    check (shape in ('round', 'square', 'rect')),

  -- The `is not null` pair is not decoration: with one coordinate
  -- missing, `between` alone gives unknown, and a CHECK lets unknown
  -- through.
  add constraint dining_tables_plan_position_check
    check (
      (plan_x is null and plan_y is null)
      or (
        plan_x is not null and plan_y is not null
        and plan_x between 0 and 100 and plan_y between 0 and 100
      )
    );
