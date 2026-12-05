# Workout Logging API

A backend API for a fitness coaching platform. Coaches and athletes can log workouts, browse history with filters, and track personal records (PRs) over time.

---

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Setup Instructions](#setup-instructions)
- [API Documentation](#api-documentation)
- [Database Schema](#database-schema)
- [Design Decisions](#design-decisions)
- [Performance Benchmarks](#performance-benchmarks)
- [Trade-offs and What I Would Change at Scale](#trade-offs-and-what-i-would-change-at-scale)

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────┐
│                        Client                           │
└───────────────────────┬─────────────────────────────────┘
                        │ HTTP
┌───────────────────────▼─────────────────────────────────┐
│                    NestJS App                           │
│                                                         │
│  ┌─────────────┐  ┌──────────────┐  ┌───────────────┐  │
│  │  Workouts   │  │  Personal    │  │   Exercises   │  │
│  │  Module     │  │  Records     │  │   / Units     │  │
│  │             │  │  Module      │  │   Modules     │  │
│  │ POST single │  │ GET /pr      │  │ GET /exercises│  │
│  │ POST bulk   │  │ GET /pr      │  │ GET /units    │  │
│  │ GET history │  │ (compare)    │  │               │  │
│  └──────┬──────┘  └──────┬───────┘  └───────┬───────┘  │
│         │                │                  │           │
│  ┌──────▼────────────────▼──────────────────▼───────┐   │
│  │          Shared: UnitService (TTL cache)          │   │
│  │          IdempotencyService · GlobalExceptionFilter│  │
│  │          decimal.js arithmetic · Pino logging     │   │
│  └──────────────────┬────────────────────────────────┘   │
└─────────────────────┼──────────────────────────────────┘
                      │
                      │
              ┌───────▼────────┐
              │  PostgreSQL    │
              │                │
              │  workout_      │
              │  entries       │
              │  workout_sets  │
              │  exercises     │
              │  units         │
              │  idempotency_  │
              │  keys          │
              └────────────────┘
```

**Request flow for `POST /users/:userId/workouts`:**

```
Request → ValidationPipe (DTO) → WorkoutsController
  → IdempotencyService (check key, hash)
  → UnitService (validate & resolve unit)
  → ExerciseService (find-or-create exercise)
  → WorkoutService (insert entry + sets in one transaction)
  → 201 response
```

**Key design properties:**

| Property | Implementation |
|---|---|
| Exact arithmetic | `decimal.js` throughout — no floats for weights, volumes, or e1RM |
| Data-driven units | `units` table — adding a new unit is a single `INSERT`, no code change |
| Insert-only | No PUT/DELETE — data is immutable; enables safe denormalization |
| Pagination | Keyset cursor on `(performed_at DESC, id DESC)` — O(log n) regardless of depth |
| Idempotency | Unique constraint + stored hash; parallel requests with the same key are safe |

---

## Setup Instructions

### Option A — Docker Compose (recommended)

**Prerequisites:** Docker and Docker Compose installed.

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

**3. Build and start all services**

```bash
# Start Postgres first (app depends on it being healthy)
docker compose up -d postgres

# Run migrations
docker compose run --rm app npm run migration:run

# Seed exercises
docker compose run --rm app npm run seed:exercises:docker

# (Optional) Seed 50k benchmark dataset for user bench-heavy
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

Swagger UI is available at `http://localhost:3000/api`.

---

### Option B — Local (Node.js + local Postgres/Redis)

**Prerequisites:** Node.js 20+, PostgreSQL 14+.

**1. Install dependencies**

```bash
npm install
```

**2. Configure `.env`**

```bash
cp .env.example .env
# edit POSTGRES_HOST=localhost, POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB
```

**3. Create the database**

```bash
psql -U postgres -c "CREATE DATABASE workout_db;"
```

**4. Run migrations and seeds**

```bash
npm run build
npm run migration:run
npm run seed:exercises
```

**5. Start the app**

```bash
npm run start:dev    # watch mode
# or
npm run build && node dist/main.js
```

---

### Running tests

**With Docker Compose (recommended):**

```bash
# Build the test image once
docker compose --profile test build test

# Start Postgres (required for e2e)
docker compose up -d postgres

# Unit tests only
docker compose --profile test run --rm test npm test

# E2E tests only
docker compose --profile test run --rm test npm run test:e2e

# Full suite: lint + unit + e2e (what CI runs)
docker compose --profile test run --rm test
```

**Locally (requires a running Postgres):**

```bash
# Unit tests
npm test

# E2E tests
npm run test:e2e

# Lint + build check
npm run lint && npm run build
```

---

## API Documentation

All errors follow the same envelope:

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

`code` is always `UPPER_SNAKE_CASE`. Empty results return `200` with `data: []` and a `message` — never a `404`.

---

### POST `/users/:userId/workouts`

Log a single workout entry.

**Headers**

| Header | Required | Description |
|---|---|---|
| `Idempotency-Key` | No | 1–128 chars. Same key + same body → replayed response. Same key + different body → 422. |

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
| `date` | ISO 8601 with offset or `Z` | Required. Plain `2024-01-15` is rejected (timezone-ambiguous). |
| `exerciseName` | string 1–100 | Required. Auto-created if not seen before. |
| `sets` | array | Required, non-empty. At most 50 sets. |
| `sets[].reps` | integer | ≥ 1 |
| `sets[].weight` | number | ≥ 0, at most 2 decimal places |
| `sets[].unit` | string | Must exist in `units` table with `is_active = true` |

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

Log multiple entries atomically. If any entry fails validation, the entire request is rolled back.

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

**Response `201`** — array of created entries, in request order.

Error paths are precise: `entries[2].sets[0].unit` pinpoints the failing field.

---

### GET `/users/:userId/workouts`

Paginated workout history, newest first.

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `exerciseName` | string | — | Partial match, case-insensitive |
| `muscleGroup` | string | — | Exact match, case-insensitive |
| `from` | `YYYY-MM-DD` | — | Start of date range (inclusive) in `timezone` |
| `to` | `YYYY-MM-DD` | — | End of date range (inclusive) in `timezone` |
| `unit` | unit code | original | Convert all weights to this unit |
| `timezone` | IANA name | `UTC` | Timezone for date range interpretation |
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

**Notes on date filtering:**
- `from` and `to` are both inclusive. `from=2024-01-15&to=2024-01-15` returns everything logged on that local date in `timezone`.
- `from`-only: open-ended lower bound (≥ from). `to`-only: open-ended upper bound (≤ to).
- `from > to` → `400 INVALID_DATE_RANGE`.

---

### GET `/users/:userId/personal-records`

Returns the best set ever achieved per metric, optionally filtered to a date range.

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `exerciseName` | string | Yes | Exact match after normalization |
| `current` | `YYYY-MM-DD,YYYY-MM-DD` | No | Compute PRs over this range. Omit for all-time. |
| `previous` | `YYYY-MM-DD,YYYY-MM-DD` | No | Compare range. Only valid with `current`. |
| `unit` | unit code | No | Response unit. Default: original unit of the PR set. In compare mode: `kg`. |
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

`range` is `null` when no `current` is given (all-time). `records` is `null` with a `message` when no data matches.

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

**Metrics:**

| Metric | Formula |
|---|---|
| `maxWeight` | Highest `weight_kg` |
| `maxVolume` | Highest `reps × weight_kg` |
| `bestE1rm` | Highest Epley e1RM: `weight × (1 + reps / 30)` |

Tie-break: most recent (`performed_at DESC, id DESC`).

---

### GET `/exercises`

List exercises with optional filtering.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `search` | string | — | Partial name match, case-insensitive |
| `muscleGroup` | string | — | Exact match |
| `limit` | 1–500 | `100` | — |

**Response `200`** — array sorted by name, each `{ id, name, muscleGroup }`.

---

### GET `/units`

Returns all active units from the database.

**Response `200`**

```json
[
  { "code": "kg", "name": "Kilogram",  "factorToKg": "1.0000000000" },
  { "code": "lb", "name": "Pound",     "factorToKg": "0.4535923700" }
]
```

Adding a new unit requires only a database `INSERT` — no code change or redeploy needed.

---

### GET `/health`

```json
{ "status": "ok" }
```

---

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

## Database Schema

```
┌──────────────────────────────────────────────────────────────────┐
│  units                                                           │
│  code (PK) · name · factor_to_kg NUMERIC(18,10) · is_active     │
│  ──────────────────────────────────────────────────────────────  │
│  Seeded: kg = 1.0000000000, lb = 0.4535923700                   │
│  Adding a new unit = one INSERT, no code change                  │
└────────────────────────┬─────────────────────────────────────────┘
                         │ unit (FK)
┌────────────────────────▼─────────────────────────────────────────┐
│  workout_sets                                                     │
│  id · entry_id (FK) · set_index                                  │
│  reps INT · weight NUMERIC(10,2) · unit → units.code             │
│  weight_kg NUMERIC(10,3)   ← stored at write time, never updated │
│  ── generated columns (STORED) ───────────────────────────────── │
│  volume_kg = reps * weight_kg                                    │
│  e1rm_kg   = weight_kg * (1.0 + reps / 30.0)   (Epley)          │
│  ── denormalized ──────────────────────────────────────────────── │
│  user_id · exercise_id · performed_at                            │
│  (safe because data is insert-only — no UPDATE/DELETE)           │
│  ── indexes ────────────────────────────────────────────────────  │
│  (user_id, exercise_id, weight_kg DESC, performed_at DESC, id)   │
│  (user_id, exercise_id, volume_kg DESC, performed_at DESC, id)   │
│  (user_id, exercise_id, e1rm_kg DESC,  performed_at DESC, id)    │
│  (user_id, exercise_id, performed_at DESC)                       │
└────────────────────────┬─────────────────────────────────────────┘
                         │ entry_id (FK)
┌────────────────────────▼─────────────────────────────────────────┐
│  workout_entries                                                  │
│  id · user_id · exercise_id (FK) · performed_at TIMESTAMPTZ      │
│  ── indexes ────────────────────────────────────────────────────  │
│  (user_id, performed_at DESC, id DESC)  ← history keyset cursor  │
│  (user_id, exercise_id, performed_at DESC)                       │
└────────────────────────┬─────────────────────────────────────────┘
                         │ exercise_id (FK)
┌────────────────────────▼─────────────────────────────────────────┐
│  exercises                                                        │
│  id · name · name_normalized · muscle_group · created_at         │
│  ── indexes ────────────────────────────────────────────────────  │
│  UNIQUE btree on name_normalized                                  │
│  GIN trigram on name_normalized  ← partial name search           │
└──────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────┐
│  idempotency_keys                                                 │
│  (user_id, key) PK · request_hash · status                       │
│  response_status · response_body · expires_at (24h TTL)          │
│  ── index ──────────────────────────────────────────────────────  │
│  btree on expires_at  ← TTL cleanup sweep                        │
└──────────────────────────────────────────────────────────────────┘
```

---

## Design Decisions

### One row per set
Each individual set gets its own `workout_sets` row. This allows PR queries to scan sets directly with `ORDER BY metric DESC LIMIT 1`, without unpacking arrays. It also makes per-set unit conversion straightforward.

### Denormalized `workout_sets`
`user_id`, `exercise_id`, and `performed_at` are copied from `workout_entries` onto every `workout_sets` row. PR queries need all three to filter by user, exercise, and date range — without denormalization they would need a join. Since the API has **no update or delete endpoints**, the data is immutable and denormalization cannot go stale.

### Units are data, not code
Conversion factors live in the `units` table. `UnitService` reads the table at startup and caches it for 60 seconds. Adding support for a new unit (`stone`, `lbs per plate`, etc.) requires only:

```sql
INSERT INTO units (code, name, factor_to_kg, is_active)
VALUES ('stone', 'Stone', '6.3502931800', true);
```

No code change, no redeploy — the cache TTL is the only delay (at most 60 seconds).

**Important:** `factor_to_kg` must never be edited once a unit has stored data. `weight_kg` is computed at write time and stored; changing the factor would silently corrupt all historical values. To retire a unit, set `is_active = false`.

### Exact arithmetic with `decimal.js`
All weight, volume, and e1RM computations use `decimal.js`. Floating-point arithmetic (`number`) cannot represent values like `0.45359237` exactly and accumulates rounding error across conversions. All computed values are rounded to 3 decimal places (half-up) only at the final step before serialization.

### Keyset cursor pagination
History uses a compound cursor `(performed_at, id)` rather than `OFFSET`. With 50,000+ entries per user, `OFFSET n` requires the database to scan and discard the first `n` rows on every page — cost grows linearly with depth. Keyset pagination costs `O(log n)` regardless of page number, using the existing `(user_id, performed_at DESC, id DESC)` index. The `id` tiebreaker ensures stability when multiple entries share the same timestamp.

### Idempotency in PostgreSQL
The `idempotency_keys` table uses `(user_id, key)` as the primary key. The unique constraint makes the first `INSERT` the winner; concurrent inserts conflict and return `409`. The request body is hashed (SHA-256) and compared to detect payload mismatch (`422`). Idempotency is kept in PostgreSQL (not Redis) so it participates in the same transaction as the workout insert — no two-phase commit needed.

### Timezone handling
Dates are stored as `TIMESTAMPTZ` (UTC). Filter endpoints accept an IANA `timezone` parameter. A `from=2024-01-15&to=2024-01-15&timezone=Asia/Ho_Chi_Minh` query converts to the UTC half-open interval `[2024-01-14T17:00:00Z, 2024-01-15T17:00:00Z)`, using `Intl.DateTimeFormat` to compute the offset — no external date library needed. The half-open interval `[from midnight, to+1day midnight)` ensures the last day is always included, including across DST transitions.

---

## Performance Benchmarks

Measured with `EXPLAIN (ANALYZE, BUFFERS)` on `bench-heavy` (50,000 entries, ~175,000 sets). Second run used in each case (warm cache). Database: PostgreSQL 16, local dev machine.

### Query results: baseline vs. after index tuning

| Query | Scan type (baseline) | Before | Scan type (after) | After |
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

**H1 — Cursor OR-expansion fix** (`workout.service.ts`)

The keyset cursor predicate used OR-expansion:
```sql
(performed_at < :pat OR (performed_at = :pat AND id < :id))
```
Postgres could not use the `(user_id, performed_at DESC, id DESC)` index as a range bound — it had to scan from the start and filter 25k rows. Replacing with a ROW comparison:
```sql
ROW(performed_at, id) < ROW(:pat, :id)
```
allows the planner to treat it as a single index range condition → 36 ms → 0.42 ms.

**H2 — PR max-weight index** (migration `AddSetsWeightIndex`)

`CAST(weight_kg AS decimal)` in the ORDER BY prevented index use even though the cast is a no-op on a NUMERIC column. Added a covering index on `(user_id, exercise_id, weight_kg DESC, performed_at DESC, id DESC)` and removed the cast from `orderByExpr('maxWeight')` → 241 ms → 0.06 ms (index-only scan, LIMIT 1 returns immediately).

**H3 — Generated column `volume_kg`** (migrations `AddVolumeGeneratedColumn`, `AddVolumeIndex`)

The expression `reps * weight_kg` cannot be indexed without a generated column. Added:
```sql
volume_kg NUMERIC GENERATED ALWAYS AS (reps * weight_kg) STORED
```
plus a covering index, and updated `orderByExpr('maxVolume')` to `s.volume_kg` → 68 ms → 0.12 ms.

**H4 — Generated column `e1rm_kg`** (migrations `AddE1rmGeneratedColumn`, `AddE1rmIndex`)

Same approach for the Epley expression `weight_kg * (1.0 + reps / 30.0)`:
```sql
e1rm_kg NUMERIC GENERATED ALWAYS AS (weight_kg * (1.0 + reps / 30.0)) STORED
```
→ 20 ms → 0.10 ms.

**H5 — Trigram index (no change)**

The exercises table has 65 rows — too small for the planner to use the trigram GIN index. The 15 ms for partial name search is a Nested Loop over 50k entries with Memoize on the 65-row exercises lookup; acceptable for the query type and no further change is warranted.

---

## Trade-offs and What I Would Change at Scale

### What I would change at scale

**Authentication and multi-tenancy**
Currently `userId` is a path parameter with no authentication. At scale this would be replaced with a JWT or session token from an auth service, and `userId` would be extracted from the token — not from the path. Rate limiting per user would be essential.

**Exercise catalogue ownership**
Exercises are auto-created on first log by name. At scale a user searching "bench press" might see "Bench Press", "bench press", "bench", or "BP" as separate exercises — there is no deduplication. The right model at scale is a canonical exercise catalogue (admin-managed) with a `user_exercise_id` allowing custom overrides, and a fuzzy-match suggestion UI on the client side.

**`GET /exercises` has no cursor pagination**
The endpoint uses a simple `LIMIT` without keyset pagination. With a large open-platform catalogue this could grow unbounded. At scale it would need a cursor like the history endpoint.

**Partitioning `workout_entries` by user**
With millions of users, a single `workout_entries` table becomes a hot table for inserts. Partitioning by `user_id` hash (or range) would keep each partition small and reduce index contention. TypeORM has limited partition support; migrating to raw SQL or a query builder with partition awareness would be needed.

**Separate read replicas for PR queries**
PR queries are read-heavy aggregations and could be routed to a PostgreSQL read replica. The write path (log workout) stays on the primary. At very high read traffic the replica would offload the primary significantly.

**Background PR recalculation**
Currently PRs are computed on every read. An alternative is to store the current PR per user+exercise in a materialized table and update it after each write. At scale this trades read latency for write latency and allows the history endpoint to include "is this a new PR?" flags per set.

**Idempotency key cleanup**
Expired idempotency keys are overwritten on the next request with the same key (no background job needed for correctness). At very high write volume, the `idempotency_keys` table would grow large. A background sweep job or partitioning by `expires_at` would keep it bounded.

### Known trade-offs in the current implementation

| Trade-off | Reason | What would change |
|---|---|---|
| UTC storage, local timezone only at query time | Simplest model for multi-timezone users. Avoids storing offsets that could change (DST, region changes). | At scale: also store the original local offset for display purposes. |
| e1RM uses Epley formula for all rep ranges, including reps = 1 | Epley is widely used; applying it at reps = 1 gives `weight × (31/30) ≈ weight × 1.033`, a slight overestimate. | At scale: allow the formula to be parameterized or selected per athlete. |
| `factor_to_kg` is immutable once data exists | Protects historical `weight_kg` values. | At scale: a migration job to recompute `weight_kg` for all affected sets would be safe with the right tooling. |
| No soft-delete or audit trail | Out of scope. | At scale: add `deleted_at`, keep the original data, and expose a delete endpoint for GDPR compliance. |
