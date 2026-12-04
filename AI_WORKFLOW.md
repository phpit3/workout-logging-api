# AI_WORKFLOW.md

> **Living document.** Updated throughout the work, never rewritten from memory at the end.
> Claude Code: after **each phase**, append an entry to the "Phase log" (section 4) using the exact template. If an AI mistake or a rejected AI suggestion happens **while working**, record it in section 5 / section 6 at that moment.

## 1. AI tools used

| Tool          | Purpose                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Claude (chat) | Read the assignment, ask questions, finalize system design, build the estimate, draft `docs/ESTIMATE.md` and `docs/DESIGN.md` |
| Claude Code   | Build the roadmap, plan each phase, write code + tests, debug, review diffs, write documentation                              |

## 2. Prompting strategy

1. **Give the AI enough context before coding.** `docs/DESIGN.md` (finalized design), and `CLAUDE.md` (rules) are the shared context. Every phase builds on these two files.
2. **Discuss the design before writing code.** Phase 0 is dedicated to the AI asking questions and proposing defaults; the engineer decides each one (17 questions, with assumptions a–j finalized in `docs/DESIGN.md`).
3. **Split work into phases, each with a fixed loop:** plan → code with tests → run → review diff → fix → commit → log. Never ask the AI to "build the whole project" in one prompt.
4. **The rules file (`CLAUDE.md`)** holds: stack, conventions, module structure, commit rules (conventional commits, small commits), test rules, and the rules for updating `AI_WORKFLOW.md`.
5. **The engineer always reviews the diff before committing**, runs the tests for real, and does not accept output just because it "looks right".
6. **Use measurements to verify the AI**, not guesses: query performance via `EXPLAIN ANALYZE`, calculation logic via hand-computed test cases.

## 3. Design decisions made by the engineer (Phase 0)

Recorded to show direction of the AI, not just acceptance of defaults:

- Chose **one row per set**, with `workout_entries` / `workout_sets` as separate tables.
- Chose `pg_trgm` GIN for partial matching; `exercise` is its own table to map muscle groups.
- Units are **data in the `units` table** (`code`, `factor_to_kg`), not code/enums: adding a new unit (e.g. stone) only needs an `INSERT`, and the conversion logic is shared. This was the engineer's addition after reviewing the first design (the AI's initial proposal was a `UnitRegistry` in code, which missed the "minimal code changes" requirement at the data-driven level). Consequences recorded in the design: TTL cache, never editing the factor of a unit that has data.
- PRs compared in kg, returned in the requested unit (default: original unit); tie-break takes the **most recent** set.
- PR compare takes **two explicit ranges**, to cover cases like 2 months, 3 weeks, etc.
- Precision: original `weight` is `NUMERIC(10,2)`; converted `weight_kg` is `NUMERIC(10,3)`, rounded to 3 decimals.
- Timezone: store UTC, filter endpoints accept an IANA `timezone`.
- Concurrency: allow duplicates + `Idempotency-Key` + a transaction for atomic bulk.
- Bulk limit of 50 entries × 50 sets; custom error format; empty results return `200`.
- Separate endpoints for bulk (`POST /workouts/bulk`) and single (`POST /workouts`) sharing one service, because the assignment treats bulk as its own feature. The AI's first design merged both into one array-accepting endpoint.
- Considered Redis: cache PRs only (version-key invalidation after commit), not history/units, with idempotency kept in PostgreSQL; implemented after benchmarking and enabled by default only if the numbers prove it helps.

## 4. Phase log

> Template for each phase (copy for a new phase):

```markdown
### Phase N — <phase name>

- **Date / actual time:** <x>h (estimate: <y>h)
- **Main prompt / how the work was delegated:** <summary>
- **What the AI did well:** <...>
- **My review and changes:** <which diffs were changed, and why>
- **AI mistakes / gaps:** <link to section 5 if any> or "none"
- **Rejected AI suggestions:** <link to section 6 if any> or "none"
- **Commit(s):** <hash — message>
```

### Phase 0 — Design and estimate

- **Actual time:** _(fill in)_ (estimate: 1.5h)
- **Main prompt / how the work was delegated:** Gave Claude the assignment PDF and asked it to work together to settle the estimate and system design before any code. Answered 17 questions one by one, then approved the default assumptions.
- **What the AI did well:** Summarized the assignment, pointed out easy-to-miss issues (partial match vs. index, concurrent writes, DST, rounding error when converting units), proposed the schema + estimate.
- **My review and changes:** Settled each decision listed in section 3.
- **AI mistakes / gaps:** _(fill in if any)_
- **Rejected AI suggestions:** _(fill in if any)_
- **Commit(s):** `docs: add ESTIMATE.md`, `docs: add DESIGN.md, CLAUDE.md and AI_WORKFLOW.md`

<!-- Claude Code: append Phase 1, 2, ... below this line -->

## 5. Examples of wrong / suboptimal AI output and how they were fixed

> **Assignment requirement: at least 2 examples.** Record them as soon as they happen. Each entry has: context → what the AI got wrong → how it was found → how it was fixed.
> Places where AI mistakes tend to show up (hints): SQL that doesn't use an index, timezone/DST, idempotency race conditions, rounding/float, tests that only assert the "happy path".

```markdown
### Mistake #N — <short title>

- **Phase:** <N>
- **What the AI did:** <...>
- **Problem:** <...>
- **How it was found:** <failing test / EXPLAIN ANALYZE / code reading / ...>
- **How it was fixed:** <...>
- **Commit:** <hash>
```

### Mistake #1 — AI proposed Joi for env validation, redundant given the chosen stack

- **Phase:** 0 (design, before any code)
- **What the AI did:** In the first design (now `docs/DESIGN.md`) and `CLAUDE.md`, the AI chose `@nestjs/config` + Joi to validate environment variables, mostly out of habit (Joi is the first example in the `@nestjs/config` docs and is common in NestJS projects).
- **Problem:** The project already uses `class-validator` for DTOs. Adding Joi adds a dependency and two different validation styles (Joi schema for env, decorators for DTOs) with no matching benefit at this scope. The AI did not consider the project's own context.
- **How it was found:** The engineer read the design and asked why Joi was used when NestJS already ships with validation tooling.
- **How it was fixed:** Dropped Joi; env is validated with the `validate` option of `@nestjs/config` using class-validator. Added a "no Joi/Zod" rule to `CLAUDE.md` so Claude Code doesn't add it back. Implementation caveat: `process.env` values are always strings, so numeric and boolean variables need `@Type`/`@Transform`.
- **Commit:** no Joi code was ever written; fixed in the design docs before the first commit (`docs: add DESIGN.md, CLAUDE.md and AI_WORKFLOW.md`).

### Mistake #2 — AI designed unit conversion hardcoded in code, missing "minimal code changes"

- **Phase:** 0 (design, before any code)
- **What the AI did:** Proposed a `UnitRegistry`/`UnitConverter` in code (a map of `unit → factor to kg`), treating "adding stone = adding one line" as enough for the requirement "adding a new unit type should require minimal code changes".
- **Problem:** Adding a unit still required a code change and a redeploy. The engineer's intent was a fully data-driven unit: adding a unit only needs adding data. The AI's version also didn't mention the consequences of storing factors (changing a factor later would make already-stored `weight_kg` inconsistent).
- **How it was found:** The engineer reviewed the design and pointed out it lacked "minimal code changes" at the data level.
- **How it was fixed:** Moved to a `units` table (`code`, `factor_to_kg`, `is_active`) with a `UnitService` reading from the DB with a TTL cache; added a rule never to edit `factor_to_kg` of a unit with data (only `is_active = false`); added an e2e test that `INSERT`s a `stone` unit and then logs/reads a workout with no code change. Updated `docs/DESIGN.md` and `CLAUDE.md` (hardcoding units/factors is forbidden).
- **Commit:** no `UnitRegistry` code was ever written; fixed in the design docs before the first commit.

### Mistake #3 — AI merged single and bulk logging into one endpoint

- **Phase:** 0 (design, before any code)
- **What the AI did:** Designed a single endpoint `POST /users/:userId/workouts` accepting an `entries` array, treating logging one exercise as an array of one.
- **Problem:** The assignment treats "bulk logging" as its own feature; merging them hides the feature in the API, and makes the single-exercise contract awkward (clients must wrap an array for the simplest case).
- **How it was found:** The engineer asked for a dedicated bulk logging API while reviewing the design.
- **How it was fixed:** Split into `POST /workouts` (single, flat body) and `POST /workouts/bulk` (`{ entries: [...] }`, atomic), sharing one service, validation, and idempotency mechanism. Updated `docs/DESIGN.md` and `CLAUDE.md`.
- **Commit:** no endpoint code was ever written; fixed in the design docs before the first commit.

_(Add further mistakes below. The assignment requires at least 2 examples; there are currently 3. Prioritize recording mistakes found during coding/testing/benchmarking, since reviewers will want to see ones from real code, not only from the design stage.)_

## 6. Examples of rejected AI suggestions

> **Assignment requirement: at least 1 example.** Record the real reason for rejecting; don't create an example for the sake of it.

```markdown
### Rejection #N — <short title>

- **Phase:** <N>
- **What the AI suggested:** <...>
- **Reason for rejecting:** <...>
- **What was done instead:** <...>
```

_(No entries yet.)_

## 7. Retrospective (fill in at Phase 9)

- Where AI helped most / least effectively.
- Actual vs. estimated time per phase, and the reasons for any difference.
- What I would change in how I work with AI if I did it again.
