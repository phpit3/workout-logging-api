# Plan: Phase 6 — Test suite

## Context

Phases 1–5 are implemented. Phase 6 adds the full test suite required by CLAUDE.md §6
and DESIGN.md §2 (commit `test: unit tests for converter/epley/timezone/PR` →
`test: e2e for endpoints` → `test: edge cases`). The user has refined this into 10
smaller commits (one module at a time), each reviewed before the next begins.

Sources used for this plan: `docs/DESIGN.md`, `CLAUDE.md` (§6 especially), `CLAUDE.md`
§3 directory structure. No src/ code was consulted when writing the test cases or
expected values below.

---

## Step 1 — Test plan (derived from spec only, no src/ read)

For every case: **how the code could be wrong**, the test name, and the expected value
with arithmetic shown. All expected values come from the formulas in DESIGN.md §1.3.
None are derived from the implementation.

---

### A. Unit conversion (DESIGN.md §1.3, CLAUDE.md §6)

**Formula (spec):** `weight_kg = weight × factor_to_kg` (stored, 3 dp ROUND_HALF_UP).
Returning in another unit: `weight_kg / factor_to_kg(target)` (3 dp ROUND_HALF_UP).
If requested unit == original unit → return stored value as-is, no division
(DESIGN.md §1.3 "Response unit").

**How it could be wrong:** using float arithmetic instead of Decimal; wrong rounding
mode (ROUND_DOWN instead of ROUND_HALF_UP); always converting through kg even when
the requested unit equals the original unit (rounding drift).

| Test | Arithmetic | Expected |
|------|-----------|---------|
| 135 lb → weight_kg | `135 × 0.45359237 = 61.23496995`; 4th decimal = `9` ≥ 5 → round up | `"61.235"` |
| 61.235 kg → lb (round trip) | `61.235 / 0.45359237 = 135.0000662…`; 4th decimal = `0` < 5 | `"135.000"` |
| Requested unit == original unit | Returns stored weight as-is — no division | `"135"` (the string stored at write time) |
| 1 stone × 6.35029318 → weight_kg | `1 × 6.35029318 = 6.35029318`; 4th decimal = `2` < 5 | `"6.350"` |
| 100 kg → lb | `100 / 0.45359237 = 220.4622…`; 4th decimal = `6` ≥ 5 → round up | `"220.462"` |
| weight = 0, any unit | `0 × factor = 0` | `"0.000"` |

---

### B. Epley e1RM (DESIGN.md §1.3)

**Formula (spec):** `e1RM = weight × (1 + reps / 30)`. Formula kept as-is for reps = 1.

**How it could be wrong:** integer division `reps / 30` (should be real division); applying
rounding before multiplying; `weight = 0` producing NaN.

| Test | Arithmetic | Expected (3 dp) |
|------|-----------|-----------------|
| 90 kg × 8 reps | `90 × (1 + 8/30) = 90 × 38/30 = 3420/30 = 114` exactly | `114.000` |
| 100 kg × 1 rep | `100 × (1 + 1/30) = 100 × 31/30 = 103.333…`; 4th decimal = `3` | `103.333` |
| 0 kg × 10 reps | `0 × (1 + 10/30) = 0` | `0.000` |
| 50 kg × 30 reps | `50 × (1 + 30/30) = 50 × 2 = 100` exactly | `100.000` |

---

### C. Volume and PR selection (DESIGN.md §1.3, CLAUDE.md §6)

**Formula (spec):** volume = `reps × weight_kg` (per set). PRs: max weight, max volume,
best e1RM — each is the best set by that metric across all sets for the user+exercise.
PR tie-break: `ORDER BY metric DESC, performed_at DESC, id DESC` (most recent, then
highest id).

**How it could be wrong:** computing volume in the response unit instead of weight_kg;
using ASC instead of DESC for the tie-break; breaking ties by `performed_at` only
(ignoring id — matters when two sets share the exact same timestamp, e.g. bulk log).

Sets (all in kg):

| Set | weight_kg | reps | volume | e1RM |
|-----|----------|------|--------|------|
| A   | 100       | 1    | `100×1 = 100` | `103.333` |
| B   | 90        | 8    | `90×8 = 720`  | `114.000` |

Expected PR winners: **maxWeight = A** (100 > 90); **maxVolume = B** (720 > 100);
**bestE1rm = B** (114 > 103.333).

**Tie-break tests** (CLAUDE.md §6 — "PR tie-break"):
- Sets A and C both have weight_kg = 100, reps = 1; C performed *after* A (`performed_at(C) > performed_at(A)`) → **C wins** maxWeight
- Sets A and C: same weight_kg, same `performed_at`, C has a lexicographically larger `id` → **C wins** (id tiebreaker)

---

### D. PR compare delta (DESIGN.md §1.7.2, §1.3)

**Spec:** delta = current value − previous value (absolute). Percent = absolute / previous
value × 100, rounded to 2 dp. If previous period has no record → delta = null. If
previous value = 0 → percent = null.

**How it could be wrong:** subtracting in the wrong order (previous − current); dividing
by current instead of previous for percent; not returning null when previous is empty.

| Test | Arithmetic | Expected |
|------|-----------|---------|
| current bestE1rm=114, previous=103.333 | `abs = 114 − 103.333 = 10.667`; `% = 10.667/103.333×100 = 10.3225…` → 2 dp | `{absolute:"10.667", percent:10.32}` |
| previous period empty | — | `delta: null` for that metric |
| previous value = 0 | `abs = current − 0 = current`; % = cannot divide | `{absolute:"...", percent:null}` |
| current period empty, previous has data | — | `delta: null` |

---

### E. Timezone ranges (DESIGN.md §1.4, CLAUDE.md §6)

**Spec:** `from`/`to` as `YYYY-MM-DD` → half-open interval `[from 00:00 tz, (to + 1 day)
00:00 tz)` in UTC. Invalid IANA timezone → 400 `INVALID_TIMEZONE`.

**How it could be wrong:** using closed interval (drops last day); getting DST offset
wrong (25-hour day becomes 24); not handling `+07:00` offsets; not validating IANA names.

| Test | Arithmetic | Expected UTC range |
|------|-----------|-------------------|
| `from=2024-01-15, to=2024-01-15, tz=UTC` | midnight UTC both sides | `[2024-01-15T00:00:00.000Z, 2024-01-16T00:00:00.000Z)` |
| `from=2024-01-15, to=2024-01-15, tz=Asia/Ho_Chi_Minh` (+7, no DST) | `00:00+07:00 = 17:00Z prev day`; `+1 day 00:00+07:00 = 17:00Z` | `[2024-01-14T17:00:00.000Z, 2024-01-15T17:00:00.000Z)` |
| `from=2026-11-01, to=2026-11-01, tz=America/New_York` (DST ends, 25-hour day) | Nov 1 00:00 EDT (UTC−4) = `2026-10-31T04:00Z`; Nov 2 00:00 EST (UTC−5) = `2026-11-02T05:00Z`; span = **25 h** | `[2026-10-31T04:00:00.000Z, 2026-11-02T05:00:00.000Z)` |
| Last day inclusive: workout at `to 23:59:59 local` (Ho Chi Minh) | `2024-01-15T16:59:59Z` < `end=2024-01-15T17:00:00Z` | workout **included** |
| Multi-day `from=2024-01-13, to=2024-01-15, tz=UTC` | — | `[2024-01-13T00:00Z, 2024-01-16T00:00Z)` (72 h) |
| `timezone = 'Mars/Olympus'` | invalid IANA | 400 `INVALID_TIMEZONE` |
| `timezone = 'UTC'` | always valid (default) | no error |

---

### F. Cursor encode/decode (DESIGN.md §1.6, §1.7.1)

**Spec:** keyset cursor on `(performed_at DESC, id DESC)`, encoded as opaque string.
Corrupt cursor → 400 `INVALID_CURSOR`.

**How it could be wrong:** using standard base64 (not URL-safe); changing JSON field names;
not throwing on truncated/invalid input; accepting payloads with wrong types.

| Test | Input | Expected |
|------|-------|---------|
| Round-trip | `{performedAt: '2024-01-15T10:00:00.000Z', id: 'abc-123'}` | Decoded object equals original |
| Malformed string | `'not!!valid@@'` | 400 `INVALID_CURSOR` |
| Valid base64url, wrong JSON keys | `base64url('{"foo":"bar"}')` | 400 `INVALID_CURSOR` |
| Missing `id` field | `base64url('{"performedAt":"2024-01-15T10:00:00.000Z"}')` | 400 `INVALID_CURSOR` |

---

### G. Idempotency request hash (DESIGN.md §1.5, CLAUDE.md §6)

**Spec:** "Same key + same payload hash → replay the stored response." Hash must be
independent of JSON key order so that two syntactically different but semantically
identical payloads produce the same hash.

**How it could be wrong:** hashing the raw JSON string instead of a canonical
representation — `{"a":1,"b":2}` and `{"b":2,"a":1}` would hash differently.

**Test:** send two requests with the same `Idempotency-Key` and logically identical
payloads but different JSON key ordering → second request should replay (201, same
response body), not create a new record.

---

## Step 1 — Spec/Implementation disagreements (found after reading src/)

The following divergences from DESIGN.md were identified by reading the implementation.
**None are fixed now.** Each will surface as a failing test; at that point I'll stop,
report the bug, and wait for a `fix:` commit.

### D1 ⚠️ Exception filter loses ValidationPipe field-level error details
**File:** `src/common/errors/exception.filter.ts`
The filter returns `details: []` unconditionally for all `HttpException` instances.
NestJS `ValidationPipe` errors carry per-field messages, but the filter discards them.
**Spec §1.7.3:** `details[].{path, message}` for every validation error. Tests that
assert `details[0].path` on DTO violations (negative reps, bad date, etc.) will fail.

### D2 ⚠️ Bulk entries > 50 throws `VALIDATION_ERROR`, not `BULK_LIMIT_EXCEEDED`
**File:** `src/modules/workouts/dto/log-workout-bulk.dto.ts`
The DTO's `@ArrayMaxSize(50)` decorator triggers DTO validation failure → `VALIDATION_ERROR`.
**Spec §1.7.3:** more than 50 entries → `400 BULK_LIMIT_EXCEEDED`.

### D3 ⚠️ `getSimple` returns `range: null` even when a range was requested with no data
**File:** `src/modules/personal-records/personal-records.service.ts`
When a date range is specified via `current` but no data exists, the response returns
`range: null` instead of echoing back the requested date range.
**Spec §1.7.2:** `range: { from, to } or null (all time)` — null means "all time", not
"no data". When a range was given, the response should reflect it.

### D4 ⚠️ `getHistory` treats `from`-only (no `to`) as a single-day filter
**File:** `src/modules/workouts/workout.service.ts`
When only `from` is provided, the implementation uses `to = from` (single day).
**Spec §1.7.1:** "apply only the bound that is present" — `from`-only should return
all entries from that date onward with no upper bound.

### D5 (Low) Compare mode omits `message` when no data found
**File:** `src/modules/personal-records/personal-records.service.ts`
When the exercise doesn't exist in compare mode, both records are null but no `message`
field is returned. Simple mode correctly returns `message: 'No personal records found'`.

---

## Step 2 — Implementation: 10 commits

Work one commit at a time; stop after each for review. If a test exposes D1–D5 (or a
new bug), write the failing test, stop, and report before continuing.

### Files to create

```
test/unit/conversion.spec.ts
test/unit/epley.spec.ts
test/unit/pr-selection.spec.ts
test/unit/timezone.spec.ts
test/unit/cursor.spec.ts
test/unit/idempotency-hash.spec.ts
test/e2e/log.e2e-spec.ts
test/e2e/history.e2e-spec.ts
test/e2e/personal-records.e2e-spec.ts
test/e2e/catalog.e2e-spec.ts
test/e2e/edge-cases.e2e-spec.ts
test/e2e/concurrency.e2e-spec.ts
```

Read the existing test harness in `test/` before writing any e2e file.

---

### Commit 1 — `test: unit tests for unit conversion and rounding`

`test/unit/conversion.spec.ts`

Use `decimal.js` directly — apply the formula `weight × factor_to_kg`, rounded half-up
to 3 decimals. Do not import or reference any src/ module.

Tests:
- `135 × 0.45359237 → "61.235"` (comment: `61.23496995`, 4th dp = 9 → round up)
- `61.235 / 0.45359237 → "135.000"` (round trip; comment: `135.0000662…`)
- Same unit as original → stored string returned unchanged (no division applied)
- `1 × 6.35029318 → "6.350"` (stone, comment: 4th dp = 2 < 5 → round down)
- `100 / 0.45359237 → "220.462"` (comment: `220.4622…`, 4th dp = 6 → round up)
- `0 → "0.000"` for any unit

---

### Commit 2 — `test: unit tests for Epley and PR selection`

`test/unit/epley.spec.ts`

Import the Epley pure function from `src/common/pr/epley.ts` (CLAUDE.md §3 —
pure computations live there, no DB dependency).

- `epley('90', 8)` rounded to 3 dp → `"114.000"` ← `90 × 38/30 = 114` exactly
- `epley('100', 1)` rounded to 3 dp → `"103.333"` ← `100 × 31/30`
- `epley('0', 5)` rounded to 3 dp → `"0.000"`
- `epley('50', 30)` rounded to 3 dp → `"100.000"` ← `50 × 2`

`test/unit/pr-selection.spec.ts`

Verify the pure metric computations (not DB ordering). Create mock WorkoutSet-like
objects with `weightKg` and `reps` and assert:
- maxWeight formula: Set A (weight_kg=100) > Set B (weight_kg=90) → A is the winner
- maxVolume formula: `90×8=720` > `100×1=100` → B is the winner
- bestE1rm formula: `epley(90,8)=114` > `epley(100,1)=103.333` → B is the winner
- Tie-break values: for two sets with the same metric value, assert that a later
  `performedAt` timestamp produces a higher sort key; and that for equal `performedAt`,
  a lexicographically higher `id` produces a higher sort key (documents the ORDER BY
  spec; actual DB behavior verified in e2e)

---

### Commit 3 — `test: unit tests for timezone range`

`test/unit/timezone.spec.ts`

Import the timezone utility from `src/common/time/timezone.util.ts`.

- UTC baseline: start = `2024-01-15T00:00:00.000Z`, end = `2024-01-16T00:00:00.000Z`
- Asia/Ho_Chi_Minh (+7): start = `2024-01-14T17:00:00.000Z`, end = `2024-01-15T17:00:00.000Z`
- America/New_York DST end (2026-11-01, 25-hour day):
  start = `2026-10-31T04:00:00.000Z`, end = `2026-11-02T05:00:00.000Z`; assert span = 25 h
- Last day inclusive: timestamp `2024-01-15T16:59:59.000Z` (= `to 23:59:59` in Ho Chi
  Minh) must satisfy `>= start` AND `< end`
- Multi-day `from=2024-01-13, to=2024-01-15, UTC`: span = 72 h (3 full days)
- `'Mars/Olympus'` → throws with code `INVALID_TIMEZONE`
- `'UTC'` and `'America/New_York'` → no throw

---

### Commit 4 — `test: unit tests for cursor and request hash`

`test/unit/cursor.spec.ts`

Import cursor functions from `src/common/pagination/cursor.ts`.

- Round-trip: encode then decode returns `{performedAt: '2024-01-15T10:00:00.000Z', id: 'abc-123'}`
- `'not!!valid@@'` → `AppError` with code `INVALID_CURSOR`
- `base64url('{"foo":"bar"}')` (valid base64, wrong fields) → `INVALID_CURSOR`
- `base64url('{"performedAt":"2024-01-15T10:00:00.000Z"}')` (missing `id`) → `INVALID_CURSOR`

`test/unit/idempotency-hash.spec.ts`

Import the idempotency service from `src/modules/idempotency/idempotency.service.ts`
and instantiate it directly (no DI; `hashBody` has no DB dependency).

- `hashBody({a:1, b:2})` equals `hashBody({b:2, a:1})` — hash must be key-order
  independent so that two requests with the same logical body always produce the same
  hash regardless of JSON key ordering

---

### Commit 5 — `test: e2e for log and bulk endpoints`

`test/e2e/log.e2e-spec.ts`

Setup: use the existing e2e harness with real Postgres; seed `kg` and `lb` units;
truncate `workout_entries`, `workout_sets`, `idempotency_keys` in `beforeEach`.

Single log:
- Valid body → 201; response includes `id`, `date` (ISO string), `sets[0].weightKg`
- `weight=135, unit=lb` → `sets[0].weightKg = "61.235"` ← `135×0.45359237`
- `sets[0].weight = "135"` and `sets[0].unit = "lb"` (original values preserved)
- Idempotency replay: same key + same body → 201, same `id`; `COUNT(workout_entries) = 1`
- Same key + different payload → 422 `IDEMPOTENCY_KEY_REUSED`

Bulk:
- 3 valid entries → 201, array length = 3, in request order (first entry's `id` matches
  first element)
- **Atomic rollback**: entry at index 2 uses `unit = 'unknown'`; expect 400
  `UNSUPPORTED_UNIT`; `details[0].path` contains `entries[2]`; `COUNT(workout_entries) = 0`
- **51 entries** → 400 — assert actual `error.code`; **STOP if code ≠
  `BULK_LIMIT_EXCEEDED`** (this exposes D2)
- Entry with 51 sets → 400 `BULK_LIMIT_EXCEEDED`; `details[0].path` contains `entries[0].sets`
- Empty `entries` array → 400 `VALIDATION_ERROR`

---

### Commit 6 — `test: e2e for history and pagination`

`test/e2e/history.e2e-spec.ts`

Setup: insert 10 workout entries via the log endpoint (5 "Squat" / 5 "Bench Press");
for the pagination / id-tiebreaker test, insert entries that deliberately share the same
`performed_at` timestamp.

- No filters → 200; entries in `performed_at DESC, id DESC` order
- `exerciseName=squ` (partial, case-insensitive) → only Squat entries returned
- `muscleGroup=legs` → only entries whose exercise has muscleGroup = legs
- `from=X&to=X` (same day) → only entries performed on that date
- `unit=lb` → all set weights in lb; `weightKg` field remains kg value
- `unit=kg` for sets already stored in kg → returns stored weight, no rounding drift
- `from`-only (no `to`) → **STOP if only single day returned** (exposes D4)
- Pagination: `limit=2` over 10 entries → iterate pages until `nextCursor = null`;
  union of all pages = all 10 entries, no duplicates, correct order
- Entries sharing same `performed_at`: appear on exactly one page (id tiebreaker in cursor)
- `cursor=garbage` → 400 `INVALID_CURSOR`
- `timezone=Mars/Olympus` → 400 `INVALID_TIMEZONE`
- No matching entries → 200 `{data: [], pagination: {nextCursor: null}, message: 'No workouts found'}`

---

### Commit 7 — `test: e2e for personal records`

`test/e2e/personal-records.e2e-spec.ts`

Setup: insert Set A (100 kg × 1 rep) and Set B (90 kg × 8 reps) for user `u1`,
exercise "Squat", via the log endpoint.

Simple mode:
- `GET /users/u1/personal-records?exerciseName=Squat` →
  `records.maxWeight.value = "100"` (Set A, stored kg, no conversion),
  `records.maxVolume.value = "720.000"` ← `90×8`,
  `records.bestE1rm.value = "114.000"` ← Epley(90,8)
- `unit=lb` → `records.maxWeight.value = "220.462"` ← `100/0.45359237`
- Range `current` covering only Set B's date → `records.maxWeight.value = "90"`
- Unknown exercise → 200 `{records: null, message: 'No personal records found'}`
- Known exercise + date range with no data → 200 `{records: null}`; **STOP if
  `range` field is null instead of reflecting the requested dates** (exposes D3)
- `previous` without `current` → 400 `VALIDATION_ERROR`
- `current = "2024-01-15"` (no comma, no second date) → 400 `VALIDATION_ERROR`
- `current = "2024-01-20,2024-01-15"` (from > to) → 400 `INVALID_DATE_RANGE`

Compare mode:
- `current` period contains Set B; `previous` period contains Set A →
  `delta.bestE1rm.absolute = "10.667"` ← `114.000 − 103.333`,
  `delta.bestE1rm.percent = 10.32` ← `10.667/103.333×100`
- `previous` range empty → `previous.records = null`, `delta.bestE1rm = null`
- No unit specified → all values in kg (compare-mode default per DESIGN.md §1.7.1)
- Both periods empty → all records null, all deltas null

---

### Commit 8 — `test: e2e for units, exercises, health`

`test/e2e/catalog.e2e-spec.ts`

- `GET /units` → 200; array includes `{code: 'kg'}` and `{code: 'lb'}`; units with
  `is_active = false` are absent
- `GET /exercises` → 200; sorted by name ASC
- `GET /exercises?search=bench` → partial match, case-insensitive
- `GET /exercises?muscleGroup=chest` → exact match, case-insensitive
- `GET /exercises?limit=5` → at most 5 results (spec: 1–500, default 100)
- `GET /health` → 200

---

### Commit 9 — `test: edge cases`

`test/e2e/edge-cases.e2e-spec.ts`

`it.each` validation table (all via `POST /users/u1/workouts`, expect 400):

| Scenario | Payload field | Expected code | Spec ref |
|----------|--------------|---------------|----------|
| `date = null` | `{date:null,...}` | `VALIDATION_ERROR` | §1.8 |
| `date = "2024-01-15"` (no timezone offset) | — | `VALIDATION_ERROR` | §1.8 |
| `reps = 0` | `sets:[{reps:0,...}]` | `VALIDATION_ERROR` | §1.8 |
| `reps = -1` | — | `VALIDATION_ERROR` | §1.8 |
| `weight = -1` | — | `VALIDATION_ERROR` | §1.8 |
| `weight = 1.123` (3 decimal places) | — | `VALIDATION_ERROR` | §1.8 |
| `sets = []` (empty) | — | `VALIDATION_ERROR` | §1.8 |
| bulk `entries = []` | — | `VALIDATION_ERROR` | §1.7 |
| bulk 51 entries | 51-entry array | 400 (note actual code — exposes D2 if `VALIDATION_ERROR`) | §1.7 |
| bulk, one entry with 51 sets | `entries[0].sets` length 51 | 400 `BULK_LIMIT_EXCEEDED`, path includes `entries[0].sets` | §1.7 |
| `unit = "stone"` (not seeded) | — | 400 `UNSUPPORTED_UNIT`, `details[0].path` = `sets[0].unit` | §1.3 |
| `userId = "!bad"` in path | path param | 400 `VALIDATION_ERROR` | §1.8 |

Empty range (not validation — exercises exist but no data in that range):
- `GET /users/u1/workouts?from=2020-01-01&to=2020-01-01` → 200 `{data:[], message:...}` (not 404)

---

### Commit 10 — `test: concurrency and new-unit scenarios`

`test/e2e/concurrency.e2e-spec.ts`

Concurrency (DESIGN.md §1.5, CLAUDE.md §6):
- Two parallel `Promise.all([...])` requests with the **same `Idempotency-Key`** and
  same payload → `SELECT COUNT(*) FROM workout_entries WHERE user_id = 'u1' = 1`
  (exactly one row, not two)
- Two parallel requests with same key + different payloads → at least one returns
  422 `IDEMPOTENCY_KEY_REUSED` or 409 `IDEMPOTENCY_IN_PROGRESS`

New unit via raw SQL — **no code change** (DESIGN.md §1.3 "Units are data, not code",
CLAUDE.md §6):
1. Insert unit row using `dataSource.query` (or the TypeORM DataSource available in the
   test harness):
   `INSERT INTO units (code, name, factor_to_kg, is_active) VALUES ('stone', 'Stone', '6.3502931800', true)`
2. Expire the in-memory unit cache (use a test helper or wait for the TTL defined in
   the service — DESIGN.md §1.3 says "short TTL, e.g. 60s")
3. `GET /units` → response includes `stone`
4. `POST /users/u1/workouts` with `unit='stone', weight=1` → 201;
   `sets[0].weightKg = "6.350"` ← `1 × 6.35029318 = 6.35029318 → 6.350` (3 dp)
5. `GET /users/u1/workouts?unit=stone` → `sets[0].weight = "1.000"`, `unit = "stone"`

---

## Step 3 — Mutation check (never commit)

Apply each mutation, run `npm test`, confirm ≥ 1 test fails, `git checkout` the file.
Report which mutations **survived** (tests still green) — those tests need strengthening.

| Mutation | Location | Change |
|----------|----------|--------|
| DESC→ASC in PR tie-break | `personal-records` service | change `performed_at DESC` to `performed_at ASC` |
| Remove +1 day in range end | `timezone.util.ts` | use `to` directly instead of `to + 1 day` |
| `ROUND_HALF_UP` → `ROUND_DOWN` | weight_kg computation | change rounding mode |
| Remove transaction on bulk | workout service | move saves outside the transaction |
| Drop `id` tiebreaker in keyset pagination | workout service | remove id comparison from cursor filter |

---

## Step 4 — Report

After all commits: summary table (tests per category), D1–D5 status (fixed or still open),
surviving mutations that need stronger tests, Phase 6 entry in `AI_WORKFLOW.md`.

---

## Verification

```bash
npm run lint
npm test                 # unit tests
npm run test:e2e         # e2e (requires running Postgres)
```

Before each commit, all previously passing tests must still pass.

---

## Implementation notes

- Assert concrete values: `expect(res.body.error.code).toBe('UNSUPPORTED_UNIT')`.
  Never just `expect(res.status).toBe(200)` or `.toBeDefined()` alone.
- Show arithmetic in comments: `// 90 × 38/30 = 114`. Never copy from code.
- Each e2e test cleans its own data (`beforeEach` truncate or targeted DELETE).
- If a failing test exposes D1–D5 or a new bug: write the failing test, stop, report,
  and wait for a `fix:` commit before continuing.
