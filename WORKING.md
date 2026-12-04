# Working on this project

This is the practical handbook for developing on the BI Platform. It's written for humans (you and your teammates), not for Claude Code. Read it in full before your first session, then skim it weekly.

CLAUDE.md is a sibling document meant for Claude Code to read. If you're looking for "rules about the code," you want that file. This one is about **how we work**.

---

## The short version

1. **Think in chat, build in Claude Code.** Architectural conversations happen in chat with Claude. Implementation happens in Claude Code against decisions you've already made.
2. **Write the prose before the code.** Domain model, ADRs, proposals - all prose first, code second.
3. **Small slices, understood fully.** A session that produces 3 files you can defend beats a session that produces 15 you skimmed.
4. **Every commit is an understood change.** If you can't describe it in one sentence, split it.
5. **When in doubt, ask.** Claude Code's willingness to keep going is a trap when you're uncertain.

The rest of this document expands on these.

---

## Which parts get the full process

Since December 2026 the full rhythm described below applies to the risky code only: the ledger, tax and fiscal logic, money arithmetic, tenant isolation, and every migration. Web screens, simple module data and demo data use a lighter version: a short proposal, tests for the behaviour that matters, and no ADR for choices that are cheap to reverse. The exact split is in `CLAUDE.md` under "Two working speeds". When in doubt, use the full process.

---

## The two-modes workflow

We use two distinct modes for working with Claude, and they have different purposes.

### Chat mode (this is for thinking)

Use the regular Claude chat (web or mobile app) for:

- Architectural discussions: "should this be a shared module or per-LOB?"
- Domain modeling: working out entities, fields, invariants
- Drafting ADRs and getting feedback on them
- Design tradeoffs: "if we go with approach X, what are the downsides?"
- Sanity-checking plans before you write code
- Reviewing completed code at a conceptual level

Chat is slower, more deliberate, and better at nuance. Use it when you're uncertain, when a decision feels structural, or when you need someone to push back on an idea.

### Claude Code mode (this is for building)

Use Claude Code for:

- Implementing a specific, well-scoped change
- Writing code against a design that's already settled
- Mechanical tasks: migrations, test scaffolding, refactoring
- Debugging a specific failure

Claude Code is fast and produces a lot of code. That's its strength and its hazard. Never use it for thinking - it will happily build the wrong thing beautifully.

### The handoff

A Claude Code session should start with context that came from chat. Typical flow:

1. Open a chat conversation. Discuss the task and settle the approach.
2. Ask chat to summarize the plan as a spec: "write me a session prompt for Claude Code that captures this."
3. Open Claude Code. Paste the spec. Add any relevant file paths or ADR references.
4. Let Claude Code propose a concrete file-by-file plan. Review it.
5. Approve. Implement. Review. Commit.
6. If mid-session you realize the design is wrong, **stop the session**. Go back to chat. Don't try to reason your way out in the editor.

---

## Before you write any code

Every session starts with the same five questions. Answer them out loud (or in writing) before touching Claude Code:

1. **What's the smallest slice that makes progress?** Not "build the invoice feature" but "add the Invoice entity's schema and one repository method."
2. **What does done look like?** Concrete: passing typecheck, passing the test I wrote, the new endpoint returning the expected JSON.
3. **Have we made this decision before?** Check `docs/adr/`. If yes, follow it. If there's tension, write a new ADR before coding.
4. **Does this touch the domain model?** If yes, update `docs/domain-model.md` first.
5. **What could go wrong, and what's my plan if it does?** Often "revert the commit" is the answer; that's fine, but have it explicit.

If any of these are unclear, go back to chat.

---

## The session rhythm

A good Claude Code session has a predictable shape. Deviating from it is usually a sign of drift.

**Phase 1 - Plan (5–10 minutes)**

Paste your context (spec from chat, relevant ADRs, file paths). Ask for a plan, not code. Review the plan carefully: does it cover the slice? Does it do more than needed? Does it make assumptions that should be clarified?

Don't approve a plan you don't understand. Asking Claude to explain the plan back is free.

**Phase 2 - Implement (30–90 minutes)**

Approve the plan. Let Claude write. Watch what it produces. If it deviates from the plan, stop and redirect.

Keep the diff reviewable. If a single tool call touches 15 files, that's too big - break the session into smaller chunks.

**Phase 3 - Review (10–15 minutes)**

Before accepting any change:

- Read every diff line. Every one.
- Does every file need to exist? Delete what doesn't earn its keep.
- Are names specific enough? Vague names compound into illegibility.
- Can I explain what this does? If not, ask Claude to explain, then verify the explanation.
- Does this match the domain model doc? The ADRs? CLAUDE.md?

**Phase 4 - Verify (2–5 minutes)**

```bash
pnpm typecheck
pnpm lint
pnpm test
```

Run them all. If anything fails, fix before committing.

**Phase 5 - Commit (2 minutes)**

One commit per conceptual change. Descriptive message. Follow Conventional Commits (CLAUDE.md has the scopes).

**Phase 6 - Update docs (2–5 minutes)**

If the change affects:
- Domain model → update `docs/domain-model.md`
- Architecture → update `docs/architecture.md` or add an ADR
- Current state in CLAUDE.md → update the "Current state" section
- Dev workflow → update this document

Don't skip this. Documentation drift is the thing that turns a healthy codebase into an unowned one.

---

## Working practices

### Small slices, vertical integration

Don't build horizontally ("all entities, then all repositories, then all services"). Build vertically: one entity end-to-end (schema → migration → repository → service → one test → one endpoint), then the next.

Benefits:
- Every commit leaves the app runnable.
- Your mental model stays grounded in working code.
- Bugs are caught against real behavior, not abstract structure.

### Write the prose first

For any non-trivial work, the order is:

1. Discuss in chat.
2. Update `docs/domain-model.md` with the change (if domain-relevant) or draft an ADR (if architectural).
3. Open Claude Code with the updated prose as context.
4. Implement.

The prose is where you think. The code is where you build. They're different phases.

### Write tests alongside, not after

We're not strict about TDD, but every service operation should have at least one test before it's considered done. "Done" means the test exists, passes, and covers the happy path plus at least one failure path.

Guidelines:

- Invariants should be tested as code, not just stated in comments. "Sum of debits = sum of credits" is a test you can write.
- Prefer fewer thorough tests over many shallow ones.
- Real database, not mocks. The Supabase CLI local stack is there for this reason.
- RLS isolation is tested per table: insert as tenant A, query as tenant B, assert empty. This is a security test, not optional.

### Commit discipline

- One conceptual change per commit.
- Every commit message is scoped: `feat(financial): ...`, `fix(core): ...`.
- Commit messages explain why, not what. The diff shows what.
- If a commit includes a doc update alongside code, say so in the body.
- Never `git commit --no-verify` to skip hooks. If hooks are wrong, fix them.

### Scope discipline

Claude Code will happily do more than you asked. Push back.

- "Just the schema, not the repository yet."
- "Don't add tests in this step; I want to review them separately."
- "Before you implement, list the files you'll create."

If Claude produces files you didn't ask for, revert them. Don't keep code you didn't request just because it looks plausible.

### The daily close-out

At the end of each working session:

1. Commit everything (nothing stays uncommitted overnight).
2. Push to a branch - never leave work only on your machine.
3. Leave a note in the PR description or a scratch file: what you did, what's next, anything blocking.
4. Run `pnpm typecheck && pnpm lint` one final time as a smoke test.

If you hit a blocker, open an issue. Don't carry blockers in your head.

---

## The "stuck" protocol

Sometimes a session goes sideways. The symptoms:

- You've been going back and forth with Claude for 30+ minutes on something that felt simple.
- The diff keeps growing.
- You've stopped reviewing carefully because there's too much.
- You're not sure what's already been changed.

Response:

1. **Stop the Claude Code session.** Don't try to fix it from inside.
2. **Check git status.** Know what's modified.
3. **Revert everything you haven't committed.** `git checkout -- .` or `git reset --hard HEAD`. Yes, you lose the work. That's the right call.
4. **Open a chat conversation.** Describe what you were trying to do and what went wrong.
5. **Get a clearer plan.** Often the session failed because the slice was too big or the design was wrong.
6. **Start a new Claude Code session** with the better plan.

The discipline of reverting and restarting is painful the first few times and saves you hours over the course of the project.

---

## Code review

For team reviews (when your colleague reviews your PR, or vice versa):

### What to look for

- **Does the PR match the ADR and domain model?** Drift is the #1 issue.
- **Can I explain every file in this PR?** If not, the author should walk me through it.
- **Are there files that could be deleted?** Unused exports, half-built abstractions.
- **Is the commit history clean?** One conceptual change per commit.
- **Are the tests meaningful?** Tests that assert trivialities don't earn their maintenance cost.
- **Do the names fit the domain language?** Do they match the domain-model.md vocabulary?
- **Does the PR include doc updates?** If the domain or architecture changed, did docs change too?

### What not to look for

- Style nits - Biome handles that.
- Personal preferences that don't affect correctness.
- Hypothetical future problems. Review against current concerns.

### Reviewing Claude-generated code

Code produced via Claude Code is no different from human-written code for review purposes: it's the author's responsibility to understand and defend every line. If the author can't explain a section, the PR isn't ready.

---

## Working with the domain model

The domain model document (`docs/domain-model.md`) is the source of truth for our financial core's concepts. Treat it like a spec.

### Editing the domain model

Before changing an entity's fields or invariants in code:

1. Edit `docs/domain-model.md` first on a branch.
2. Get feedback in chat if you're uncertain.
3. Implement the change in code matching the updated prose.
4. Commit the doc update and the code change together (or in closely related commits).

If you find yourself changing code without touching the doc, stop and ask: is the doc wrong, or is my change wrong? One of them is; find out which.

### Adding entities

When adding a new entity:

1. Add a section to `docs/domain-model.md` describing it, its fields, and its invariants.
2. Get review in chat.
3. Implement: migration, Drizzle schema, repository, service, test.
4. Update the "Entity overview" list at the top of the doc.

### When reality drifts

If you notice code does something the doc doesn't describe, or the doc says something the code doesn't do, one of them is wrong. Don't ignore the discrepancy - investigate the same day. If the doc is wrong, fix it. If the code is wrong, fix the code or update the doc to reflect reality.

---

## Working with ADRs

ADRs (`docs/adr/`) capture decisions that affect multiple modules or that we'd want to revisit if circumstances changed.

### When to write an ADR

- A choice that affects how multiple modules are structured.
- A tradeoff where the reasoning isn't obvious from the code.
- A decision you suspect might be questioned later.

### When NOT to write an ADR

- Small local decisions (variable names, one-off implementation choices).
- Things already covered by an existing ADR.
- Decisions you can undo cheaply.

### Process

1. Open an issue with the `adr` label using the ADR template.
2. Discuss in chat if helpful.
3. Draft the ADR on a branch: `docs/adr/NNNN-<kebab-slug>.md`.
4. Open a PR - the ADR is reviewed like any other change.
5. Once merged, the ADR is `Accepted`.

ADRs are not permanent. If circumstances change, write a new ADR that supersedes the old one; don't edit the old one's decision.

---

## Working with Claude (chat)

Your main collaborator for thinking is a Claude chat. Here's how to use it well.

### Starting a conversation

Give context upfront. The more the better. If you can link to or paste:

- The domain model section relevant to what you're working on
- The ADRs that touch this area
- The CLAUDE.md or architecture.md context
- The specific problem or decision

…the conversation will be meaningfully better than "what should I do about X?"

### During the conversation

- Push back when something feels off. Claude can be wrong.
- Ask for alternatives before accepting a recommendation. "What else could we do here?"
- Ask for the case against the proposed approach. "What would someone who disagrees with this say?"
- When a decision is made, ask for a spec or summary to use in Claude Code.

### When a conversation gets long

See section 2 below on managing context across conversations.

---

## Local environment checklist

Things that should be true on every dev machine:

- Node 22+ (`nvm use`)
- pnpm 9+ (`corepack enable` or `npm i -g pnpm`)
- Docker running (for Supabase CLI)
- `.env` populated from `.env.example` (with real local values)
- `pnpm install` has been run from the repo root
- `pnpm supabase:start` is running
- `pnpm db:migrate` has been run
- `pnpm dev` starts cleanly and `curl localhost:3000/health` returns OK

If any of those are broken, fix them before starting work. Don't work around them.

---

## Red flags to watch for

Patterns that indicate something's going wrong:

- **"Just this once" exceptions to the rules.** Every one is a future bug.
- **Uncommitted work overnight.** You'll lose track of what you did.
- **A commit message you can't summarize in one sentence.** Split it.
- **A Claude Code session where you stopped reading diffs.** Start over.
- **A PR that touches 20+ files.** Split it.
- **Fixing a bug by copying code from another module.** One of them should be abstracted - or the "fix" is wrong.
- **Working around a failing test instead of fixing it.** The test is trying to tell you something.
- **"We'll document this later."** You won't. Write it now.
- **A Claude chat conversation you've been in for an hour without resolving anything.** Start fresh with a cleaner prompt.

---

## Rituals worth doing

These cost little and pay back a lot:

- **Weekly codebase walkthrough.** Open the repo, navigate it as if you're new. What's confusing? What's hard to find? Spend 30 minutes making it better.
- **Monthly ADR review.** Read all ADRs. Are any superseded by reality? Update or supersede.
- **After each feature:** write one or two paragraphs in a FLOW.md or NOTES.md about what you built, what was tricky, and why you chose the approach you did. Future-you will thank you.
- **Before big sessions:** sketch the design on paper. Literally paper. Catches design errors that the editor would hide.
- **Every Friday (or end of each week):** make sure the `main` branch is green (CI passes). Don't start a weekend with broken main.

---

## If you're onboarding

If you're new to this codebase, here's the order:

1. Read `README.md` - get your environment running.
2. Read `docs/architecture.md` - understand the overall shape.
3. Read `docs/domain-model.md` at least twice.
4. Skim every ADR.
5. Read `CLAUDE.md`.
6. Read this file (which you just did).
7. Find a small, well-scoped first task. Pair-work it with someone who's been here longer.

Don't open Claude Code in anger. Do it with a plan.
