-- Staff permissions (ADR 0026, decision 16; docs/modules/org.md,
-- "StaffMember"): what a staff member may do at a till or a desk beyond
-- what everyone logged in at a venue may.
--
-- A set of words from a closed list, the same at every venue the person
-- works at. The list is STAFF_PERMISSIONS in
--   packages/org-api/src/staff-permission.ts
-- Adding a permission (ADR 0012): update that list, and a migration that
-- recreates the CHECK below. The modules that ask a permission are the
-- ones that enforce it; this table only holds it.

alter table app.staff_members
  add column permissions text[] not null default '{}'
    constraint staff_members_permissions_check
    check (permissions <@ array['cancel-receipts', 'take-back-cash']::text[]);

-- Everyone who worked here before could do all of it; they keep it, so
-- that nothing changes for anyone on the day this runs. A staff member
-- created afterwards starts with none (decided with the user).
update app.staff_members
  set permissions = array['cancel-receipts', 'take-back-cash']::text[];
