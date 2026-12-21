# ADR 0028: Tasks, and how a task names what it is about

**Status:** Accepted
**Date:** 2026-12-18

## Context

The hotel part of the system is measured against what a large hotel runs today: a reception system, a separate tool that gives tasks to cleaners and technicians, and a restaurant till. A guest's request (towels, a cot, a fault) is typed into the first and typed again into the second, or phoned through. The user wants it said once: reception enters it on the room or the stay, and it reaches the people who do it.

The frontend has a shared Tasks module (tasks by department, with an assignee, a due time and a priority) and a shared Maintenance module (work orders). Both are shared: every application has them, configured by its pack. Neither knows about rooms, except that Maintenance can be configured with a "room link".

So a piece of work belongs to a horizontal capability (tasks, later maintenance) and is *about* something a vertical module owns (a room or a stay of `accommodation`, later a table of `table-service`). The module rules (ADR 0018) allow a foreign key only from a module to one it depends on. Two shapes fit:

1. `accommodation` depends on `tasks`, keeps its own table of a stay's requests, and asks `tasks` to make the task in its own transaction. This is how `accommodation` uses the till (ADR 0025).
2. Neither depends on the other. A task carries a reference that names the other module's thing without a foreign key, and the composition root checks the reference when it is made.

## Decision

### 1. `tasks` is a capability module that depends only on `org`

A switchable module, `{ key: 'tasks', dependsOn: ['org'] }`. It is named for what a venue can do with it, not for hotels. Its prose model is `docs/modules/tasks.md`.

### 2. A task names what it is about by module, kind and id, with no foreign key

A link is `(module_key, kind, ref_id, label)`. It is written with its task and never changed. The `tasks` module checks its shape only.

This is the second shape above. It was chosen over the first because:

- with the first, a hotel could not have `accommodation` on without `tasks` on, the way it cannot have it without the till. A hotel needs the till to issue an invoice; it does not need tasks to let rooms;
- maintenance will need the same link to a room, and a restaurant's tasks the same link to a table. The first shape is a table and a dependency in every vertical module, once per horizontal one. The second is one mechanism;
- the precedent exists: a ledger entry names a module's document by `source_module` and `source_id` (ADR 0022), and a receipt names another module's document the same way.

What is given up: the database does not hold a link to an existing room. A link can outlive what it names, and nothing follows a guest who moves rooms. Both are stated in the module's doc.

### 3. The composition root resolves a link

`apps/api` is the only place that may know two modules that do not depend on each other. It holds a small table of the kinds a task can be about (`http/lib/task-subjects.ts`). For each kind it says:

- which module owns it, and that module must be switched on for the venue;
- which permission, beyond the task's own, the caller needs to link it;
- how to find the thing and its label, through the owning module's exported reads;
- whether a task about it was asked by a guest;
- whether a person doing the work may see the link.

Today: `room` (an active room of the venue; label, its number; shown to the person doing the work) and `reservation` (booked, confirmed or in house; needs `reception.read`; label, its number; a guest's request; not shown to the person doing the work). When both are given the reservation must hold that room.

A request body names a kind and an id, never a module key. A kind that is not in the table is refused.

This is the same arrangement as the owner's overview and the group's exceptions, which read several modules and belong to none. Here the root also decides before a write, so the rule is narrow: **the root checks and labels a link; it writes nothing itself.** Only `tasks` writes.

### 4. A task goes to a department; a person takes it

A task has a department and may have an assignee. An unassigned task is offered to everyone of the department, and whoever starts or finishes it first has it. Reception does not choose a person, because reception does not know who is where.

### 5. Departments are a closed list in `@bi/org-api`, and a role says which a user works in

Who works in which department is the organisation's matter, so the list (`DEPARTMENTS`) is in `@bi/org-api`, where a staff record will read it when it gains a department. Until then a user's departments follow from their role: the role list in `apps/api` names them (`housekeeping` works in housekeeping, `front-office` in the front office). The `tasks` module is told a person's departments by its caller and knows neither users nor roles.

This is a first version, decided with the user for the first demonstration. It is replaced, not kept beside, when staff records carry a department.

### 6. Who sees what

Three permissions, all operational data (ADR 0026): `tasks.read`, `tasks.write`, `tasks.mine`. A person who only does the work (`tasks.mine`) sees the tasks given to them and their departments' untaken ones, with the room and without the stay.

This is narrower than the frontend, where everyone who has Tasks sees every task of the venue. It follows ADR 0026: a room attendant sees nothing that leads to a guest.

A task's `detail` is free text and is shown to the department. Nothing stops a receptionist from typing a name into it; the form says not to.

### 7. Four things on the screens are not the frontend's

Decided with the user: "Add request" on a room and on a reservation, a "Requests" section on a reservation, giving a task to someone ("Assign"), and cancelling a task with a reason.

## Consequences

- A second horizontal module (maintenance) can link to rooms by adding a line to the table of kinds, with no change to `accommodation`.
- A guest-facing request (a code in the room) can make the same task: the root resolves the room, finds the stay in it, and calls the same service.
- Nothing notifies anybody yet. A phone that has the screen open sees a new task within ten seconds, because the screen reads again. That is no better than a reception system's on-screen broadcast, and it is the next thing to decide. (Since 2026-12-21 the web app has a bell that tells whoever has the app open, with a count, a sound and a small notice; it reads what these routes already answer and stores nothing. Reaching a locked phone is still to decide.)
- The hotel's preset gains `tasks`. A hotel created before does not gain it by itself.
- Request types have no screen: a venue's list is made by the seed until one is built. (Since 2026-12-21 a venue keeps its own list on a tab of Tasks, for whoever runs it; changing the list asks a permission of its own, `tasks.setup`. See docs/modules/tasks.md, "TaskTemplate".)

## Faults (amendment, 2026-12-18)

The second piece of the same work: a housekeeper reports a broken lamp and the technician has it on a phone.

The frontend has a shared Maintenance module whose record is a work order: a number, a kind (fault or preventive), four priorities, a status that includes "waiting for parts", a piece of equipment from a register, a cost. Two ways to build it were weighed.

**Decided: a fault is a task.** For the first version, trimmed to faults, a work order needs nothing that a task for the maintenance department does not already have: the department's list, taking it by starting it, the room it is about, the steps, the technician's own list. So no new module. `tasks` gains a fourth priority (`urgent`, for any task), the source `maintenance`, and `reportFault`, which is `createTask` with a due time set by the priority.

A `maintenance` module is built when it has records of its own to keep: the equipment register, service plans, parts and costs. It will depend on `tasks` and attach its records to the same tasks, as a work order's extras. The frontend expects this shape: its Task already has a source called `maintenance`.

What is given up until then: a work order has no number of its own, cannot wait for a part (it is open, in progress or done), names no equipment and has no cost.

**Reporting a fault is its own permission**, `faults.report`. The people who find faults are the ones who do not manage tasks: a housekeeper must be able to say that a lamp is broken without being able to add or cancel any task.

**A technician is a role, `maintenance`**: their own tasks and the maintenance department's untaken ones, and reporting a fault. See the amendment to ADR 0026.

**A fault does nothing to a room.** The user's picture includes a broken room going out of order. That stays the reception's step, taken on the room, with the fault as the reason: nothing in `tasks` knows what a room is, and a room that cannot be sold is a decision, not a consequence. The fault's screen links to the room; the room's screen lists its faults.

## Handover notes (amendment, 2026-12-18)

The third piece: what the shift that is ending tells the next one. The frontend has it as a tab of Tasks: a note with the shift, the text, who wrote it and when, and "Mark as read", after which the note says who read it. The reception systems this is measured against have a log book or nothing; the staff-task tool has none.

**Decided: a handover note is a record of the `tasks` module, and not a task.** It lives where the frontend shows it and is read by the same people, by department. It has no steps and nothing is due: it is written once and marked as read once. So it gets a small table of its own, insert-only but for the two fields that say it was read, which the database lets be written once.

**A note belongs to a department, which the frontend's does not** (decided with the user). The frontend shows every note of a venue to everyone who has Tasks. Here that would put the reception's notes, which name guests, in front of housekeeping, whose role may see no guest data (ADR 0026). So the front office, housekeeping and maintenance each read, write and acknowledge their own department's notes, and whoever runs the venue reads all of them. The cost: a manager who writes a note chooses the department.

**Two permissions, one of them asked by no route.** `handover.use` (operational data) is what the three routes ask. `handover.all` (guests' personal data) widens what a caller reaches, and is looked up by the handler, the way a task's stay is shown only to a caller who also holds `reception.read`. The alternative, a second set of routes for those who read everything, would have doubled the routes and the screen's code for no gain. A role that may see no guest data cannot hold `handover.all`: the check that runs when the roles load refuses it.

**Read by one person, as the frontend has it** (decided with the user, as a first version). Whether a note should be read by each person of the next shift is a question for a hotel; the head of reception is asked on 2026-12-21. Anyone who may read a note may mark it, the writer included, because a desk that shares one sign-in could otherwise never clear one.

**Not the frontend's, on the Front desk** (decided with the user): a line that says how many of the front office's notes are not read yet and opens them, because the Front desk is where a receptionist starts a shift and Tasks is a click away from where they look.

Left out: a note that names a room or a stay (the next thing worth having, with the links a task already has), and turning a note into a task.
