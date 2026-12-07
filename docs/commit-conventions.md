# Commit Message Guidelines

This repository uses [Conventional Commits](https://www.conventionalcommits.org/) enforced by [commitlint](https://commitlint.js.org/). Every commit message is checked by a Git hook - messages that don't conform will be rejected before the commit lands.

This document explains the rules, what we've customised, and how to write messages that pass.

---

## TL;DR

```
<type>(<scope>): <subject>

<optional body>

<optional footer>
```

- **type** - required, from a fixed list (see below)
- **scope** - required, from our allow-list (see below)
- **subject** - required, short description, any case, no trailing period
- **body** - optional, explains the *why*, any line length
- **footer** - optional, for issue refs and breaking changes

Example:

```
feat(financial): add double-entry posting engine
```

---

## The header

The first line of every commit. Format:

```
<type>(<scope>): <subject>
```

All three parts are required. Keep the whole line under ~72 characters so it displays cleanly in `git log --oneline` and in GitHub's UI.

### `type` - what kind of change

Pick one:

| Type | Use for |
|---|---|
| `feat` | A new user-facing feature |
| `fix` | A bug fix |
| `chore` | Tooling, config, maintenance - no production code behaviour change |
| `docs` | Documentation only |
| `refactor` | Code restructure that neither fixes a bug nor adds a feature |
| `perf` | Performance improvement |
| `test` | Adding or fixing tests |
| `build` | Build system, bundler, or external dependency changes |
| `ci` | CI/CD configuration |
| `style` | Formatting only - whitespace, semicolons, etc. No logic change |
| `revert` | Reverts a previous commit |

The type drives automated versioning: `feat` implies a minor bump, `fix` implies a patch bump, and a breaking change (see footer) implies a major bump.

### `scope` - what area of the codebase

This repo uses a **fixed allow-list**. You must pick one of these values - anything else will be rejected:

| Scope | Use for |
|---|---|
| `core` | Shared kernel - domain primitives, cross-cutting utilities |
| `db` | Shared database code (`packages/db`): clients, tenant transactions, migration runner |
| `financial` | The financial module (ledger, posting, accounting) |
| `financial-api` | The financial module's public interface package |
| `inventory` | The inventory module |
| `org` | The org module (`packages/org`): business units, module switches, later staff |
| `org-api` | The org module's public interface package |
| `catalog` | The catalog module (`packages/catalog`): article groups and articles |
| `api` | The Fastify API app (`apps/api`) |
| `docs` | Documentation, ADRs, READMEs |
| `infra` | Workspace config, Docker, Supabase config, environment setup |
| `deps` | Dependency bumps and lockfile changes |
| `release` | Release commits, version tags, changelogs |

A new module's scope is added here and to `commitlint.config.mjs` in the commit that creates its package. For anything else, propose the scope first - don't reach for a scope that doesn't fit.

### `subject` - the summary

- **Imperative mood.** Write as if completing the sentence *"If applied, this commit will ___"*. So `add parser` not `added parser` or `adds parser`.
- **No trailing period.**
- **Case is your choice.** We've disabled the `subject-case` rule, so `add parser`, `Add parser`, and `Add Parser` all pass. Pick something readable and be reasonably consistent.
- **Be specific.** `fix(api): correct 500 on /health when DB is down` beats `fix(api): bug fix`.

---

## The body

Optional. Separated from the header by **one blank line**.

Use the body to explain the **why**, not the **what** - the diff already shows what changed. Good things to put here:

- Motivation and context
- Trade-offs you considered
- Links to the ADR that covers this decision
- Side effects or follow-up work that's now unblocked

We've disabled the line-length rule for the body (`body-max-line-length: [0]`), so you can paste URLs, stack traces, or long reasoning without fighting the formatter. That said, wrapping prose around ~72 characters is still a kindness to anyone reading in a terminal.

Multiple paragraphs are fine - separate them with blank lines.

---

## The footer

Optional. Separated from the body by **one blank line**. Two main uses:

### Issue references

```
Closes #123
Fixes #456
Refs #789
```

`Closes` and `Fixes` auto-close the referenced issue when the commit lands on the default branch. `Refs` just links without closing.

### Breaking changes

Breaking changes **must** be flagged in the footer with the literal text `BREAKING CHANGE:`:

```
BREAKING CHANGE: the `config.apiUrl` option was renamed to `config.baseUrl`.
Update your environment files accordingly.
```

You can also signal a breaking change in the header with a `!` after the scope:

```
feat(api)!: rename config option
```

Either form triggers a major version bump in release tooling. Including both is the clearest signal.

---

## Full examples

A minimal commit:

```
chore(deps): bump fastify to 4.28.1
```

A feature with context:

```
feat(financial): add double-entry posting engine

Implements the core ledger posting routine as a Drizzle transaction.
Every entry is validated against the balanced-debit-credit invariant
before write; imbalance throws `LedgerImbalanceError` rather than
silently correcting.

Chose ledger-per-tenant over a shared table with tenant_id filtering
for isolation and index locality. See ADR-0007 for the analysis.

Closes #42
Refs ADR-0007
```

A breaking change:

```
refactor(core)!: replace Result<T, E> with native exceptions

The Result wrapper added friction without meaningful safety gains once
we standardised on domain error types. All call sites have been
migrated.

BREAKING CHANGE: functions that returned `Result<T, E>` now throw on
failure. Replace `result.isErr()` checks with try/catch blocks.
```

---

## How the check runs

Commit messages are validated by a Husky `commit-msg` hook running commitlint against `commitlint.config.js`. If your message fails, the commit is aborted and the error tells you which rule broke.

To check a message without committing:

```bash
echo "feat(api): add health endpoint" | pnpm commitlint
```

To amend a just-rejected message:

```bash
git commit --edit --file=.git/COMMIT_EDITMSG
```

---

## Common rejections

**"scope must be one of [...]"** - your scope isn't in the allow-list. Pick from the table above, or add a new one to `commitlint.config.js` in a separate PR.

**"type must be one of [...]"** - typo in the type, or you used something outside the standard list. See the type table.

**"subject may not be empty" / "type may not be empty"** - you're missing the `type(scope): ` prefix, or the subject after the colon is blank.

**"header must not be longer than 100 characters"** - shorten the subject. If you genuinely need more room, move detail into the body.

---

## Why we bother

Three payoffs, in order of how often they matter:

1. **Readable history.** `git log --oneline` becomes a changelog you can skim. `git log --grep="^fix(financial)"` gives you every bug fix in the financial module.
2. **Automated releases.** Release tooling reads the type to bump the version and generate `CHANGELOG.md` automatically. No manual version juggling.
3. **Blast-radius signalling.** Breaking changes are findable, scoped changes are filterable, and reviewers can prioritise by type.

The overhead is small once it's muscle memory. Stick to the format and the repo stays legible as it grows.