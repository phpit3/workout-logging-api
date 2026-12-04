# CLAUDE.md — Workout Logging API

Working rules for Claude Code. Read this file at the start of every session, then read `docs/DESIGN.md` (design, API, commit roadmap, risks), `docs/ESTIMATE.md` (per-phase estimate), and `AI_WORKFLOW.md` (running log).

## 1. Project

Workout Logging API for a fitness coaching platform (Backend Engineer assignment): log workouts (single + bulk), view history with filters/pagination, compute personal records (PRs). No auth; `userId` is a path param. Must perform well with 50,000+ entries per user.

**`docs/DESIGN.md` is the single source of truth for the design and the API contract.** This file does not repeat it. Do not change decisions in `docs/DESIGN.md` on your own: if a change seems necessary, stop, explain why, and ask first; when it changes, update `docs/DESIGN.md` in the same commit.

## 2. Stack constraints

- Node.js + **NestJS**, TypeScript strict. **PostgreSQL** + **TypeORM** (migrations, never `synchronize`).
- Validation uses NestJS's built-in toolkit: `class-validator` + `class-transformer` + `ValidationPipe` for DTOs; env validated via the `validate` option of `@nestjs/config`. **Do not use Joi/Zod.**
- Arithmetic uses `decimal.js`. Logging uses `nestjs-pino`. Caching uses `ioredis` (optional, `CACHE_ENABLED`).
- Tests: Jest (unit), supertest + real Postgres (e2e, container).
- Docker Compose: `app` + `postgres` + `redis`. Must run with `docker compose up`.
- Don't add new dependencies unless needed; if you do, give the reason in the commit.

## 3. Directory structure

Repository root: `README.md`, `CLAUDE.md`, `AI_WORKFLOW.md`, `docker-compose.yml`, `Dockerfile`, `.env.example`, `docs/` (containing `DESIGN.md` and `ESTIMATE.md`), `src/`, `test/`.

```
src/
  config/                 # env class (class-validator), config module
  common/
    errors/               # AppError, error codes, exception filter
    time/                 # timezone util (IANA -> UTC range)
    pagination/           # cursor encode/decode
  database/
    migrations/
    seeds/                # exercises.seed.json, seed scripts (exercises, 50k benchmark)
  modules/
    units/                # UnitService (DB-driven + TTL cache), GET /units
    exercises/            # GET /exercises, find-or-create by name_normalized
    workouts/             # POST single + bulk, GET history
    personal-records/     # PR calculation + compare
    idempotency/          # Idempotency-Key handling
    cache/                # CacheService (Redis, cache-aside, graceful fallback)
    health/               # GET /health
test/                     # e2e
```

Each module: `controller` (thin) → `service` (business logic) → `repository` (DB queries). Pure computations (Epley, conversion, timezone) are separate pure functions/classes with no DB dependency, so they are easy to unit test.

## 4. Hard "never" rules

Key constraints distilled from `docs/DESIGN.md` (reasons and details are in the referenced section there):

- **Never hardcode** the unit list, a unit enum, or conversion factors in code; units live in the `units` table (§1.3). **Never edit `factor_to_kg`** of a unit that already has data; to retire one, set `is_active = false`.
- **Never hardcode** the exercise → muscle group mapping in business logic (§1.3).
- **Never use `number`/float** for weight, volume, or e1RM; always `decimal.js` (§1.3).
- **Never use offset pagination**; keyset cursors only (§1.6).
- **Never let a Redis failure fail a request**; always fall back to the DB (§1.9).
- **Never leak stack traces or SQL errors** in a response; every error goes through the exception filter with the consistent format (§1.7).
- **Never add features outside the scope** (update/delete workout, user table, auth). If something seems worthwhile, put it under "what I'd do at scale" in the README instead of coding it.

## 5. Code rules

- Code, identifiers, comments, and commit messages are in **English**. README in English.
- Controllers contain no business logic. Use DI; don't `new` a service inside another service.
- Validate at the boundary (DTO + pipe); services assume valid input but still check constraints that need the DB (unit exists, etc.).
- SQL is always parameterized; never concatenate input into strings.
- Schema changes only through migrations. Migrations must run from an empty DB.
- Structured logs (pino) with `requestId`; don't log full payloads or sensitive data; no `console.log`.
- Config via env, validated at startup (fail fast on missing/invalid variables); provide `.env.example`; never commit secrets. Note `process.env` values are always strings: numeric and boolean variables need `@Type`/`@Transform`.
- Every endpoint has Swagger decorators.

## 6. Test rules

- **Test design matters more than coverage %.** Every test must verify a meaningful behavior; don't write tests just to raise coverage or only to assert the happy path.
- Required unit tests: unit conversion (including lb ↔ kg round trips and a new unit), Epley (including reps = 1), volume, PR tie-break, timezone ranges (DST transition, `Asia/Ho_Chi_Minh`, `America/New_York`, last day of range), cursor encode/decode.
- Required e2e tests (real Postgres): single and bulk log (atomic rollback when one entry fails, results in request order), each validation failure (bad unit, null date, negative weight/reps, empty sets, exceeding bulk limits), history + every filter + pagination across multiple pages, PRs + compare (including empty previous), a range with no data returns `200`, idempotency (replay, different payload, parallel requests with the same key), and **inserting a `stone` unit via `INSERT`, then logging/reading a workout with no code change**.
- Cache (when enabled): hit/miss, invalidation (write → read PR → write a new PR → read again must show the new PR), Redis failure/outage still returns correct results, an idempotency replay doesn't change the version.
- Tests must run independently, clean up data between tests, and not depend on order.
- When fixing a bug: write a test that reproduces it first (or in the same commit), then fix.

## 7. Workflow (per phase)

Follow the roadmap in `docs/DESIGN.md` section 2. For each phase:

1. **Plan:** briefly state what you'll do, which files, which risks; wait for the engineer's agreement if anything is unclear.
2. **Code with tests** in small steps.
3. **Run it:** `npm run lint`, `npm run build`, `npm test` (and e2e when relevant) must pass before committing.
4. **Stop for the engineer to review the diff.** Don't commit on their behalf until approved.
5. **Fix** per the review.
6. **Commit** small, following section 8.
7. **Update `AI_WORKFLOW.md`** following section 9.

If a request is ambiguous or conflicts with `docs/DESIGN.md`, ask instead of guessing.

## 8. Commit rules

- Conventional commits: `feat:`, `fix:`, `test:`, `perf:`, `docs:`, `chore:`, `refactor:`.
- Small commits, one idea each, build and tests passing. **Never** combine multiple phases in one commit.
- Messages say _what changed and why_, not something vague ("update code").
- A commit that corrects AI-generated code must be separate and say what was fixed (e.g. `fix: use half-open range to include last day in timezone filter`), so the git log shows the review and refinement.

## 9. Rules for updating `AI_WORKFLOW.md` (important)

The assignment weights this part heavily. Honesty matters more than polish.

- **After each phase**, append an entry to the "Phase log" using the existing template (below the `Claude Code: append ...` comment): actual time, main prompt, what the AI did, what the engineer reviewed/changed, commit hash.
- **As soon as** AI output turns out wrong or suboptimal (a failing test, `EXPLAIN ANALYZE` showing an index isn't used, a timezone bug, a race condition, wrong rounding...), record it in section 5 _at that moment_: what the AI did, what the problem was, how it was found, how it was fixed, which commit. The assignment requires at least 2 examples.
- **As soon as** the engineer rejects an AI suggestion, record it in section 6 with the reason. The assignment requires at least 1 example.
- **Never invent examples** or log errors that didn't happen. If a phase had no errors, write "none".
- When you (Claude Code) realize you just generated problematic code, say so plainly to the engineer and propose logging it; don't quietly fix it.

## 10. Common commands (update after scaffolding)

```bash
docker compose up -d --build     # run app + postgres + redis
npm run migration:run            # run migrations
npm run seed:exercises           # seed exercises + muscle groups
npm run seed:benchmark           # seed 50k entries for performance measurement
npm run lint && npm run build && npm test
npm run test:e2e
```

## 11. Definition of done (per phase)

- Lint, build, and tests pass; relevant e2e tests pass.
- Matches `docs/DESIGN.md`; consistent error format; Swagger updated.
- No dangling TODOs, `console.log`, or dead code.
- `AI_WORKFLOW.md` updated; commits reviewed by the engineer.
