# Plan: Phase 7 Step 1 — Benchmark seed script

## Context

Phases 1–6 are done. Phase 7 adds performance measurement. Step 1 is the seed script
that populates the dev database with a large realistic dataset so `EXPLAIN ANALYZE` can
be run against real data volumes. The script must be deterministic, fast, and safe to
re-run.

---

## Files to create / modify

| Action | Path |
|--------|------|
| Create | `src/database/seeds/seed-benchmark.ts` |
| Modify | `src/database/seeds/exercises.seed.json` — append 30 exercises (60 total) |
| Modify | `package.json` — add `seed:benchmark` script |

---

## Step 1 — Extend the exercise catalogue to 60

Currently 30 entries. Add 30 more with shared words so partial-match queries hit
multiple rows ("bench", "squat", "press", "deadlift" each return several results):

| Muscle group | New exercises |
|---|---|
| legs | Goblet Squat, Bulgarian Split Squat, Sumo Deadlift, Hip Thrust, Walking Lunge, Hack Squat, Box Jump |
| back | T-Bar Row, Chest-Supported Row, Meadows Row, Rack Pull, Back Extension, Cable Row |
| chest | Decline Bench Press, Close-Grip Bench Press, Incline Dumbbell Press, Dumbbell Fly, Pec Deck, Dips |
| shoulders | Arnold Press, Dumbbell Front Raise, Cable Lateral Raise, Rear Delt Fly, Upright Row |
| biceps | Cable Curl, Preacher Curl, Concentration Curl |
| triceps | Tricep Kickback, Cable Overhead Tricep Extension, Diamond Push Up |
| core | Ab Wheel, Russian Twist, Dead Bug, Pallof Press, Cable Crunch |

These are appended to `exercises.seed.json` so `seed:exercises` also picks them up.

---

## Step 2 — PRNG

Xorshift32 — no new dependency:

```typescript
function makeRng(seed: number) {
  let s = (seed >>> 0) || 1;
  return (): number => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return (s >>> 0) / 0xFFFFFFFF; // [0, 1)
  };
}
```

`--seed <n>` from argv, default `42`. Same seed → identical rows, every run.

---

## Step 3 — Dataset shape

### Users

| User ID | Entries | Avg sets/entry | ~workout_sets rows |
|---------|---------|----------------|-------------------|
| `bench-heavy` | 50,000 | 3.5 | ~175,000 |
| `bench-user-01` … `bench-user-20` | 500 each | 3.5 | ~1,750 each |

### Exercise popularity weights

Top 5 exercises (Barbell Bench Press, Barbell Back Squat, Barbell Deadlift, Overhead
Press, Barbell Row) → 40% of picks. Next 15 → 35%. Remaining 40 → 25%.
Implemented as a weighted alias table built once from the PRNG seed.

### Sets per entry

Draw from `[1, 1, 2, 3, 3, 4, 4, 4, 5, 5, 6]` (avg ≈ 3.5) using PRNG index.

### performed_at spread

- Range: 2021-01-01 to 2024-12-31 (4 years = 1,461 days).
- For 95% of entries: random day in range, time 06:00–21:00 UTC.
- For 5% of entries: pick a date already used by a previous entry (forces shared
  `performed_at`, exercises keyset id tiebreaker).

### Weight / unit generation

| Decision | Detail |
|---|---|
| Unit split | `rand() < 0.6` → `'kg'`, else `'lb'` |
| Weight = 0 | 3% of sets (bodyweight exercises) |
| kg values | Pick from `[20, 22.5, 25, …, 200]` (2.5 steps) + occasional `+0.25` |
| lb values | Pick from `[45, 50, 55, …, 405]` (5 steps) + occasional `+2.5` |
| Reps | Uniform random integer `[1, 15]` |

### weight_kg computation

Reuse exact production formula — no reimplementation:

```typescript
import Decimal from 'decimal.js';
// unitMap: code → factorToKg string, read from units table
const weightKg = new Decimal(weight)
  .mul(unitMap[unit])
  .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
  .toString();
```

---

## Step 4 — Batch INSERT strategy

Postgres limit: **65,535 bind parameters per statement**.

### workout_entries

Columns: `id`, `user_id`, `exercise_id`, `performed_at` = **4 params/row**
(`created_at` defaults to `NOW()`)
→ Batch size: **1,000 rows** (4,000 params — well under limit)

### workout_sets

Columns: `id`, `entry_id`, `set_index`, `reps`, `weight`, `unit`, `weight_kg`,
`user_id`, `exercise_id`, `performed_at` = **10 params/row**
→ Batch size: **500 rows** (5,000 params — well under limit)

### UUID generation

Use `crypto.randomUUID()` (Node.js built-in) in-app before inserting. Entry IDs
are known at set-generation time, so sets reference them without depending on
`RETURNING` order.

### Transaction scope

One transaction per user (entries + sets together). Heavy user: ~50 entry batches
+ ~350 set batches. Inside the transaction, set
`SET LOCAL statement_timeout = 0` and `SET LOCAL idle_in_transaction_session_timeout = 0`
so session-level timeouts cannot abort the seed. No sub-transaction chunking
(see "Decision: transaction scope" below).

---

## Step 5 — Script flow

```
1.  Parse argv: --reset, --seed N (default 42)
2.  Guard: refuse if NODE_ENV === 'production'
3.  AppDataSource.initialize()
4.  Load units → Map<code, factorToKg>  (SELECT * FROM units WHERE is_active = true)
5.  Load exercises → { id, nameNormalized }[]
6.  If --reset:
      DELETE FROM workout_sets   WHERE user_id LIKE 'bench-%'
      DELETE FROM workout_entries WHERE user_id LIKE 'bench-%'
7.  Check existing:
      SELECT COUNT(*) FROM workout_entries WHERE user_id = 'bench-heavy'
      If count > 0 and no --reset → print warning, exit 0  (idempotent)
8.  Init PRNG with seed
9.  For each user (bench-heavy, then bench-user-01..20):
      a. Generate all entry rows in memory
         (UUID, userId, exerciseId, performedAt — using PRNG + popularity weights)
      b. Generate all set rows in memory
         (UUID, entryId, setIndex, reps, weight, unit, weightKg, userId, exerciseId, performedAt)
      c. BEGIN transaction
           Batch INSERT entries  (1,000 rows/batch)
           Batch INSERT sets     (500 rows/batch)
         COMMIT
      d. Print "  bench-heavy: 50000 entries, 174832 sets  (12.3s)"
10. ANALYZE workout_entries, workout_sets
11. Print totals + total elapsed
12. Assert: bench-heavy entries === 50000
            each bench-user-XX entries === 500
13. AppDataSource.destroy()
```

---

## Step 6 — package.json addition

```json
"seed:benchmark": "ts-node src/database/seeds/seed-benchmark.ts"
```

Flags passed via npm: `npm run seed:benchmark -- --reset --seed 123`

---

## Verification

```bash
# First run
npm run seed:benchmark

# Second run — must print "already seeded" and exit without duplicates
npm run seed:benchmark

# Reset and re-seed
npm run seed:benchmark -- --reset

# Check counts
psql -c "SELECT user_id, COUNT(*) FROM workout_entries
         WHERE user_id LIKE 'bench-%'
         GROUP BY user_id ORDER BY user_id;"
# bench-heavy → 50000, bench-user-01..20 → 500 each

psql -c "SELECT COUNT(*) FROM workout_sets WHERE user_id = 'bench-heavy';"
# ~175000
```

---

## Decision: transaction scope

**Question:** The heavy user's entries + sets are planned as one transaction per
user. For `bench-heavy` that is ~175k set rows (~350 batches of 500). Should this
stay as one transaction per user, or be broken into chunks (e.g. 5,000 entries at
a time) for environments with shorter connection timeouts?

**Decision:** Keep **one transaction per user**. Do not chunk.

**Reasoning:**

- **Volume is small for Postgres.** ~225k rows (~50k entries + ~175k sets) in one
  transaction is routine; WAL and lock overhead at this size is negligible on a
  dev database. Expected runtime is seconds to tens of seconds, not minutes.
- **The timeouts that matter don't fire during active work.**
  `idle_in_transaction_session_timeout` only triggers when the transaction is idle
  between statements; the script sends batches back-to-back. `statement_timeout`
  applies per statement, and one batch of 500 rows finishes in milliseconds.
  Both are additionally disabled with `SET LOCAL` inside the transaction (Step 4).
- **Atomicity keeps the script simple and safe to re-run.** A user is either fully
  seeded or not seeded at all, so there is no half-written state to detect or
  clean up. Chunking would allow a user to be partially seeded, which the
  idempotency check (step 7 of the script flow) would then need to handle.
- **Memory is fine.** All rows for one user are generated in memory before
  `BEGIN`; ~175k small objects is a few tens of MB in Node.

**When to revisit:** only if the script is ever run against an environment where
a proxy or pooler (e.g. PgBouncer in transaction mode, a cloud load balancer)
enforces a hard wall-clock limit on transactions. In that case, chunk `bench-heavy`
into sub-transactions of 5,000 entries (with their sets), and change the
idempotency check to compare per-user counts against the expected totals instead
of `COUNT(*) > 0`.
