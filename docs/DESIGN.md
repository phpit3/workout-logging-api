# DESIGN.md — Workout Logging API

Finalized design, used as context for Claude Code (see `CLAUDE.md`). The estimate lives separately in `docs/ESTIMATE.md`.
**This is the source of truth for the design.** When a decision changes, update this file in the same commit.

## 1. Design decisions (finalized)

### 1.1 Tech stack

- **NestJS** (recommended by the assignment; built-in DI, easy to split into modules).
- **PostgreSQL**: PRs are an aggregation problem (`max`, `ORDER BY ... LIMIT 1` on `weight_kg` and `reps × weight`); keyset pagination and trigram indexes are both well supported. MongoDB could do it, but its aggregation pipeline is less concise for these queries.
- **TypeORM** + migrations (keyset/trigram queries need raw SQL, so use QueryBuilder/raw where needed).
- `nestjs-pino` (structured logging), `@nestjs/config` (env validated with class-validator, no Joi), `@nestjs/swagger`, `decimal.js` (exact arithmetic).
- **Redis** (PR cache, see section 1.9); client `ioredis`. Optional component: the system stays correct when Redis is off or failing.

### 1.2 Schema

```
units                code (PK, e.g. 'kg','lb','stone'), name, factor_to_kg (numeric(18,10)), is_active, created_at
                     └─ seeded by migration: kg = 1, lb = 0.45359237

exercises            id, name, name_normalized (UNIQUE), muscle_group (nullable), created_at
                     └─ GIN trigram index on name_normalized

workout_entries      id, user_id, exercise_id → exercises, performed_at (timestamptz, UTC), created_at
                     └─ idx (user_id, performed_at DESC, id DESC)          -- history keyset
                     └─ idx (user_id, exercise_id, performed_at DESC)

workout_sets         id, entry_id → workout_entries, set_index,
                     reps (int), weight (numeric(10,2)), unit → units.code, weight_kg (numeric(10,3)),
                     + denormalized: user_id, exercise_id, performed_at   -- PR queries need no join
                     └─ idx (user_id, exercise_id, performed_at DESC)
                     └─ indexes for max weight / volume / e1RM: decided after EXPLAIN ANALYZE (phase 7)

idempotency_keys     (user_id, key) PK, request_hash, status, response_status, response_body, expires_at
```

- **One row per set**, with `workout_entries` and `workout_sets` as separate tables.
- Denormalizing `user_id/exercise_id/performed_at` onto `workout_sets` is safe because the scope has **no PUT/DELETE** (data is immutable). This will be stated in the README.
- Partial match on exercise name hits the (small) `exercises` table using a `pg_trgm` GIN index → get `exercise_id[]` → query sets via btree. The muscle group filter takes the same path.

### 1.3 Business rules

| Topic                       | Decision                                                                                                                                                                                                                                                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit conversion             | Units are **data, not code**: the `units` table (`code`, `factor_to_kg`). Adding a new unit (e.g. stone, `factor_to_kg = 6.35029318`) = `INSERT` one row (or one seed migration), **no code change, no redeploy**. Shared conversion logic: `weight_kg = weight × factor_to_kg`; returning in the requested unit: `kg / factor_to_kg(target)`   |
| `UnitService`               | Reads the `units` table, caches in memory with a short TTL (e.g. 60s) so the DB isn't queried on every request, while a new unit takes effect after at most one TTL (no restart). Unknown or `is_active = false` unit → `400 UNSUPPORTED_UNIT`                                                                                                  |
| `factor_to_kg` immutability | Never edit `factor_to_kg` of a unit that already has data: `weight_kg` was computed and stored at write time, so changing the factor would make old data inconsistent. To retire a unit, set `is_active = false`. Documented in the README                                                                                                      |
| Factor precision            | `numeric(18,10)` to keep enough digits (e.g. lb = 0.45359237); computed with `decimal.js`, rounded only at the final step (3 decimals for converted values)                                                                                                                                                                                     |
| Normalization               | Store the original `weight` + `unit`, plus the normalized `weight_kg`                                                                                                                                                                                                                                                                           |
| Precision                   | Original `weight`: `NUMERIC(10,2)` (exactly as the user entered it, at most 2 decimal places). `weight_kg` (the converted value): `NUMERIC(10,3)`, rounded half-up to **3 decimals** with `decimal.js`. Values converted to another unit in responses, plus volume and e1RM (all computed values), are also rounded to 3 decimals. Never floats |
| Response unit               | The unit the user requests; if none is requested, return each set's original unit. If the requested unit equals the set's original unit, return the original value as stored (no round trip through kg, avoiding rounding drift)                                                                                                                |
| PRs (3 kinds)               | Computed **per set**, compared by `weight_kg`: max weight, max volume (`reps × weight`), best e1RM                                                                                                                                                                                                                                              |
| e1RM                        | Epley: `weight × (1 + reps/30)`, formula kept as-is even for reps = 1; noted in the README                                                                                                                                                                                                                                                      |
| PR tie-break                | Take the **most recent** set: `ORDER BY metric DESC, performed_at DESC, id DESC LIMIT 1`                                                                                                                                                                                                                                                        |
| PR compare                  | Takes two explicit ranges (`current=from,to`, `previous=from,to`) → returns `delta` and `deltaPercent` (`null` if previous is empty)                                                                                                                                                                                                            |
| Muscle group mapping        | `exercises` table, seeded from `exercises.seed.json` (upserted at bootstrap); the DB is the source of truth                                                                                                                                                                                                                                     |

### 1.4 Timezone

- Store `timestamptz` (UTC).
- Filter endpoints accept a `timezone` param (IANA, default `UTC`, invalid IANA → `400`).
- `from/to` as `YYYY-MM-DD` become a half-open interval `[from 00:00 tz, to+1d 00:00 tz)`, then are converted to UTC. This handles DST correctly and doesn't drop the last day.
- The trade-off will be documented in the README (UTC storage vs. storing local time + offset).

### 1.5 Concurrency and idempotency

- Duplicates are allowed: the same user logging the same exercise at the same time still creates separate entries (a person may log several times a day).
- The `Idempotency-Key` header protects against double-submit/retry:
  - Insert the key first, guarded by a unique constraint.
  - Same key + same payload hash → replay the stored response.
  - Same key + different payload → `422`.
  - First request still in progress → `409`.
  - TTL 24h. An expired key is treated as a new request (the old row is overwritten when `expires_at < now()`), so no cleanup job is needed for correctness.
  - The header is optional (1–128 characters); without it, idempotency is not applied.
- Bulk is **atomic** (one transaction, batch insert).

### 1.6 Pagination

Cursor-based (keyset on `(performed_at, id)`), suited to 50k+ rows; offset pagination would slow down progressively.

### 1.7 API

| Method | Route                             | Description                                     |
| ------ | --------------------------------- | ----------------------------------------------- |
| POST   | `/users/:userId/workouts`         | Log one exercise (single)                       |
| POST   | `/users/:userId/workouts/bulk`    | Log multiple exercises in one request (atomic)  |
| GET    | `/users/:userId/workouts`         | History (filters + cursor pagination)           |
| GET    | `/users/:userId/personal-records` | PRs + range comparison                          |
| GET    | `/exercises`                      | List exercises + muscle groups                  |
| GET    | `/units`                          | List active units (read from the `units` table) |
| GET    | `/health`                         | Health check                                    |

- `POST /workouts` (single) body: `{ date, exerciseName, sets: [{ reps, weight, unit }] }` → `201` with the created entry.
- `POST /workouts/bulk` body: `{ entries: [{ date, exerciseName, sets: [{ reps, weight, unit }] }] }` → `201` with the created entries, in request order.
- Both endpoints use **one shared service** (single = bulk with one element), the same validation, and the same idempotency mechanism.
- Bulk is **atomic**: if one entry fails, the whole request rolls back; the error response pinpoints the location (`details[].path`, e.g. `entries[3].sets[0].weight`).
- Bulk limits: at most **50 entries/request** and **50 sets/entry**; empty `entries` → `400`.
- Custom error format: `{ "error": { "code", "message", "details": [] }, "requestId" }`. `code` is machine-readable (`UPPER_SNAKE_CASE`, e.g. `UNSUPPORTED_UNIT`), `message` is human-readable, `details` lists errors per field. Never leak stack traces or SQL errors.
- Empty result → `200` with `data: []` + `message` (not an error). PR with no data → `200` + `records: null` + `message`.

#### 1.7.1 Query parameters

`GET /users/:userId/workouts`

| Param          | Type                          | Description                                                                           |
| -------------- | ----------------------------- | ------------------------------------------------------------------------------------- |
| `exerciseName` | string 1–100, optional        | Partial match, case-insensitive                                                       |
| `from`, `to`   | `YYYY-MM-DD`, optional        | Inclusive on both ends, interpreted in `timezone`. `from > to` → `INVALID_DATE_RANGE` |
| `muscleGroup`  | string, optional              | Exact match, case-insensitive                                                         |
| `unit`         | unit code, optional           | Return in this unit. Omitted → each set's original unit. Unknown → `UNSUPPORTED_UNIT` |
| `timezone`     | IANA, optional, default `UTC` | Invalid → `INVALID_TIMEZONE`                                                          |
| `limit`        | int 1–100, default 20         | Page size                                                                             |
| `cursor`       | opaque string                 | Invalid/corrupt → `INVALID_CURSOR`                                                    |

Fixed order: newest first (`performed_at DESC, id DESC`).

`GET /users/:userId/personal-records`

| Param          | Type                                          | Description                                                                                                                                  |
| -------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `exerciseName` | string, **required**                          | Exact match after normalization (trim, lowercase, collapse whitespace). No data or unknown exercise → `200` + `records: null` + `message`    |
| `current`      | `from,to` (`YYYY-MM-DD,YYYY-MM-DD`), optional | Range the PRs are computed over, inclusive on both ends, interpreted in `timezone`. Omitted → all time                                       |
| `previous`     | `from,to`, optional                           | Comparison range. **Only valid together with `current`**; providing `previous` enables compare mode. The two ranges may overlap              |
| `unit`         | unit code, optional                           | Omitted → original unit of the set that achieved the PR. **In compare mode the default is `kg`** (a delta only makes sense in a single unit) |
| `timezone`     | IANA, optional, default `UTC`                 | Invalid → `INVALID_TIMEZONE`                                                                                                                 |

Malformed `current`/`previous` (not exactly 2 parts, invalid dates) → `VALIDATION_ERROR`; `from > to` → `INVALID_DATE_RANGE`; `previous` without `current` → `VALIDATION_ERROR`.

`GET /exercises`

| Param         | Type                   | Description                                                                                        |
| ------------- | ---------------------- | -------------------------------------------------------------------------------------------------- |
| `search`      | string, optional       | Partial match on name                                                                              |
| `muscleGroup` | string, optional       | Exact match                                                                                        |
| `limit`       | int 1–500, default 100 | Sorted by name. No cursor; the list can grow with user-entered exercise names (note in trade-offs) |

#### 1.7.2 Response shapes

```
GET /workouts
{ data: [{ id, exerciseName, muscleGroup, date,
           sets: [{ reps, weight, unit, weightKg }] }],
  pagination: { limit, nextCursor },        // nextCursor = null when there is no more data
  message? }                                // present when data is empty

GET /personal-records (no comparison)
{ exerciseName, unit, range,                // range = { from, to } or null (all time)
  records: { maxWeight, maxVolume, bestE1rm } | null, message? }
  // each record: { value, weight, reps, unit, achievedAt }

GET /personal-records (compare mode)
{ exerciseName, unit,
  current:  { range, records },
  previous: { range, records },
  delta: { maxWeight, maxVolume, bestE1rm } }
  // each delta: { absolute, percent }, or null if either period has no record;
  // percent = null when the previous value is 0
```

#### 1.7.3 Error codes

Each `details[]` item is `{ path, message }`, e.g. `path: "entries[3].sets[0].weight"`. Errors raised in the service (such as an unknown unit) must also carry a `path`.

| Code                      | HTTP | When                                                                                                                  |
| ------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_ERROR`        | 400  | Missing/wrong type/out of bounds in body, path, or query (including `userId`, `date`, `reps`, `weight`, empty `sets`) |
| `UNSUPPORTED_UNIT`        | 400  | Unit doesn't exist or `is_active = false`                                                                             |
| `INVALID_TIMEZONE`        | 400  | `timezone` is not a valid IANA name                                                                                   |
| `INVALID_DATE_RANGE`      | 400  | `from > to`                                                                                                           |
| `INVALID_CURSOR`          | 400  | `cursor` is invalid or corrupt                                                                                        |
| `BULK_LIMIT_EXCEEDED`     | 400  | More than 50 entries/request or 50 sets/entry                                                                         |
| `IDEMPOTENCY_KEY_REUSED`  | 422  | Same `Idempotency-Key` with a different payload                                                                       |
| `IDEMPOTENCY_IN_PROGRESS` | 409  | The first request with that key is still being processed                                                              |
| `NOT_FOUND`               | 404  | Route doesn't exist                                                                                                   |
| `INTERNAL_ERROR`          | 500  | Unexpected failure (no details leaked)                                                                                |

### 1.8 Validation

- `date`: required ISO 8601 with offset or `Z`; a plain date is rejected (timezone-ambiguous).
- `reps`: integer ≥ 1. `weight`: ≥ 0 (0 allowed for bodyweight), at most 2 decimal places.
- `sets`: non-empty. `unit`: must exist and be `is_active` in the `units` table (validated in the service via `UnitService`; no hardcoded enum in the DTO).
- `userId`: must match `^[A-Za-z0-9_-]{1,64}$` (covers UUIDs, ObjectIds, slugs; there is no user table).
- Exercise name not yet in the table → created automatically (`ON CONFLICT DO NOTHING`, `muscle_group = null`).

### 1.9 Redis cache (conditional)

**Scope:** cache only `GET /personal-records` results (including compare). History is not cached (too many filter + cursor combinations, low hit rate). `units` keeps its in-memory TTL cache (tiny table, avoids an extra network hop). Idempotency stays in PostgreSQL because the key must live in the same transaction as the written data.

**Strategy:**

- Cache-aside. Key: `pr:{userId}:{version}:{hash(normalized params)}`; `version` is read from `prver:{userId}`.
- Because data is immutable (insert-only), invalidation is simple: after the workout-writing transaction **commits successfully**, `INCR prver:{userId}`. Old keys expire by TTL; no per-key deletion. No invalidation on an idempotency replay (nothing new was written).
- TTL 5 minutes (bounds stale keys and limits staleness if `INCR` fails).
- **Graceful degradation:** Redis error/timeout → log `warn`, skip the cache and read the DB; never fail the request. `INCR` failing after commit → log `error`; accept PR data being stale for up to one TTL (documented in trade-offs).
- Toggled by `CACHE_ENABLED`; short timeout on the Redis connection.

**Condition for keeping it:** implemented in phase 8, after benchmarking. Measure PR with 50k entries with and without the cache. If the PR query is already fast enough thanks to indexes and the cache doesn't improve it meaningfully, default `CACHE_ENABLED=false` and record the numbers and reasoning in the README (the code stays, to show the design).

## 2. Roadmap and commit plan

Workflow for each phase: **plan → code with tests → run → review diff → fix → commit → update `AI_WORKFLOW.md`**.
Use **conventional commits** (`feat:`, `fix:`, `test:`, `perf:`, `docs:`, `chore:`).

| Phase | Planned commits                                                                                                                                                                                                  |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | `docs: add ESTIMATE.md` → `docs: add DESIGN.md, CLAUDE.md and AI_WORKFLOW.md`                                                                                                                                    |
| 1     | `chore: scaffold NestJS project` → `feat: config validation and pino logging` → `feat: AppError and global exception filter` → `chore: docker compose and health check` → `test: e2e harness with real Postgres` |
| 2     | `feat: migrations for units, exercises, entries, sets, idempotency keys` → `feat: units seed and UnitService with TTL cache` → `feat: GET /units` → `feat: exercise seed and GET /exercises`                     |
| 3     | `feat: workout DTO validation` → `feat: single log endpoint` → `feat: bulk log endpoint with transaction` → `feat: idempotency key`                                                                              |
| 4     | `feat: timezone-aware date range` → `feat: history endpoint with filters` → `feat: keyset pagination`                                                                                                            |
| 5     | `feat: PR calculation (max weight, volume, e1RM)` → `feat: PR compare ranges`                                                                                                                                    |
| 6     | `test: unit tests for converter/epley/timezone/PR` → `test: e2e for endpoints` → `test: edge cases`                                                                                                              |
| 7     | `perf: seed script 50k entries` → `perf: tune indexes based on EXPLAIN ANALYZE`                                                                                                                                  |
| 8     | `chore: add redis to docker compose` → `feat: redis cache for personal records with version-key invalidation` → `test: cache hit/miss/invalidation/fallback` → `docs: benchmark results with and without cache`  |
| 9     | `docs: README` → `docs: finalize AI_WORKFLOW` → `chore: final fixes from clean clone verification`                                                                                                               |

## 3. Key risks

| Risk                                                                      | Mitigation                                                                                                                                                                   |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR/history queries don't use indexes at 50k+ rows                         | Phase 7 benchmark with `EXPLAIN ANALYZE`, record before/after numbers                                                                                                        |
| Timezone/DST errors at day boundaries                                     | Unit tests with DST transitions and offset timezones (e.g. `Asia/Ho_Chi_Minh`, `America/New_York`)                                                                           |
| Race condition in idempotency                                             | E2E test sending parallel requests with the same key                                                                                                                         |
| Rounding / precision errors when converting units                         | Use `decimal.js`, round to 3 decimals, test lb ↔ kg round trips (e.g. 135 lb → 61.235 kg → 135.000 lb)                                                                       |
| Units stored in the DB: stale cache, or a factor edited after data exists | Short cache TTL; never edit `factor_to_kg` of a used unit (only `is_active = false`); e2e test that `INSERT`s a `stone` unit, then logs/reads a workout without code changes |
| Scope creep                                                               | No update/delete, user table, or auth                                                                                                                                        |
| Cache returns a stale PR after a new workout is written                   | Per-user version key, `INCR` after commit; e2e test: write → read PR → write a new PR → read again must show the new PR                                                      |
| Redis outage takes down the API                                           | Graceful fallback + short timeout; e2e test with Redis stopped mid-run still returns correct results                                                                         |
| Adding Redis with no benefit                                              | Keep it on by default only if benchmarks prove it; otherwise turn it off and record the numbers                                                                              |
