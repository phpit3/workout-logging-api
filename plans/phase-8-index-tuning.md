# Plan: Phase 8 — Index tuning from EXPLAIN ANALYZE

## Context

Phase 7 (benchmark seed) is complete: `bench-heavy` has 50,000 entries and ~175,000
sets. Phase 8 captures baseline EXPLAIN ANALYZE measurements, then applies one index
change at a time — stopping for engineer review after each.

---

## Critical files

| File | Role |
|------|------|
| `src/modules/workouts/workout.service.ts` | History query — keyset cursor, date filter, search |
| `src/modules/personal-records/personal-records.service.ts` | PR queries — `orderByExpr()` uses cast expressions |
| `src/database/migrations/` | New migrations for generated columns and indexes |

### Existing indexes

```
idx_entries_user_performed         ON workout_entries(user_id, performed_at DESC, id DESC)
idx_entries_user_exercise          ON workout_entries(user_id, exercise_id)
idx_sets_user_exercise_performed   ON workout_sets(user_id, exercise_id, performed_at DESC, id DESC)
idx_exercises_name_normalized_trgm ON exercises USING gin(name_normalized gin_trgm_ops)
idx_idempotency_expires            ON idempotency_keys(expires_at)
```

### Key query patterns

**History keyset cursor** (`workout.service.ts`):
```sql
WHERE e.user_id = :uid
  AND (e.performedAt < :cursorPat OR (e.performedAt = :cursorPat AND e.id < :cursorId))
ORDER BY e.performed_at DESC, e.id DESC  LIMIT :limit
```

**PR sort expressions** (`personal-records.service.ts`, `orderByExpr()`):
```
maxWeight: CAST(s.weight_kg AS decimal)
maxVolume: (s.reps * CAST(s.weight_kg AS decimal))
bestE1rm:  (CAST(s.weight_kg AS decimal) * (1.0 + s.reps / 30.0))
```
All three are expressions → no existing index can satisfy ORDER BY without a sort step.

---

## Step 1 — Baseline measurements (no code changes)

Run each query with `EXPLAIN (ANALYZE, BUFFERS)` twice, discard first run, record second.

### Commands

```sql
SET work_mem = '64MB';

-- 1. History: first page
EXPLAIN (ANALYZE, BUFFERS) SELECT e.id, e.performed_at FROM workout_entries e
WHERE e.user_id = 'bench-heavy' ORDER BY e.performed_at DESC, e.id DESC LIMIT 20;

-- 2. History: deep page (cursor mid-dataset)
EXPLAIN (ANALYZE, BUFFERS) SELECT e.id, e.performed_at FROM workout_entries e
WHERE e.user_id = 'bench-heavy'
  AND (e.performed_at < '2023-01-01 12:00:00'
       OR (e.performed_at = '2023-01-01 12:00:00' AND e.id < 'aaaaaaaa-0000-0000-0000-000000000000'))
ORDER BY e.performed_at DESC, e.id DESC LIMIT 20;

-- 3. History: date range
EXPLAIN (ANALYZE, BUFFERS) SELECT e.id, e.performed_at FROM workout_entries e
WHERE e.user_id = 'bench-heavy'
  AND e.performed_at >= '2023-01-01' AND e.performed_at < '2024-01-01'
ORDER BY e.performed_at DESC, e.id DESC LIMIT 20;

-- 4. History: partial exercise name
EXPLAIN (ANALYZE, BUFFERS)
SELECT e.id, ex.name_normalized FROM workout_entries e
JOIN exercises ex ON ex.id = e.exercise_id
WHERE e.user_id = 'bench-heavy' AND ex.name_normalized ILIKE '%squat%'
ORDER BY e.performed_at DESC, e.id DESC LIMIT 20;

-- 5. History: muscle group filter
EXPLAIN (ANALYZE, BUFFERS)
SELECT e.id, ex.muscle_group FROM workout_entries e
JOIN exercises ex ON ex.id = e.exercise_id
WHERE e.user_id = 'bench-heavy' AND ex.muscle_group = 'legs'
ORDER BY e.performed_at DESC, e.id DESC LIMIT 20;

-- 6. PR: max weight
EXPLAIN (ANALYZE, BUFFERS)
SELECT s.id, CAST(s.weight_kg AS decimal) FROM workout_sets s
WHERE s.user_id = 'bench-heavy'
  AND s.exercise_id = (SELECT id FROM exercises WHERE name_normalized = 'barbell back squat')
ORDER BY CAST(s.weight_kg AS decimal) DESC, s.performed_at DESC, s.id DESC LIMIT 1;

-- 7. PR: max volume
EXPLAIN (ANALYZE, BUFFERS)
SELECT s.id, (s.reps * CAST(s.weight_kg AS decimal)) FROM workout_sets s
WHERE s.user_id = 'bench-heavy'
  AND s.exercise_id = (SELECT id FROM exercises WHERE name_normalized = 'barbell back squat')
ORDER BY (s.reps * CAST(s.weight_kg AS decimal)) DESC, s.performed_at DESC, s.id DESC LIMIT 1;

-- 8. PR: best e1RM
EXPLAIN (ANALYZE, BUFFERS)
SELECT s.id, (CAST(s.weight_kg AS decimal) * (1.0 + s.reps / 30.0)) FROM workout_sets s
WHERE s.user_id = 'bench-heavy'
  AND s.exercise_id = (SELECT id FROM exercises WHERE name_normalized = 'barbell back squat')
ORDER BY (CAST(s.weight_kg AS decimal) * (1.0 + s.reps / 30.0)) DESC, s.performed_at DESC, s.id DESC LIMIT 1;

-- 9. PR: compare (date-bounded — same as 6–8 with AND s.performed_at >= '2023-01-01' AND < '2024-01-01')
```

### Report table

```
| Query                         | Scan type | Exec ms | Shared hits | Shared reads | Rows removed |
|-------------------------------|-----------|---------|-------------|--------------|--------------|
| 1. History first page         |           |         |             |              |              |
| 2. History deep page (cursor) |           |         |             |              |              |
| 3. History date range         |           |         |             |              |              |
| 4. History partial name       |           |         |             |              |              |
| 5. History muscle group       |           |         |             |              |              |
| 6. PR max weight              |           |         |             |              |              |
| 7. PR max volume              |           |         |             |              |              |
| 8. PR best e1RM               |           |         |             |              |              |
| 9. PR compare (date-bounded)  |           |         |             |              |              |
```

**Stop here — show the engineer the completed table before proceeding.**

---

## Step 2 — Hypotheses and candidate changes (one at a time)

After each change: `ANALYZE` affected table → re-run query → update table →
`npm run lint && npm run build && npm test && npm run test:e2e` → stop for review.

### H1 — Cursor OR-expansion (affects queries 1 & 2)

**Hypothesis:** The OR predicate prevents the planner from treating the cursor as a
simple range bound on `idx_entries_user_performed`. ROW comparison syntax may allow it.

**Change (query only, no migration):**
```typescript
// workout.service.ts — replace OR expansion with ROW comparison
qb.andWhere(
  'ROW(e.performedAt, e.id) < ROW(:cursorPat, :cursorId)',
  { cursorPat: new Date(performedAt), cursorId: id },
);
```

**Files:** `src/modules/workouts/workout.service.ts`

---

### H2 — PR max-weight plain column index (query 6)

**Hypothesis:** `weight_kg` is NUMERIC; `CAST(... AS decimal)` is a no-op but the
planner sees an expression and can't use a plain index. A multi-column index on the
sort columns may allow index scan + LIMIT 1.

**Change:** New migration:
```sql
CREATE INDEX idx_sets_user_exercise_weight
  ON workout_sets(user_id, exercise_id, weight_kg DESC, performed_at DESC, id DESC);
```
Update `orderByExpr('maxWeight')` from `'CAST(s.weight_kg AS decimal)'` to `'s.weight_kg'`.

**Files:** new migration, `src/modules/personal-records/personal-records.service.ts`

---

### H3 — Generated column for volume (query 7)

**Hypothesis:** `(reps * weight_kg)` requires a generated column to be indexable.

**Change:** Two migrations:
```sql
-- migration 1
ALTER TABLE workout_sets
  ADD COLUMN volume_kg NUMERIC GENERATED ALWAYS AS (reps * weight_kg) STORED;

-- migration 2
CREATE INDEX idx_sets_user_exercise_volume
  ON workout_sets(user_id, exercise_id, volume_kg DESC, performed_at DESC, id DESC);
```
Update `orderByExpr('maxVolume')` to `'s.volume_kg'`.

**Files:** new migrations, `src/modules/personal-records/personal-records.service.ts`

---

### H4 — Generated column for e1RM (query 8)

**Hypothesis:** Same as H3 for the Epley expression.

**Change:** Two migrations:
```sql
-- migration 1
ALTER TABLE workout_sets
  ADD COLUMN e1rm_kg NUMERIC GENERATED ALWAYS AS (weight_kg * (1.0 + reps / 30.0)) STORED;

-- migration 2
CREATE INDEX idx_sets_user_exercise_e1rm
  ON workout_sets(user_id, exercise_id, e1rm_kg DESC, performed_at DESC, id DESC);
```
Update `orderByExpr('bestE1rm')` to `'s.e1rm_kg'`.

**Files:** new migrations, `src/modules/personal-records/personal-records.service.ts`

---

### H5 — Trigram index for exercise search (query 4)

**Observation:** `idx_exercises_name_normalized_trgm` exists but exercises table is
only 65 rows — too small for the planner to use it. Baseline will confirm. Act only
if the scan shows unexpected cost (e.g., large nested-loop cost on entries).
No pre-planned change.

---

## Verification

After all approved changes:
```bash
npm run lint && npm run build && npm test && npm run test:e2e

psql -c "SELECT indexname FROM pg_indexes
         WHERE tablename IN ('workout_sets','workout_entries') ORDER BY 1;"

psql -c "SELECT column_name, generation_expression
         FROM information_schema.columns
         WHERE table_name = 'workout_sets' AND generation_expression IS NOT NULL;"
```
