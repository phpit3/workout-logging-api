# AI Workflow Log

## 1. AI tools used

| Tool | Used for |
|------|----------|
| **Claude (chat)** | **Architecture & documentation** before any code: identified ambiguities in the assignment, proposed the schema / API / caching strategy, flagged risks (DST, float rounding, `pg_trgm` partial match, idempotency races), drafted `docs/DESIGN.md` and `docs/ESTIMATE.md`. |
| **Claude Code** | **Coding:** all NestJS modules, TypeORM migrations, DTOs, services. **Debugging:** diagnosed build/runtime errors. **Testing:** unit tests (Epley, unit conversion, timezone, cursor) and the e2e suite against real Postgres. **Documentation:** kept this log and `plans/` updated after each phase. |

## 2. Prompting strategy

- **Full context, via rules files.** `CLAUDE.md` acts as a rules file / system prompt: stack constraints (NestJS, TypeORM, class-validator, no Joi/Zod) and hard "never" rules (no hardcoded units, no float math, no offset pagination, a Redis failure must never fail a request). `docs/DESIGN.md` is the single source of truth for schema, API, error codes and business rules. Both are loaded into every session.
- **Design before code.** Phase 0 was design only: open questions answered one by one, each AI default approved or overridden, and the design committed before any code.
- **Small, bounded tasks.** The work was split into 9 phases, each with a fixed loop: `/plan` → engineer approves → `implement` → `lint + build + test` must pass → review the diff → commit. Prompts named the exact files, the design sections that apply and the acceptance criteria, rather than "build the project".
- **Verify by measurement.** Output was accepted only after tests passed. Expected values were computed by hand, and performance-sensitive queries were checked with `EXPLAIN ANALYZE`.

## 3. Wrong or suboptimal AI output, and how it was fixed

**#1. Units hardcoded in code (design).** The AI proposed a `UnitRegistry` map in code ("adding stone = one line"). That still needs a code change and a redeploy, and the AI ignored what happens if a factor changes later. 
> **Fix:** a DB-driven `units` table (`code`, `factor_to_kg`, `is_active`) with a TTL cache, and factors are immutable once a unit has data. An e2e test inserts `stone` and logs a workout with no code change.

**#2. History filter with only `from` collapsed to a single day (bug D4).** `from = query.from ?? query.to` turned `?from=2024-01-13` into the range `[Jan 13, Jan 13]`, so later entries were missing. **Found by:** the e2e test `from-only → entries from Jan 13 onwards` failed. 
> **Fix:** three branches (both bounds / `from` only → `>= start` / `to` only → `< end`).

**#3. Seed script bypassed the naming strategy.** It used `getRepository('exercises')` with raw snake_case keys, so TypeORM ignored entity metadata and inserted `DEFAULT` into the `NOT NULL` column `name_normalized`. **Found by:** the seed run failed.
> **Fix:** use `values({ name, nameNormalized, muscleGroup })`.

**#4. Wrong `genReqId` type for pino-http.** The AI hand-rolled `Record<string, string | undefined>` for the headers and missed that multi-value headers are `string[]`. **Found by:** `npm run build` (TS2322). 
> **Fix:** type the parameter as `IncomingMessage` and handle array values.

## 4. Rejected AI suggestions

**#1. Hardcoded credentials in `docker-compose.yml`** (`POSTGRES_PASSWORD: postgres`, fixed ports). 
> **Rejected because** passwords must not be committed and each environment needs its own values. **Instead:** `${VAR}` substitution driven by `.env`, with a placeholder in `.env.example`.

**#2. Detecting the runtime with `__filename.endsWith('.ts')`** in `data-source.ts` to switch entity paths. 
> **Rejected because** it is a fragile heuristic that patched the symptom; the root cause was the seed script not using entity classes. **Instead:** fixed the seed script, and `data-source.ts` lists both the `.ts` and `.js` entity globs relative to `__dirname`, with no runtime branching.

**#3. Merging single and bulk logging into one array endpoint.** 
> **Rejected because** the assignment lists bulk logging as its own feature, and forcing single logs into an array makes the API and its error paths awkward. **Instead:** `POST /workouts` and `POST /workouts/bulk` share one service and one idempotency mechanism.
