# Workout Logging API

A backend API for a fitness coaching platform. Coaches and athletes can log workouts, browse history with filters, and track personal records (PRs) over time.

---

## Table of Contents

- [Architecture overview](#architecture-overview)
  - [Architecture diagram](#architecture-diagram)
  - [Request flow](#request-flow)
- [Setup](#setup)
- [Running tests](#running-tests)
- [API documentation](#api-documentation)
- [Database schema](#database-schema)
- [Design decisions](#design-decisions)
- [Performance](#performance)
- [Production readiness checklist](#production)
- [Trade-offs and scaling](#trade-offs)

---

<a id="architecture-overview"></a>
## Architecture overview

<a id="architecture-diagram"></a>
### Architecture diagram

![Workout Logging API overview](docs/images/architecture_overview.png)

<a id="request-flow"></a>
### Request flow for `POST /users/:userId/workouts`

![Request flow post](docs/images/req_flow_post.png)

### Key design properties

| Property | Implementation | Details |
|---|---|---|
| Exact arithmetic | `decimal.js`, no floats | [→](#decimal) |
| Units as data | `units` table; a new unit is one `INSERT` | [→](#units-as-data) |
| Insert-only | No PUT/DELETE; data is immutable | [→](#denormalization) |
| Pagination | Keyset cursor on `(performed_at DESC, id DESC)` | [→](#keyset) |
| Idempotency | Unique constraint + stored hash | [→](#idempotency) |

---

<a id="setup"></a>
## Setup

### Option A — Docker Compose (recommended)

**Prerequisites:** Docker and Docker Compose.

**1. Clone and copy the env file**

```bash
git clone <repo-url>
cd workout-logging-api
cp .env.example .env
```

**2. Fill in `.env`**

```env
NODE_ENV=development
PORT=3000

POSTGRES_HOST=postgres        # service name in docker-compose
POSTGRES_USER=workout_user
POSTGRES_PASSWORD=change_me
POSTGRES_DB=workout_db
POSTGRES_PORT=5432

LOG_LEVEL=info
```

**3. Build and start the services**

```bash
# Start Postgres first (the app needs it healthy)
docker compose up -d postgres

# Run migrations
docker compose run --rm app npm run migration:run

# Seed exercises
docker compose run --rm app npm run seed:exercises:docker

# (Optional) Seed the 50k benchmark dataset for user bench-heavy
docker compose run --rm app npm run seed:benchmark:docker

# Start the app
docker compose up app
```

The app waits for Postgres to be healthy before starting. Migrations must be run once before first use.

**4. Verify**

```bash
curl http://localhost:3000/health
# → {"status":"ok"}

curl http://localhost:3000/units
# → [{"code":"kg",...},{"code":"lb",...}]
```

Swagger UI: `http://localhost:3000/api`

### Option B — Local (Node.js + local Postgres)

**Prerequisites:** Node.js 20+, PostgreSQL 14+.

```bash
# 1. Install dependencies
npm install

# 2. Configure .env: set POSTGRES_HOST=localhost, POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB
cp .env.example .env

# 3. Create the database
psql -U postgres -c "CREATE DATABASE workout_db;"

# 4. Run migrations and seeds
npm run build
npm run migration:run
npm run seed:exercises

# 5. Start the app
npm run start:dev                     # watch mode
# or
npm run build && node dist/main.js
```

---

<a id="running-tests"></a>
## Running tests

### With Docker Compose (recommended)

The `test` service is built from the `test` stage of the Dockerfile and only runs when the `test` profile is enabled.

> **Note:** `docker compose run` **does not rebuild the image** if it already exists. Always pass `--build`, otherwise the tests run against stale code.

```bash
# Start Postgres (required for e2e)
docker compose up -d postgres

# Unit tests
docker compose --profile test run --rm --build test npm test

# E2E tests
docker compose --profile test run --rm --build test npm run test:e2e

# Full suite: lint + unit + e2e (what CI runs)
docker compose --profile test run --rm --build test
```

### Locally (requires a running Postgres)

```bash
npm test                        # unit tests
npm run test:e2e                # e2e tests
npm run lint && npm run build   # lint + build check
```

---

<a id="api-documentation"></a>
## API documentation

All errors share the same envelope:

```json
{
  "error": {
    "code": "UNSUPPORTED_UNIT",
    "message": "Human-readable description",
    "details": [{ "path": "sets[0].unit", "message": "..." }]
  },
  "requestId": "7d538b5c-..."
}
```

`code` is always `UPPER_SNAKE_CASE`. Empty results return `200` with `data: []` and a `message`, never a `404`. Full list: [Error codes](#error-codes).

---

### POST `/users/:userId/workouts`

Log a single workout entry. Processing steps: see [Request flow](#request-flow).

**Headers**

| Header | Required | Description |
|---|---|---|
| `Idempotency-Key` | No | 1–128 chars. Same key + same body → replayed response. Same key + different body → `422`. |

**Request body**

```json
{
  "date": "2024-01-15T10:00:00Z",
  "exerciseName": "Back Squat",
  "sets": [
    { "reps": 5, "weight": 100, "unit": "kg" },
    { "reps": 5, "weight": 100, "unit": "kg" }
  ]
}
```

| Field | Type | Rules |
|---|---|---|
| `date` | ISO 8601 with offset or `Z` | Required. A plain `2024-01-15` is rejected (timezone-ambiguous). |
| `exerciseName` | string 1–100 | Required. Auto-created if not seen before. |
| `sets` | array | Required, non-empty, at most 50 sets. |
| `sets[].reps` | integer | ≥ 1 |
| `sets[].weight` | number | ≥ 0, at most 2 decimal places |
| `sets[].unit` | string | Must exist in `units` with `is_active = true` |

**Response `201`**

```json
{
  "id": "a1b2c3d4-...",
  "exerciseName": "Back Squat",
  "muscleGroup": "legs",
  "date": "2024-01-15T10:00:00.000Z",
  "sets": [
    { "reps": 5, "weight": "100.00", "unit": "kg", "weightKg": "100.000" }
  ]
}
```

---

### POST `/users/:userId/workouts/bulk`

Log multiple entries atomically. If any entry fails, the whole request is rolled back.

**Request body**

```json
{
  "entries": [
    {
      "date": "2024-01-15T10:00:00Z",
      "exerciseName": "Back Squat",
      "sets": [{ "reps": 5, "weight": 100, "unit": "kg" }]
    },
    {
      "date": "2024-01-15T10:00:00Z",
      "exerciseName": "Bench Press",
      "sets": [{ "reps": 8, "weight": 80, "unit": "kg" }]
    }
  ]
}
```

Limits: at most **50 entries** per request, at most **50 sets** per entry.

**Response `201`**: array of created entries, in request order.

Error paths pinpoint the failing field, e.g. `entries[2].sets[0].unit`.

---

### GET `/users/:userId/workouts`

Paginated workout history, newest first. Pagination: see [Keyset cursor](#keyset).

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `exerciseName` | string | — | Partial match, case-insensitive |
| `muscleGroup` | string | — | Exact match, case-insensitive |
| `from` | `YYYY-MM-DD` | — | Start of range (inclusive) in `timezone` |
| `to` | `YYYY-MM-DD` | — | End of range (inclusive) in `timezone` |
| `unit` | unit code | original | Convert all weights to this unit |
| `timezone` | IANA name | `UTC` | Timezone for the date range |
| `limit` | 1–100 | `20` | Page size |
| `cursor` | opaque string | — | From `pagination.nextCursor` of a previous response |

**Response `200`**

```json
{
  "data": [
    {
      "id": "a1b2c3d4-...",
      "exerciseName": "Back Squat",
      "muscleGroup": "legs",
      "date": "2024-01-15T10:00:00.000Z",
      "sets": [
        { "reps": 5, "weight": "100.00", "unit": "kg", "weightKg": "100.000" }
      ]
    }
  ],
  "pagination": {
    "limit": 20,
    "nextCursor": "eyJwZXJmb3JtZWRBdCI6Ii4uLiJ9"
  }
}
```

`nextCursor` is `null` when there are no more results. Pass it as `cursor` to fetch the next page.

**Date filtering:**
- `from` and `to` are both inclusive. `from=2024-01-15&to=2024-01-15` returns everything logged on that local date in `timezone`. Conversion: see [Timezone handling](#timezone).
- `from` only: open-ended lower bound. `to` only: open-ended upper bound.
- `from > to` → `400 INVALID_DATE_RANGE`.

---

### GET `/users/:userId/personal-records`

Returns the best set per metric, optionally limited to a date range.

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `exerciseName` | string | Yes | Exact match after normalization |
| `current` | `YYYY-MM-DD,YYYY-MM-DD` | No | Compute PRs over this range. Omit for all-time. |
| `previous` | `YYYY-MM-DD,YYYY-MM-DD` | No | Comparison range. Only valid with `current`. |
| `unit` | unit code | No | Response unit. Default: original unit of the PR set; `kg` in compare mode. |
| `timezone` | IANA name | No | Default `UTC`. |

**Response `200` — simple mode (no `previous`)**

```json
{
  "exerciseName": "Back Squat",
  "unit": "kg",
  "range": { "from": "2024-01-01", "to": "2024-01-31" },
  "records": {
    "maxWeight": { "value": "140.000", "weight": "140.00", "reps": 1, "unit": "kg", "achievedAt": "2024-01-20T..." },
    "maxVolume":  { "value": "720.000", "weight": "90.00",  "reps": 8, "unit": "kg", "achievedAt": "2024-01-15T..." },
    "bestE1rm":   { "value": "114.000", "weight": "90.00",  "reps": 8, "unit": "kg", "achievedAt": "2024-01-15T..." }
  }
}
```

`range` is `null` when `current` is omitted (all-time). `records` is `null` with a `message` when no data matches.

**Response `200` — compare mode (with `previous`)**

```json
{
  "exerciseName": "Back Squat",
  "unit": "kg",
  "current":  { "range": { "from": "2024-01-15", "to": "2024-01-15" }, "records": { ... } },
  "previous": { "range": { "from": "2024-01-10", "to": "2024-01-10" }, "records": { ... } },
  "delta": {
    "maxWeight": { "absolute": "10.000", "percent": 7.69 },
    "maxVolume":  null,
    "bestE1rm":   { "absolute": "10.667", "percent": 10.32 }
  }
}
```

`delta[metric]` is `null` when either period has no record. `percent` is `null` when the previous value is zero.

**Metrics:** formulas are the `weight_kg`, `volume_kg` and `e1rm_kg` columns in the [database schema](#database-schema).

| Metric | Ranked by |
|---|---|
| `maxWeight` | `weight_kg` |
| `maxVolume` | `volume_kg` (`reps × weight_kg`) |
| `bestE1rm` | `e1rm_kg` (Epley) |

Tie-break: most recent (`performed_at DESC, id DESC`).

---

### GET `/exercises`

List exercises with optional filtering.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `search` | string | — | Partial name match, case-insensitive |
| `muscleGroup` | string | — | Exact match |
| `limit` | 1–500 | `100` | — |

**Response `200`**: array sorted by name, each `{ id, name, muscleGroup }`.

---

### GET `/units`

Returns all active units. Adding a unit: see [Units as data](#units-as-data).

**Response `200`**

```json
[
  { "code": "kg", "name": "Kilogram",  "factorToKg": "1.0000000000" },
  { "code": "lb", "name": "Pound",     "factorToKg": "0.4535923700" }
]
```

---

### GET `/health`

```json
{ "status": "ok" }
```

---

<a id="error-codes"></a>
### Error codes

| Code | HTTP | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Invalid body, query, or path parameter |
| `UNSUPPORTED_UNIT` | 400 | Unit not found or `is_active = false` |
| `INVALID_TIMEZONE` | 400 | Not a valid IANA timezone name |
| `INVALID_DATE_RANGE` | 400 | `from` is after `to` |
| `INVALID_CURSOR` | 400 | Cursor is corrupt or malformed |
| `BULK_LIMIT_EXCEEDED` | 400 | More than 50 sets per entry |
| `IDEMPOTENCY_KEY_REUSED` | 422 | Same key with a different payload |
| `IDEMPOTENCY_IN_PROGRESS` | 409 | First request with that key still processing |
| `NOT_FOUND` | 404 | Route does not exist |
| `INTERNAL_ERROR` | 500 | Unexpected failure (no internal details leaked) |

---

<a id="database-schema"></a>
## Database schema

![Database schema](docs/images/database_schema.png)

---

<a id="design-decisions"></a>
## Design decisions

### One row per set

Each set gets its own `workout_sets` row ([schema](#database-schema)). PR queries become a plain `ORDER BY metric DESC LIMIT 1` over sets with no array unpacking, and per-set unit conversion stays simple.

<a id="denormalization"></a>
### Denormalized `workout_sets`

The columns copied from `workout_entries` are listed under "denormalized" in the [schema](#database-schema). PR queries filter by user, exercise and date range; having those columns on the set row avoids a join. The API has **no update or delete endpoints**, so the data is immutable and the copies cannot go stale.

<a id="units-as-data"></a>
### Units are data, not code

Conversion factors live in the `units` table ([schema](#database-schema)). `UnitService` reads it at startup and caches it for 60 seconds. Adding a unit only takes:

```sql
INSERT INTO units (code, name, factor_to_kg, is_active)
VALUES ('stone', 'Stone', '6.3502931800', true);
```

No code change, no redeploy; the cache TTL (at most 60 seconds) is the only delay.

**Important:** never edit `factor_to_kg` once a unit has stored data. `weight_kg` is computed and stored at write time, so changing the factor would silently corrupt historical values. To retire a unit, set `is_active = false`.

<a id="decimal"></a>
### Exact arithmetic with `decimal.js`

All weight, volume and e1RM computations use `decimal.js`. Floating-point `number` cannot represent values like `0.45359237` exactly and accumulates rounding error across conversions. Values are rounded to 3 decimal places (half-up) only at the final step before serialization.

<a id="keyset"></a>
### Keyset cursor pagination

History uses a compound cursor `(performed_at, id)` instead of `OFFSET`. With 50,000+ entries per user, `OFFSET n` makes the database scan and discard `n` rows on every page, so cost grows linearly with depth. Keyset pagination stays `O(log n)` on any page using the `(user_id, performed_at DESC, id DESC)` index ([schema](#database-schema)). The `id` tiebreaker keeps ordering stable when entries share a timestamp.

<a id="idempotency"></a>
### Idempotency in PostgreSQL

Table layout: see `idempotency_keys` in the [schema](#database-schema). The `(user_id, key)` primary key makes the first `INSERT` the winner; concurrent inserts conflict and return `409`. The request body is hashed (SHA-256) to detect a payload mismatch (`422`). Idempotency lives in PostgreSQL rather than Redis so it shares the transaction with the workout insert, with no two-phase commit.

<a id="timezone"></a>
### Timezone handling

Timestamps are stored as `TIMESTAMPTZ` (UTC). Filter endpoints accept an IANA `timezone` parameter. For example, `from=2024-01-15&to=2024-01-15&timezone=Asia/Ho_Chi_Minh` becomes the half-open UTC interval `[2024-01-14T17:00:00Z, 2024-01-15T17:00:00Z)`.

- The offset is computed with `Intl.DateTimeFormat`; no external date library is needed.
- The half-open interval `[from midnight, to + 1 day midnight)` always includes the whole last day, including across DST transitions.
- Some ICU builds (e.g. Node.js on Alpine) return hour `24` for midnight even with `hourCycle: 'h23'`. The code normalizes it to `00`.

---

<a id="performance"></a>
## Performance

Measured with `EXPLAIN (ANALYZE, BUFFERS)` on `bench-heavy` (50,000 entries, ~175,000 sets). Second run used in each case (warm cache). Database: PostgreSQL 16, local dev machine.

### Baseline vs. after index tuning

| Query | Scan type (before) | Before | Scan type (after) | After |
|---|---|---|---|---|
| History — first page | Index Only Scan | 0.21 ms | — unchanged — | 0.21 ms |
| History — deep page (cursor) | Index Only Scan + filter (25k rows removed) | 36.5 ms | Index Only Scan (ROW comparison) | 0.42 ms |
| History — date range | Index Only Scan | 0.75 ms | — unchanged — | 0.75 ms |
| History — partial name search | Nested Loop + Memoize | 15 ms | — unchanged — | 15 ms |
| History — muscle group filter | Nested Loop + Memoize | 2.6 ms | — unchanged — | 2.6 ms |
| PR — max weight | Bitmap Heap Scan + Sort (13,663 rows) | 241 ms | Index Only Scan | 0.06 ms |
| PR — max volume | Bitmap Heap Scan + Sort (13,663 rows) | 68 ms | Index Only Scan (`volume_kg`) | 0.12 ms |
| PR — best e1RM | Bitmap Heap Scan + Sort (13,663 rows) | 20 ms | Index Only Scan (`e1rm_kg`) | 0.10 ms |
| PR — compare (date-bounded) | Bitmap Heap Scan + Sort (3,360 rows) | 19 ms | Index Only Scan | ~0.10 ms |

### Changes made

All indexes and generated columns below appear in the [schema](#database-schema).

**H1 — Cursor OR-expansion fix** (`workout.service.ts`): 36 ms → 0.42 ms

The keyset predicate used OR-expansion:

```sql
(performed_at < :pat OR (performed_at = :pat AND id < :id))
```

Postgres could not use the `(user_id, performed_at DESC, id DESC)` index as a range bound and had to scan from the start, filtering 25k rows. Replacing it with a ROW comparison:

```sql
ROW(performed_at, id) < ROW(:pat, :id)
```

lets the planner treat it as a single index range condition.

**H2 — PR max-weight index** (migration `AddSetsWeightIndex`): 241 ms → 0.06 ms

`CAST(weight_kg AS decimal)` in the `ORDER BY` prevented index use, even though the cast is a no-op on a NUMERIC column. Added a covering index on `weight_kg` and removed the cast from `orderByExpr('maxWeight')`.

**H3 — Generated column `volume_kg`** (migrations `AddVolumeGeneratedColumn`, `AddVolumeIndex`): 68 ms → 0.12 ms

`reps * weight_kg` cannot be indexed directly, so a generated column `volume_kg` was added with a covering index, and `orderByExpr('maxVolume')` now uses `s.volume_kg`.

**H4 — Generated column `e1rm_kg`** (migrations `AddE1rmGeneratedColumn`, `AddE1rmIndex`): 20 ms → 0.10 ms

Same approach as H3 for the Epley formula.

**H5 — Trigram index (no change)**

The `exercises` table has 65 rows, too small for the planner to use the GIN trigram index. The 15 ms partial name search is a Nested Loop over 50k entries with Memoize on the `exercises` lookup; acceptable for this query type, so no further change.

---

<a id="production"></a>
## Production readiness checklist

The current version is suitable for development and demos. The items below are needed before opening it to real users.

### Required

**Authentication and authorization**
- [ ] Take `userId` from a JWT/session instead of the path parameter (see [Trade-offs and scaling](#trade-offs)).
- [ ] Prevent users from reading or writing other users' data: the `userId` in the path must match the token, or the caller must have a coach role.

**Rate limiting and throttling**
- [ ] Limit requests per user (and per IP for unauthenticated requests), e.g. with `@nestjs/throttler`.
- [ ] Apply stricter limits to expensive endpoints: `POST /workouts/bulk` (up to 2,500 sets per request) and `GET /personal-records` in compare mode.
- [ ] When running multiple instances, store counters in Redis instead of process memory; otherwise each instance counts separately.
- [ ] Return `429` with a `Retry-After` header, and add a `RATE_LIMITED` code to the [error codes](#error-codes) table.

**HTTP hardening**
- [ ] Limit request body size (e.g. 1 MB) to reject oversized payloads.
- [ ] Enable `helmet` and restrict CORS to allowed origins.
- [ ] Disable Swagger UI (`/api`) in production or put it behind authentication.
- [ ] Set request timeouts and a PostgreSQL `statement_timeout` so slow queries cannot hold connections indefinitely.

**Configuration and secrets**
- [ ] Validate environment variables at startup (e.g. Joi/zod) and fail fast if any are missing.
- [ ] Keep the DB password in a secret manager, not in a `.env` baked into the image.
- [ ] Pin `TZ=UTC` and the Node version (same ICU build) across CI and production, since [timezone handling](#timezone) depends on ICU.

**Database**
- [ ] Run migrations as a separate deploy step, not on app startup.
- [ ] Automated backups and point-in-time recovery; test a restore at least once.
- [ ] Size the connection pool against Postgres `max_connections` and the number of instances.
- [ ] Add a cleanup job for expired `idempotency_keys` (see [Idempotency](#idempotency)).

**Monitoring**
- [ ] Split health checks: liveness (`/health`) and readiness (checks the DB connection).
- [ ] Enable graceful shutdown (`app.enableShutdownHooks()`) so deploys do not cut in-flight requests.
- [ ] Metrics: p95/p99 latency, 5xx error rate, number of `429` responses, active DB connections.
- [ ] Send `INTERNAL_ERROR` failures to an error tracker (e.g. Sentry) with the `requestId`.
- [ ] Alert when error rate or latency crosses a threshold.

### Recommended

**Caching**
- [ ] `GET /units` and `GET /exercises`: return `Cache-Control`/`ETag` headers, since this data rarely changes.
- [ ] With multiple instances, each process has its own `UnitService` cache. It stays correct thanks to the 60-second TTL, but a new unit may appear on different instances up to 60 seconds apart.
- [ ] Cache PR results in Redis keyed by `(user_id, exercise_id, date range)` and invalidate on new workout writes. PR queries are already fast (~0.1 ms), so this only pays off at very high read volume.
- [ ] Do not cache cursor-based history: the data changes constantly and the hit rate would be low.

**API**
- [ ] Add a version prefix (`/v1/...`) before external clients exist.
- [ ] Keep an audit log for write operations (who, when, from where).

**Testing and deployment**
- [ ] Load test (e.g. k6) with a `bench-heavy`-sized dataset to verify rate limits, connection pool and latency.
- [ ] Run unit tests under multiple timezones (`TZ=UTC` and `TZ=Asia/Ho_Chi_Minh`) in CI.
- [ ] Run the production image as a non-root user, containing only `dist` and production dependencies.
- [ ] Scan dependencies for vulnerabilities (`npm audit` or Dependabot) in CI.

---

<a id="trade-offs"></a>
## Trade-offs and scaling

### What I would change at scale

**Authentication and multi-tenancy**
`userId` is currently a path parameter with no authentication. At scale it would come from a JWT or session token issued by an auth service, not from the path, with per-user rate limiting.

**Exercise catalogue ownership**
Exercises are auto-created by name on first log, with no deduplication, so "Bench Press", "bench" and "BP" can end up as separate exercises. At scale: an admin-managed canonical catalogue, a `user_exercise_id` for custom overrides, and fuzzy-match suggestions on the client.

**`GET /exercises` has no cursor**
The endpoint uses a plain `LIMIT`. A large catalogue would need a cursor like the [history endpoint](#keyset).

**Partitioning `workout_entries` by user**
With millions of users, `workout_entries` becomes a hot table for inserts. Partitioning by `user_id` hash (or range) keeps partitions small and reduces index contention. TypeORM's partition support is limited, so this would need raw SQL or a partition-aware query builder.

**Read replicas for PR queries**
PR queries are read-heavy and could be routed to a read replica, keeping the write path on the primary.

**Background PR recalculation**
PRs are currently computed on every read. Storing the current PR per user + exercise in a separate table and updating it after each write trades read latency for write latency, and would let the history endpoint flag "new PR" per set.

**Idempotency key cleanup**
Expired keys are overwritten by the next request with the same key, so no background job is needed for correctness. At very high write volume, `idempotency_keys` would grow large; a sweep job or partitioning by `expires_at` would keep it bounded.