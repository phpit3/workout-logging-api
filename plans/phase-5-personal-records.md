# Plan: Phase 5 — Personal records (PR calculation + compare)

## Context

Phases 3 and 4 are complete. Phase 5 adds `GET /users/:userId/personal-records`: compute max weight, max volume, and best e1RM per exercise over an optional date range, with an optional compare mode against a second range. Design source: `docs/DESIGN.md` §1.3, §1.7.1 (personal-records params), §1.7.2 (response shapes).

---

## Commits (per roadmap)

| # | Message | What's in it |
|---|---------|--------------|
| 1 | `feat: PR calculation (max weight, volume, e1RM)` | Epley util, service query logic, endpoint (no compare) |
| 2 | `feat: PR compare ranges` | compare mode, delta calculation |

---

## Files to create

```
src/common/pr/epley.ts                               # pure Epley function (testable)

src/modules/personal-records/
  dto/pr-query.dto.ts                                # query params DTO
  personal-records.service.ts                        # getPr(), getPrCompare()
  personal-records.controller.ts
  personal-records.module.ts
```

## Files to modify

```
src/app.module.ts    # add PersonalRecordsModule
```

---

## 1. `epley.ts` (commit 1)

```
src/common/pr/epley.ts
```

```typescript
import Decimal from 'decimal.js';

// Epley formula: weight × (1 + reps / 30)
// Applied as-is for reps = 1 (gives weight × 1.0333…)
export function epley(weightKg: string, reps: number): Decimal {
  return new Decimal(weightKg).mul(
    new Decimal(1).add(new Decimal(reps).div(30))
  );
}
```

Kept as a pure function so Phase 6 can unit-test it without any DI setup.

---

## 2. Query DTO (commit 1)

```typescript
// dto/pr-query.dto.ts
@IsString() @IsNotEmpty() @MaxLength(200)   exerciseName: string;  // required
@IsOptional() @IsString()                   current?: string;      // "YYYY-MM-DD,YYYY-MM-DD"
@IsOptional() @IsString()                   previous?: string;     // only valid with current
@IsOptional() @IsString()                   unit?: string;         // validated in service
@IsOptional() @IsString()                   timezone?: string;     // default 'UTC'
```

`current` / `previous` are plain strings — their format is validated in the service (split on `,`, check two valid YYYY-MM-DD parts, check `from ≤ to`).

---

## 3. Data query strategy

The `workout_sets` table has denormalized `user_id`, `exercise_id`, `performed_at` and stores `weight_kg` and `reps`. PRs are computed with one query per metric using TypeORM QueryBuilder with computed ORDER BY expressions — no post-processing in JS.

**Reusable helper** `findPrSet(userId, exerciseId, metric, utcRange?, manager?)`:

```typescript
// maxWeight
.orderBy('CAST(s.weightKg AS decimal)', 'DESC')

// maxVolume (reps × weight_kg)
.orderBy('(s.reps * CAST(s.weightKg AS decimal))', 'DESC')

// bestE1rm (weight_kg × (1 + reps/30))
.orderBy('(CAST(s.weightKg AS decimal) * (1.0 + s.reps / 30.0))', 'DESC')
```

Each query adds `.addOrderBy('s.performedAt', 'DESC').addOrderBy('s.id', 'DESC').limit(1)` for the tie-break.

If `utcRange` provided: `.andWhere('s.performedAt >= :start AND s.performedAt < :end', ...)`.

---

## 4. Response types and unit conversion

```typescript
interface PrRecord {
  value: string;      // metric value in target unit (rounded 3 decimals)
  weight: string;     // set's weight in target unit (rounded 3 decimals)
  reps: number;
  unit: string;
  achievedAt: string; // ISO 8601
}

interface PrRecords {
  maxWeight: PrRecord;
  maxVolume: PrRecord;
  bestE1rm: PrRecord;
}
```

**Converting a set → PrRecord** (`mapToPrRecord(set, metric, targetUnit)`):

```
weightInUnit = Decimal(set.weightKg) / targetUnit.factorToKg → round 3 dp
value:
  maxWeight → weightInUnit
  maxVolume → reps × weightInUnit  → round 3 dp
  bestE1rm  → weightInUnit × (1 + reps/30) → round 3 dp
```

**Unit resolution:**
- Compare mode: default unit is `kg`; if `unit` param given, use that
- Non-compare mode: if no `unit` param, use the PR set's own `unit` (no conversion, return stored `weight`)
- If `unit` param given: convert via `weight_kg / factorToKg(unit)`

---

## 5. `PersonalRecordsService` (commits 1 + 2)

### `getPr(userId, query)` — commit 1 (non-compare mode)

```
1. Normalize exerciseName → find exercise (findAll → match nameNormalized)
   If not found: return { exerciseName, unit, range, records: null, message }
2. tz = query.timezone ?? 'UTC'; if tz ≠ 'UTC': validateTimezone(tz)
3. If query.current: parseRange(query.current) → utcRange via toUtcRange()
4. Resolve target unit:
   - If query.unit: UnitService.findByCode(query.unit)
   - Else: null (use each set's own unit)
5. For each metric (maxWeight, maxVolume, bestE1rm):
   set = findPrSet(userId, exerciseId, metric, utcRange)
   → mapToPrRecord(set, metric, targetUnit ?? set's own unit)
6. If all three sets are null: records = null
7. Return { exerciseName, unit: resolvedUnit, range, records }
```

### `getPrWithCompare(userId, query)` — commit 2 (compare mode)

```
Same exercise lookup + timezone validation, then:
1. parseRange(query.current)  → currentRange
2. parseRange(query.previous) → previousRange
3. Resolve unit: query.unit ?? 'kg' (compare mode default)
4. Fetch current records (3 × findPrSet with currentRange)
5. Fetch previous records (3 × findPrSet with previousRange)
6. For each metric: compute delta
   - If current or previous is null: delta = null
   - Else:
     absolute = current.value - previous.value → round 3 dp
     percent  = previous.value = 0 ? null : (absolute / previous.value) × 100 → round 2 dp
7. Return { exerciseName, unit, current, previous, delta }
```

**Route dispatch logic in service:**
```typescript
async getPersonalRecords(userId, query):
  if (query.previous && !query.current)
    throw AppError(VALIDATION_ERROR, 'previous requires current', 400)
  if (query.previous)
    return getPrWithCompare(...)
  return getPr(...)
```

---

## 6. Controller

```typescript
@Controller('users/:userId/personal-records')
export class PersonalRecordsController {
  @Get()
  @ApiOperation({ summary: 'Get personal records with optional range comparison' })
  getPersonalRecords(
    @Param() param: UserParamDto,
    @Query() query: PrQueryDto,
  ): Promise<...> {
    return this.prService.getPersonalRecords(param.userId, query);
  }
}
```

---

## 7. Module wiring

**`PersonalRecordsModule`** imports:
- `TypeOrmModule.forFeature([WorkoutSet])`
- `ExercisesModule` (for exercise lookup by name)
- `UnitsModule` (for unit conversion)

Registered in `AppModule`.

---

## Key constraints

- PRs are computed per **set** (not entry), comparing `weight_kg` for all metrics
- e1RM uses `weight_kg × (1 + reps/30)` — same formula for reps = 1
- Volume = `reps × weight_kg`; e1RM value = `weight_kg × (1 + reps/30)` — computed in SQL for ordering, then in Decimal.js for the response value
- Tie-break: `ORDER BY metric DESC, performed_at DESC, id DESC` — always in SQL, not JS
- No data → `records: null` with `message` (not 404)
- Compare mode: default unit `kg`; non-compare: default is set's original unit
- `previous` without `current` → `VALIDATION_ERROR` (400)
- Malformed `current`/`previous` (not `date,date` format) → `VALIDATION_ERROR`
- `from > to` in a range → `INVALID_DATE_RANGE`

---

## Verification

```bash
npm run lint && npm run build && npm test
```

Smoke tests (after migrations + docker compose up):
```bash
# No data
GET /users/u1/personal-records?exerciseName=Squat → 200 { records: null, message }

# With data, default unit
GET /users/u1/personal-records?exerciseName=Barbell+Back+Squat

# With unit conversion
GET /users/u1/personal-records?exerciseName=Barbell+Back+Squat&unit=lb

# With date range + timezone
GET /users/u1/personal-records?exerciseName=Barbell+Back+Squat&current=2024-01-01,2024-01-31&timezone=Asia/Ho_Chi_Minh

# Compare mode
GET /users/u1/personal-records?exerciseName=Barbell+Back+Squat&current=2024-02-01,2024-02-29&previous=2024-01-01,2024-01-31

# Error: previous without current
GET /users/u1/personal-records?exerciseName=Squat&previous=2024-01-01,2024-01-31 → 400 VALIDATION_ERROR
```
