# Module: tasks

The prose model for the `tasks` module. Code implements this document; when they disagree, one is wrong. The decisions behind it are in ADR 0028.

`tasks` is a switchable module (ADR 0018): it is on or off per business unit. It depends on `org` (where, and who works there) and on nothing else.

**Status.** Written 2026-12-18, before the code. Built: request types (made by the seed, read by a route), tasks with their steps, what a task is about, a person's own tasks, and (the same day) faults and handover notes. What is not built is under "Deferred".

## Purpose

Someone at a venue needs something done by someone else: two towels to room 204, a cot before an arrival, the terrace swept. `tasks` holds that piece of work from the moment it is asked until it is done: what, for which department, by when, who took it, when it was finished.

It replaces the phone call. At a hotel that ran a reception system beside a separate staff-task tool, a guest's request was typed twice or phoned through. Here the receptionist says it once, on the room or the stay, and it is on the department's phones.

It is a capability, not a kind of business. A hotel uses it for requests to housekeeping; a restaurant can use it for its own work without any change. The module knows nothing about rooms, stays or tables. A task can still be *about* one of them: see "What a task is about".

## Entity overview

- **TaskTemplate** - a kind of request a venue gets often ("Extra towels"), with the department it goes to and how long it may take. The screens call it a request type.
- **Task** - one piece of work.
- **TaskLink** - one thing a task is about, owned by another module: a room, a stay.
- **HandoverNote** - what a department's next shift needs to know, written once and marked as read once.

`Task` and `HandoverNote` follow the frontend's records of the same names. Templates and links are not in the frontend.

## Decisions that shape the model (2026-12-18)

- **A task goes to a department, and optionally to a person.** A task nobody has is offered to everyone of its department; the first to start or finish it has it. This is what lets a receptionist ask without knowing who is on which floor.
- **A task copies its template.** Title, department, priority and due time are fixed on the task when it is made. Changing a template later changes no task.
- **The module does not know what a task is about.** A link names a module, a kind, an id and a label. Whether that room exists, and who may link a stay, is decided where the link is made, at the composition root (ADR 0028).
- **A person's department comes from their role, for now.** A staff record has no department yet. `apps/api` says which departments a role works in.
- **Done can be undone; cancelled cannot.** "Open again" is the frontend's. Cancelling, with a reason, is ours: without it a request made for the wrong room could only be marked as done.
- **Nothing is deleted.** A task that should not exist is cancelled.

---

## Department

A closed list, the same for every venue: `management`, `front-office`, `housekeeping`, `maintenance`, `sales`, `finance`, `security`, `service`, `kitchen`, `bar`. It is the union of the departments the frontend's applications list for a hotel, a restaurant and a cafe. A screen offers the ones its application has.

The list lives in `@bi/org-api` (`DEPARTMENTS`), because who works in which department is the organisation's matter and a staff record will carry one later. This module stores a department on a template and on a task and checks it against the list.

## TaskTemplate

**Purpose.** What reception picks from, so that a request is two taps and always goes to the right department.

**Fields.**

- `id`, `tenant_id`.
- `business_unit_id` - the venue. Create-only.
- `title` - stored trimmed, 1 to 80 characters.
- `department` - one of the list above.
- `priority` - `low`, `normal`, `high` or `urgent`.
- `due_in_minutes` - how long after it is asked the task is due: 1 to 10080 (a week).
- `sort_order` - a whole number from 0; lower comes first.
- `is_active`, `deactivated_at`, `metadata`, `created_at`, `updated_at`.

**Invariants.**

- A title is used once in a business unit, ignoring letter case and counting deactivated templates.

- A template that is deactivated is offered to nobody and makes no task (`TaskTemplateInactive`). The tasks made from it stay as they are.
- Nothing is deleted (ADR 0009).

**Operations.** A venue keeps its own list (2026-12-21; before that only the seed could make one).

- `createTaskTemplate` - a template without a `sortOrder` goes after the venue's last, counting deactivated ones, so a kind added on the screen is offered at the end and not before the others.
- `updateTaskTemplate(db, deps, { businessUnitId, id, fields })` - a partial change over `UpdatableTaskTemplateFields`: `title`, `department`, `priority`, `dueInMinutes`, `sortOrder` (ADR 0013). The venue is create-only. **It changes no task**: a task copied its words when it was made. A deactivated template is not changed (`CannotUpdateInactiveTaskTemplate`): reactivate it first. A title another template of the venue has is refused (`TaskTemplateTitleAlreadyExists`), also when that other one is deactivated. No fields given answers the template as it is.
- `deactivateTaskTemplate`, `reactivateTaskTemplate` - asked again they change nothing. An optional reason is recorded in `metadata.lifecycle_history` with the moment, from the injected clock.
- `listTaskTemplates(tx, businessUnitId, { includeInactive? })` - the active ones, by `sort_order`, then title; with `includeInactive`, all of them in the same order.

Every write needs an active business unit and takes the template's row, so two changes at once are applied one after the other.

## Task

**Purpose.** One piece of work, from asked to done.

**Fields.**

- `id`, `tenant_id`.
- `business_unit_id` - the venue.
- `title` - 1 to 80 characters, the frontend's bound.
- `detail` - anything more, in words: "2", "by the window". Optional, 1 to 200 characters. **It is shown to the whole department, so a guest's name does not belong in it.** The room is enough.
- `department`, `priority` (`low`, `normal`, `high`, `urgent`; the first three are the frontend's for a task, the fourth its for a work order).
- `source` - where the task comes from: `manual` (someone added it), `guest-request` (someone added it because a guest asked) or `maintenance` (a fault someone reported; see "A fault"). The frontend's other sources (`checklist`, `incident`, `handover`) join the list with their features.
- `template_id` - the template it was made from, if any.
- `status` - `open`, `in-progress`, `done`, `cancelled`.
- `due_at` - the moment it is due: when it was made, plus the minutes given. Whether a task is overdue is worked out when it is read and stored nowhere.
- `assignee_staff_member_id` - the staff member who has it, or nobody. A staff member is not a sign-in account.
- `started_at`.
- `completed_at`, `completed_by` - when it was finished, and the signed-in user who said so.
- `cancelled_at`, `cancelled_by`, `cancellation_reason` (1 to 200 characters).
- `client_request_id` - makes adding a task safe to repeat.
- `metadata.status_history` - one entry per change of status: the status, when, and which user.
- `created_by`, `created_at`, `updated_at`.

There is no `is_active`: a task has a status instead (a carve-out from ADR 0009, like Period and a housekeeping task).

**Statuses.**

| From | Step | To |
|---|---|---|
| (new) | add | `open` |
| `open` | start | `in-progress` |
| `open`, `in-progress` | complete | `done` |
| `done` | open again | `open` |
| `open`, `in-progress` | cancel, with a reason | `cancelled` |

- Opening a task again clears when it was started and finished. It keeps its assignee.
- `cancelled` is final. The database refuses any change to a cancelled task.
- A step that has nothing to do changes nothing and answers with the task as it is: starting a task in progress, completing a done one, cancelling a cancelled one (the first reason stays), opening again a task that is still to do.
- A step that cannot be taken is refused with `TaskStepNotAllowed`, naming the step and the task's status: starting or completing a cancelled task, starting a done one, cancelling a done one (open it again first), opening a cancelled one again, giving a finished or cancelled task to someone.

The whole table is one pure function, `stepOutcome(status, step)`.

**Invariants.**

- A task is finished exactly when it says when and by whom; the same for cancelled.
- An assignee is an active staff member assigned to the venue, checked when the task is given. The foreign key does not go through row-level security, so that check is also what keeps the assignee in the tenant.
- A task can be given to someone, or to nobody, only while it is `open` or `in-progress`.
- A `client_request_id` is used once in a business unit. A second request with it returns the task the first one made and does nothing else.
- Every write needs an active business unit.

**Who took a step** is the signed-in user. The assignee is a staff member, a name on the list, as in housekeeping.

**Locks.** Every step locks the task's row, so two phones acting on one task act in turn. Two people who start one untaken task at the same moment: the first gets it, the second is told it is not theirs. Checked by removing the lock: the test of that race then failed three runs in four, with both people told the task was theirs.

**Two copies of one request that race** make one task: the second insert is refused by the unique index on the request id, and the service looks again and answers with the first one's task.

## A fault

Something is broken: a lamp in room 204, the lift, a tap. **A fault is a task for the maintenance department whose source is `maintenance`.** It is not a record of its own (ADR 0028, "Faults").

- Anyone on the floor may report one: a housekeeper from the room she is cleaning, the reception from a room, a technician who sees something, a manager. Reporting asks its own permission, `faults.report`, so that a housekeeper can report a fault without being able to add or cancel any task.
- A fault has a title (what is wrong), an optional detail, a priority, and may be about a room.
- **It is due by its priority**: urgent in 4 hours, high in 24, normal in 3 days, low in 7 (`FAULT_DUE_IN_MINUTES`). These are the frontend's times for a work order, and placeholders until a hotel says its own.
- It is offered to the maintenance department and taken by whoever starts it, like every task. A technician finds it on their own list of tasks.
- Everything else of a task holds: the steps, giving it to someone, cancelling it with a reason.

The frontend's Maintenance screen calls a fault a work order. Of the frontend's work order a fault has no number, no "waiting for parts", no piece of equipment and no cost: those belong to a `maintenance` module that does not exist yet, which will keep equipment, service plans and parts and attach them to these same tasks.

**A fault does nothing to a room.** Taking a room out of order because of a fault, and returning it when the fault is done, are the reception's own steps on the room (`docs/modules/accommodation.md`); the screens put the two side by side.

`reportFault(db, deps, { businessUnitId, clientRequestId, title, detail?, priority, links? })` is `createTask` with those rules. `listTasks` takes `source`, for the list of a venue's faults.

## HandoverNote

**Purpose.** What the shift that is ending tells the one that takes over: the guest in 204 is waiting for a taxi at six, the card terminal was restarted twice, the linen delivery did not come. It replaces the paper logbook at the desk and the note left on the trolley.

A handover note is not a task. Nothing is to be done with it but to read it; a note that needs something done is followed by a task.

**Fields.**

- `id`, `tenant_id`.
- `business_unit_id` - the venue. Create-only, like everything but the two fields that say it was read.
- `department` - whose handover it is: one of the departments. **A note belongs to a department**, and that decides who reads it (below).
- `shift` - the shift that is ending, as the screen names it ("Morning", "Evening"). A label: stored trimmed, 1 to 40 characters, and not checked against a list, because each application names its own shifts and they are words on a screen, not something a rule depends on.
- `text` - stored trimmed, 1 to 800 characters (the frontend's bound). Free text. The column is `body`.
- `written_at` - by the server's clock - and `written_by`, the signed-in user.
- `acknowledged_at`, `acknowledged_by` - when it was marked as read and by which signed-in user. Both or neither.
- `client_request_id` - makes writing a note safe to repeat.
- `created_at`.

No `is_active` and no `updated_at`: a note is never deactivated, and the one change it ever sees is being marked as read, which has its own moment.

**Invariants.**

- **A note is never changed and never deleted.** The application may insert a note and write the two fields that say it was read, nothing else. A wrong note is answered by another note.
- **It is marked as read once, by one person.** The frontend's rule: the note then says who read it. Marking a note that is already read changes nothing and answers the note as it is, so two people who press at once get one reader. The database refuses a second change to the two fields for anyone.
- A client request id is used once in a business unit.

**Who reads what.** A reader has a **reach**: every department of the venue, or a list of departments.

- Someone who runs the venue reads every department's notes, writes a note for any department, and may mark any as read.
- Everyone else reads the notes of the departments they work in, writes a note for one of those, and may mark those as read. A note of another department is not found to them.

The reason is the text. A receptionist's note will name guests ("Mr Horvat in 204 pays tomorrow"), and a housekeeper must not read one. The module does not know roles: the caller says the reach, as it says the departments for "A person's own tasks".

Anyone who may read a note may mark it as read, the person who wrote it included. The frontend's rule, kept: a desk that shares one sign-in could otherwise never clear a note.

**Operations.**

- `writeHandoverNote(db, deps, { businessUnitId, clientRequestId, department, shift, text })`: an active business unit; the shift and the text within their lengths. Safe to repeat: a `clientRequestId` the venue has seen returns the note it made, with `repeated: true`. Whether the writer may write for that department is the caller's question, asked before this runs.
- `acknowledgeHandoverNote(db, deps, { businessUnitId, noteId, reach })`: locks the note's row. Out of the reader's reach, or of another venue: `HandoverNoteNotFound`. Already read: the note as it is. Otherwise the reader and the moment are written.
- `listHandoverNotes(tx, deps, businessUnitId, { reach })`: within the reach, every note not read yet, whatever its age, and those written in the last seven days; the newest first. Not paged.

**The text is personal data when it names someone.** It is never logged, and an error never repeats it.

## A person's own tasks

Someone who does the work, and does not manage it, sees:

- the tasks given to the staff member they are linked to: those still to do, and those they finished today by the venue's own date;
- the tasks of their departments that are still to do and that nobody has.

They may start and complete those, and nothing else. **Starting or completing a task nobody has makes it theirs.** A task that is someone else's, or of another department, is not found to them: so is one a colleague took a moment earlier.

Which staff member a signed-in user is, and which departments their role works in, the caller says: this module does not know users or roles. A user who is not linked to a staff member, or whose staff member does not work at the venue, has no tasks and can take no step.

Of what a task is about, this view shows only what the composition root allows a person doing the work to see: a room, never a stay.

## What a task is about

A task may be about things that other modules own. Each is a **link**: the module's key, a kind (`room`, `reservation`), the thing's id, and a short label to show (`204`, `R-00042`). The label is a fact of the thing, never a sentence: the words around it are the screen's.

- A link is written with its task and never changed. The application may insert links and read them, nothing else.
- A task has at most one link of a kind.
- There is no foreign key: the module does not depend on the modules it links to. This is how a ledger entry names the document of a module (ADR 0022).
- The module checks a link's shape and nothing else. That the thing exists, is in this venue, and may be linked by the caller is checked by whoever makes the link (ADR 0028).

`listTasks` can be asked for every task about one thing: a stay's requests, a room's tasks.

**Rules that follow from there being no foreign key:** a link outlives what it names (a room deactivated later is still named by its old tasks), and a guest who moves to another room leaves their requests naming the room they were made for.

## Reads

- `listTasks(tx, deps, businessUnitId, { about? })` - without `about`: every task still to do, and those finished or cancelled in the last seven days. With `about`: every task linked to that thing, whatever its age. Tasks still to do come first, the soonest due on top; then the rest, the newest first. Not paged: both lists are bounded by what they are.
- `findTaskDetails` - one task.
- `readMyTasks` - see "A person's own tasks".

Each task comes with its links and its assignee's name.

## HTTP

Under `/v1/business-units/:unitId/tasks/`, behind the module guard for `tasks`.

| Route | Asks |
|---|---|
| `GET templates`, `GET templates?includeInactive=true` | `tasks.read` |
| `POST templates` `{ title, department, priority, dueInMinutes, sortOrder? }` | `tasks.setup` |
| `PATCH templates/:id` (any of the same fields) | `tasks.setup` |
| `POST templates/:id/deactivate`, `/reactivate` `{ reason? }` | `tasks.setup` |
| `GET tasks`, `GET tasks?aboutKind=&aboutId=`, `GET tasks?source=` | `tasks.read` |
| `GET tasks/:id` | `tasks.read` |
| `POST tasks` | `tasks.write` |
| `POST faults` | `faults.report` |
| `POST tasks/:id/assign` `{ staffMemberId \| null }` | `tasks.write` |
| `POST tasks/:id/start`, `/complete`, `/reopen` | `tasks.write` |
| `POST tasks/:id/cancel` `{ reason }` | `tasks.write` |
| `GET mine` | `tasks.mine` |
| `POST mine/:id/start`, `/complete` | `tasks.mine` |
| `GET handover` | `handover.use` |
| `POST handover` `{ clientRequestId, shift, text, department? }` | `handover.use` |
| `POST handover/:id/acknowledge` | `handover.use` |

`POST tasks` takes `clientRequestId`, then either `templateId` or all of `title`, `department`, `priority` and `dueInMinutes`; optionally `detail`, `assigneeStaffMemberId` and `about` (a list of `{ kind, id }`). 201 for a new task, 200 for a repeat.

The template routes: `POST` answers 201 with the template; `PATCH` with an empty body answers it as it is; both bodies are strict and the title is trimmed. 409 `TaskTemplateTitleAlreadyExists` and `CannotUpdateInactiveTaskTemplate`; 404 `task_template_not_found`, also for a template of another venue.

`POST faults` takes `clientRequestId`, `title`, `priority`, optionally `detail` and `about` (a room only). 201 for a new fault, 200 for a repeat. It answers with the task as a person doing the work sees it.

`about` is resolved by `apps/api` (ADR 0028). Today two kinds exist, both a hotel's: `room` and `reservation`. A task about a reservation is a `guest-request`.

Status codes, after the guard's own: 400 for a malformed body, query or id, `invalid_task_content` for a body that is neither a template alone nor a task said in full, and `DuplicateAboutKind` for two things of one kind; 404 `task_not_found`, `task_template_not_found`, `about_not_found`; 403 `not_permitted` for a link the caller may not make and `module_not_enabled` when the module that owns the linked thing is off for the venue; 409 `TaskStepNotAllowed`, `StaffMemberNotAtVenue`, `TaskTemplateInactive`, `ReservationNotCurrent` (the stay is over, cancelled or never came), `ReservationNotInRoom`, and `not_linked_to_staff` for a step by a user with no staff member.

A task's links in an answer are the ones the reader may see: a stay only for someone who may read reservations, and never on `mine`.

**The three handover routes ask one permission and are cut by the caller's reach**, which `apps/api` works out (`handoverReach` in `apps/api/src/access.ts`): every department for a caller who also holds `handover.all` at the venue, otherwise the departments of the roles they hold there. `GET handover` answers `{ departments, notes }`: the departments the caller may write for (`"all"` or a list), and the notes within reach, each with the names of who wrote it and who read it (from `org`'s user profiles; `null` for the seed). `POST handover` may leave `department` out when the caller works in exactly one; 400 `department_required` otherwise, 409 `no_department` for a caller who works in none and does not read the whole venue, and 403 `not_permitted` (naming `handover.all`) for a department that is not the caller's. 201 for a new note, 200 for a repeat. `acknowledge` answers the note, 200 whether this call marked it or it was read already; 404 `handover_note_not_found` for a note out of reach.

## Permissions

All but the last expose operational data (ADR 0026).

- `tasks.read` - every task and template of the venue.
- `tasks.write` - add, give, start, finish, open again, cancel.
- `tasks.setup` - change the venue's list of templates: add one, change one, deactivate and reactivate one.
- `tasks.mine` - a person's own tasks, as above.
- `faults.report` - report a fault.
- `handover.use` - read the handover notes of one's own departments, write one, mark one as read.
- `handover.all` - the same for every department of the venue. It exposes guests' personal data, because the reception's notes are among them and name guests. No route asks it by itself: it widens what `handover.use` reaches.

The owner, the managers and the front office hold `tasks.read`, `tasks.write`, `tasks.mine` and `faults.report`. **Only the owner and the managers hold `tasks.setup`** (decided with the user, 2026-12-21): the reception picks from the list and does not change it. Housekeeping holds `tasks.mine` and `faults.report`, and so does `maintenance`, the role of a technician. That role is not one of the frontend's (ADR 0026, amendment of 2026-12-18).

Everyone with a screen for tasks holds `handover.use`: the front office, housekeeping, maintenance, the managers and the owner. Only the managers and the owner hold `handover.all`. So a receptionist reads the front office's notes and nobody else's, and a housekeeper never reads the reception's.

A user's departments, for `mine`, are those of the roles they hold at the venue (`departmentsAtUnit` in `apps/api/src/access.ts`): `housekeeping` works in housekeeping, `front-office` in the front office, `maintenance` in maintenance. A manager's role works in none: a manager reads every task and takes one by being given it.

## The demo data

`pnpm db:seed:organization` gives Hotel Dunav eleven kinds of request (each only if none of that title is there) and, while none of its own sample requests is still to do, a handful around now: for guests in the house, for an arrival of today, one for the reception, and two faults. Sample requests of an earlier day that nobody did are cancelled first. With the staff PIN set it also makes a technician, "Stjepan (demo)", whose sign-in is the seed's `+maintenance` account. Each of the two sample faults is reported again whenever the seed's own fault of that title is no longer to do. It also leaves handover notes, dated just before the last change of shift at the hotel (06:00, 14:00 and 22:00 by its own clock, placeholders): one of the front office's that was read when the shift began, and for the front office and for housekeeping a note to read whenever none of the seed's own is waiting in that department, each time the next of a few texts. So a database seeded from zero has three, and a run after someone has read the front office's note leaves it a new one. A note cannot be taken back, so the seed's unread notes of an earlier day are marked as read first. **The kinds of request and their times are placeholders.**

## Deferred

- For templates: the order of the list set on a screen (a new one goes last, and `sortOrder` can be sent); copying a list to another venue; a quantity or a default person per template; titles in more than one language.
- A department on the staff record, in place of the role's.
- A notification that reaches a locked phone or a closed app. (The web app's bell tells whoever has the app open, with a sound: `apps/web/README.md`. It is the web app's, made from what this module's routes already answer; nothing here was added for it.)
- Tasks that repeat; photos; comments.
- Overdue tasks among the group's exceptions.
- Telling the guest that their request is done.
- A fault put on hold while a part is awaited; a work order's number; equipment, service plans and costs (a `maintenance` module).
- Tasks made by a checklist, an incident or a handover note; tasks made by a guest directly.
- A handover note that names a room or a stay and opens it; a note read by each person of the next shift and not by one; a note for more than one department.
- A restaurant's and a cafe's Tasks screen: the module would serve them as it is, and nobody has looked at it there.
