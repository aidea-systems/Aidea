# ADR 0026: Roles: who may do what, and where

**Status:** Accepted
**Date:** 2026-12-14

## Context

Until now the server knew two things about a signed-in user: who they are, and which organisation (tenant) they may enter. Anyone who could enter could do everything in it. ADR 0010 put a `roles` array on the tenant access row and in the tenant context, and nothing ever read it.

That was acceptable while the only user was the owner. It is not once a receptionist, a housekeeper and a till tablet sign in: a housekeeper must not read a guest's name, a receptionist must not change tax settings, and a tablet on a counter must not reach the ledger. The backlog had collected a dozen entries waiting for "roles arriving on the server".

The frontend already has a complete model, used by every menu and address of its screens (`apps/web/src/core/access`): a person holds *grants*, each a role at a place in the organisation tree; a role is a template that says which screen modules, which kinds of data and which actions it includes. That model only decides what the browser shows. Its own comment says that enforcement belongs on the server. The screens are used as built (ADR 0021), so the server takes the frontend's shape and adds the enforcement.

The work is in three stages, each proposed on its own. This ADR decides the model and the first stage. The second is Administration > Users (handing out and taking back roles on a screen) and the link from a sign-in account to a staff member. The third is permissions for staff who identify themselves with a PIN at a till or a desk.

## Decision

### 1. A grant is a role at a place

A grant names a user, a role and a place. A place is the group (the whole tenant), a company (a legal entity) or a venue (a business unit).

- A grant at the group reaches every company and venue.
- A grant at a company reaches every venue of that company, outlets included.
- A grant at a venue reaches that venue. It reaches the venue's outlets only when the grant says so (`withOutlets`).

A user may hold several grants: a manager at one venue and plain staff at another. This is the frontend's rule (`grantApplies`), restated; the two must stay alike.

Grants are rows of `app.access_grants`, owned by `org`. A grant is never edited or deleted. Taking a role back marks the row with who and when; handing it out again is a new row. The table therefore is its own history.

The tenant access row (`app.user_tenant_access`) keeps its one job: it says which organisation a user may enter, before any tenant context exists. A user with access and no grant can sign in and can do nothing.

### 2. Roles are fixed in code, with the frontend's names

A role is not data a customer edits. The list is in code, and a role's id is the frontend's id (`owner`, `finance`, `general-manager`, `unit-manager`, `venue-manager`, `front-office`, `housekeeping`), so a grant read from the server is understood by the frontend's rules without translation.

Only roles that open something today exist on the server. `employee`, `kitchen`, `door` and `promoter` have no connected screen; each arrives with its screens.

**One role is not the frontend's: `till-device`.** The till's tablet signs in with an account and stays signed in on a counter. Before this ADR that account was an owner's. `till-device` at a venue allows what the tablet app calls and nothing else. The web app does not know the role and so shows such an account nothing.

**The list of roles lives in `apps/api`, not in `org`**, for the reason the presets do (ADR 0018): a role names what it may do in modules that depend on `org`, and `org` must not know them. `org` stores a role's id and checks its shape; whether the id names a role is asked of the list handed over by the composition root.

### 3. A role is a list of permissions, and a permission names the data it exposes

The frontend's template says which *screens* a role opens. The server cannot use that directly: one route serves several screens, and one screen calls several routes. So the server has its own vocabulary, a closed list of about twenty permissions such as `reception.write` or `housekeeping.read`, and each role is a list of them.

A role gets what its connected screens need and nothing more. When a screen arrives, the roles that open it gain the permissions it needs, in the same change.

Each permission names the kind of data it exposes, in the frontend's categories (`operational`, `financial`, `guest-personal`, `hr`, and so on), or none. Each role names the categories it may see, copied from the frontend's template. **The process does not boot if a role holds a permission whose data the role may not see.** That is what holds "housekeeping never sees a guest's name" and "the front office sees no financial figures": not a filter on answers, but the absence of every route that returns such data.

### 4. Every route declares what it needs, and an undeclared route stops the boot

One table in `apps/api` lists every authenticated route with the permission it asks and where it asks it:

- **at the venue** named in the path: the caller needs a grant that reaches that venue and whose role holds the permission;
- **at the group**: the caller needs such a grant at the group itself. The ledger's own routes, the organisation's structure, module switches and staff management are asked here;
- **anywhere**: the caller needs the permission at some place, and the route returns only what the caller reaches. The organisation tree and the owner's overview are of this kind;
- **signed in**: no permission, for the routes that only say who the caller is.

A route registered without a line in the table makes the process refuse to start, and so does a line that names no route. A new route cannot be forgotten, and the whole of "who may call what" is one file to review.

The check runs before the module guard, so a caller without permission learns nothing about a venue's switches. It answers `403 not_permitted` with the permission's name. A grant is read on every request and nothing about roles is in the sign-in token, so a role taken back stops working at the next request.

### 5. Services do not know roles

Permission is checked where the module switch is checked: in the API, ahead of the handler. A service is called by a route that was allowed, by a seed, or by a test, and asks nothing about who is calling. Postgres keeps organisations apart (RLS); the API keeps roles apart inside one.

The exception is `org`'s own rule about grants (decision 7).

### 6. What is asked at the group for now

The ledger's routes (`/v1/accounts`, `/v1/transactions` and the rest of the financial core) list across companies and take the company as a filter. Scoping them to a grant at a company means restricting every listing, and no screen calls them yet. Until one does, they need a grant at the group.

Staff management is asked at the group for a different reason: one person works at several venues with one PIN, so a manager who could set a PIN at their venue would set it for the others too. A venue's manager can list the names of the people at the venue and nothing more. The rule for managers comes with the third stage.

*Amended 2026-12-16 (with the Employees screen, decided with the user):* a venue's manager also **reads** the venue's staff: `GET /v1/business-units/:unitId/staff`, asked as `staff.read` at the venue, which the owner and the manager roles hold. It answers each person's name, the venues they work at, their staff permissions, whether they are active and whether an OIB is on record, and never the OIB itself, a PIN or anything about a sign-in. Changing staff, their PINs and their permissions stays the owner's, asked at the group, for the reason above.

### 7. The last owner cannot be removed

`org` refuses to take back a grant when it is the last one at the group whose role may manage access. Without it an organisation could lock itself out with nobody able to hand out a role. Handing out and taking back take one lock per tenant, so two changes cannot both be "not the last".

### 8. Everyone who could enter became an owner

The migration that creates the table gives every user with active access to a tenant the role `owner` at the group. Nobody loses anything on the day the check is switched on. Narrower roles are handed out afterwards.

### 9. The development bypass is an owner

With `BI_DEV_AUTH_BYPASS=1` (never in production, ADR 0010) the caller is not a real account and has no grants. The check treats it as an owner at the group. It is a tool for a developer's machine.

### 10. People are added by a script for now

Creating a sign-in account needs the Supabase service key and, for an invitation, mail delivery. Neither belongs in the API process before hosting is decided. Until then a command adds a person: the account if it does not exist, the access row, and a first grant. Inviting from the app is its own step.

## What the first stage does not do

- No screen hands out or takes back a role. The services exist; Administration > Users is the second stage.
- A user has no display name on the server. It arrives with the second stage, with the link to a staff member.
- A staff member at a till or a desk still may do everything a logged-in staff member could do before: cancel a receipt, take a payment, leave a bill unpaid. Permissions for them are the third stage.
- A manager cannot add staff or set PINs (decision 6).
- A company's finance user cannot read the ledger's routes (decision 6).
- Nothing is recorded about a refused request beyond the server's log.

## Second stage: users, and handing roles out on a screen (2026-12-14)

The first stage enforced roles and left two things to scripts: who a user is, and who holds what. This stage gives an owner a screen for both, Administration > Users, which the frontend has as a read-only list over sample data.

### 11. What the organisation knows about a user is a row of its own

A sign-in account belongs to the sign-in service: an id, an address, a password. The organisation needs two more things about the person behind it: a name to show, and, for some, which staff member they are. They are kept in `app.user_profiles`, one row per user and tenant, owned by `org`.

- **The name** is what screens show wherever a user did something. Until an owner types one, the address the person was added with stands in for it.
- **The address** is copied when the person is added, to be shown. It is never used to sign in and nothing checks it against the sign-in service. It is personal data and is not logged.
- **The staff member**, optional, at most one user per staff member. This stage stores and shows the link and decides nothing by it. What it is for is the third stage: a receptionist signed in as themselves who needs no PIN, and a housekeeper's own rooms.

The profile is not the door. Whether a user may enter the tenant is still the access row (ADR 0010), and what they may do is their grants. A profile without either describes someone who can do nothing.

**A role can be handed only to a user who has a profile.** That is what keeps a role from being handed to an id that names nobody: the route that hands out a role takes a user of the organisation, not a UUID.

### 12. Handing out and taking back are an owner's, asked at the group

Four routes ask `access.manage` at the group, which only `owner` holds: list the users with what each holds, hand a role out, take a grant back, and change a user's name or staff member. An owner may hand out any role at any place, `owner` included, and may take back any grant, their own included; the rule of decision 7 is the one limit.

A manager cannot hand out roles at their venue. It would be a narrower `access.manage`, asked at a venue, and nobody has asked for it.

### 13. Names of users are one narrow read

A reservation's history says who made each change, by user id. A receptionist is not an owner and may not list users with their roles. So there is a second read that returns each user's id and name and nothing else, for the roles whose screens show who did something (`users.names`).

### 14. What the screen adds to the original

The original lists users and role templates and changes nothing. Decided with the user: a user's drawer gains "Add role", "Take back" beside each role, an editable name, and "Link to staff member". The template of `till-device` is added to the web app's list so that the screen can describe a role it would otherwise not know; it opens no screen there.

### What the second stage does not do

- Nobody is invited or removed here. A person is still added by the command (decision 10); taking back every role closes everything to them, and their profile and their access row stay.
- A user with a profile whose access row is switched off is still listed.
- Nothing follows from the staff link yet.
- A change of a name is not recorded as history; who was handed which role, and when it was taken back, is.

## Third stage: staff at a till or a desk (2026-12-15)

Grants say what a signed-in user may do. A receipt, though, is issued by a staff member who said who they are with a name and a PIN, and until now any staff member logged in at a venue could do everything a till allows, cancelling a receipt included. This stage gives staff permissions of their own, lets a signed-in user who is a staff member act as that person without a PIN, and gives a housekeeper their own rooms. Decided with the user; decisions 15 and 16 were built first, decision 17 ("My rooms") the same day as the next piece.

### 15. A linked user is their staff member at the desk, without a PIN

A user linked to a staff member (decision 11) can start a staff session for that staff member without a PIN: they have just signed in as themselves, which is a stronger proof than four digits. The session is an ordinary staff session, with its 16 hours and its ways of ending, and everything that takes a staff session takes it as it is.

- It asks the permission `staff.self` at the venue. The owner, the managers and the front office hold it. **The till device does not**: a tablet's account is shared by whoever stands at the counter, and must never be anyone in particular. The till's tablet keeps the PIN.
- The staff member must be active and assigned to the venue, and the venue open, as for a PIN.
- A browser left signed in can then issue receipts as its user. That is what an open staff session already allows, and was accepted as such.

### 16. Staff hold a short list of permissions, fixed in code

A staff member holds some of a closed list of permissions, the same at every venue they work at (as an operator's rights are kept in Remaris):

- `cancel-receipts`: cancel a till receipt, and cancel a hotel invoice, which is a till receipt.
- `take-back-cash`: reverse a cash movement.

Everything else a logged-in staff member does stays open to every one of them: selling, taking a payment, a table's tab, opening and closing a shift, cash in and out.

- **The list is in `@bi/org-api`.** Unlike roles (decision 2), a staff permission is a word several modules read on the holder of a session, so it is shared vocabulary; `org` stores it and each module enforces its own. Adding one is a change to that list, a migration of the CHECK, and the code that asks it.
- **The till asks, not the API.** Cancelling is the till's own step, used by its routes and by accommodation alike; the check sits in the step, so neither path can skip it.
- **Existing staff kept everything**: the migration gave every staff member both. **A staff member created afterwards starts with neither** (decided with the user): an owner hands them out.
- Only an owner changes them, with the rest of a staff record (`staff.manage`, decision 6). A screen comes with the staff screens.

### 17. A housekeeper sees their own rooms; the board is a supervisor's (2026-12-15)

The frontend's own rule: whoever may approve housekeeping gets the supervisor board, a room attendant gets "My rooms", the rooms given to them, made for a phone. Here an attendant is a signed-in user linked to a staff member (decision 11), and their rooms are the tasks assigned to that staff member.

- **A new permission, `housekeeping.mine`**, asked at the venue: read the tasks given to one's own staff member, start one, say it is cleaned. The role `housekeeping` holds it and nothing of the board.
- **The board, assigning and inspecting are a supervisor's**: `housekeeping.read` and `housekeeping.write` stay with the owner and the managers, and the role `housekeeping` no longer holds them. So an attendant cannot give a room to someone, inspect their own clean, or see who else has which room. The frontend's template for the role has no `approve`, which is what shows it "My rooms".
- **Whose rooms is the API's question, not accommodation's.** The route reads the caller's link through `org` (it is the composition root) and hands accommodation a staff member; accommodation knows only "the tasks given to this staff member". A task given to someone else is not found, as if it were not there.
- **A housekeeper who is not linked, or whose staff member does not work at the venue, has no rooms** and is told to ask an owner to link them. Nothing is refused for it; there is simply nothing that is theirs.
- Who took a step is still the signed-in user (`completed_by`), as on the board.

*Considered:* a supervisor role of its own, between the attendant and the manager. The frontend has none: a manager supervises. One can be added when a hotel asks.

### What the third stage does not do

- A housekeeping supervisor who is not a manager (decision 17).
- Permissions per venue, or an approval by someone else before a cancellation.
- A staff member who is a manager managing other staff (decision 6 still holds).

## Alternatives considered

**Reading the `roles` array of the tenant access row.** It is a flat list per tenant. It cannot say "manager at this venue and staff at that one", which is the frontend's model and a common case in a group of venues.

**Declaring the permission on each route where it is registered.** It keeps the rule beside the code, but spreads "who may call what" over thirty-five files, and a forgotten declaration is silence. The table is one file and the boot check closes the gap.

**Using the frontend's template as the server's rule** (module slug, data category, action). A route does not belong to one screen module, so every route would need an arbitrary choice, and a role that opens one of two screens sharing a route would get both or neither.

**Filtering answers by data category.** A housekeeper's room list would come back with names blanked. Every serializer would need to know roles, and one forgotten field leaks. Keeping whole routes away from a role is cruder and cannot leak a field.

**Roles as rows a customer can edit.** Nobody has asked for it; every permission would then need to be safe in any combination; and the frontend's templates are code too.

## Consequences

**Positive:**
- The server refuses what the screens hide. A person who types an address or calls the API gets nothing the role does not hold.
- A till tablet's account can do a till's work and nothing else.
- One file answers "who may call this route".
- The frontend's access rules work unchanged on real grants.

**Negative:**
- Every authenticated request reads the caller's grants: one short transaction more.
- Every new route needs a line in the table, and every new screen a look at which roles need which permission. That is the point, and it is also work.
- The frontend's templates and the server's role list say related things in two places. Nothing checks them against each other but the browser run made for each piece.
- Two tables now say something about a user in a tenant: the access row (may enter) and the grants (may do). A user needs both.

**Neutral:**
- `TenantContext.roles` and the `roles` column stay where they are and are read by nothing (ADR 0010, amendment of 2026-12-14).

## Amendment, 2026-12-18: a role for a technician

Decision 2 said that a role's id is the frontend's, with one exception, `till-device`. There is now a second: **`maintenance`**, the role of a technician. The frontend has no such role; in its templates only whoever runs a venue opens Maintenance, and nobody is the person who repairs things.

`maintenance` holds `unit.open`, `tasks.mine` and `faults.report` (ADR 0028, "Faults"), sees operational data only, and works in the maintenance department. It opens the Tasks screen and nothing else. The web app has a template for it (`apps/web/src/core/access/roles.ts`), as it has for `till-device`.

`faults.report` is also held by the managers, the front office and housekeeping.

## Amendment, 2026-12-23: two permissions for lost and found

Lost and found (ADR 0024, "Lost and found") asks two permissions, both at the venue.

- **`found-items.report`** (operational data): say that something was found. Held by everyone who holds `faults.report`: the owner, the managers, the front office, housekeeping and maintenance. The answer says that the item is registered and names no stay.
- **`found-items.manage`** (guest-personal data): read the list, correct an item and end it. Held by the owner, the managers and the front office. It is guest data because an item names the stay that last left its room, and its ending can name who collected it. So housekeeping and maintenance, whose roles may see no guest data, cannot hold it, which `validateRoles` checks at import.

One permission covers reading and ending because nobody is meant to read the list who may not act on it: the person who finds a thing hands it in, and the person who answers the phone gives it back.

## Amendment, 2026-12-23: a permission for the minibar

**`minibar.record`** (operational data), asked at the venue: read the rooms leaving today and what the minibar offers, and record what was used (ADR 0025, "The minibar, from the housekeeper's phone"). Held by housekeeping, the front office, the managers and the owner; not by a technician. It exposes room numbers and item names, never a guest, a bill or an amount.

The hotel's list is `accommodation.setup`. An item's own tax class asks `ledger.manage` at the venue: the first use of that permission there. Only `owner` holds it, so an owner of one venue may choose for that venue, and a manager may not.
