# Plan: Phase 3 — Workout logging endpoints

## Context

Phase 2 (data layer) is complete. Phase 3 adds the two POST endpoints that write data:
`POST /users/:userId/workouts` (single) and `POST /users/:userId/workouts/bulk` (atomic bulk),
plus idempotency key handling. These are the core write paths everything else depends on.

Design source: `docs/DESIGN.md` §1.5, §1.7, §1.7.1–1.7.3, §1.8.

---

## Commits (per roadmap)

| # | Message | What's in it |
|---|---------|--------------|
| 1 | `feat: workout DTO validation` | DTOs, UserParam validation |
| 2 | `feat: single log endpoint` | WorkoutService, single controller route |
| 3 | `feat: bulk log endpoint with transaction` | bulk route, atomic transaction |
| 4 | `feat: idempotency key` | IdempotencyService wired into both endpoints |

---

## Files to create

```
src/common/dto/
  user-param.dto.ts               # @Matches userId regex; reused by workouts + PRs

src/modules/workouts/
  dto/
    log-set.dto.ts                # reps, weight, unit
    log-workout.dto.ts            # date, exerciseName, sets[]
    log-workout-bulk.dto.ts       # entries[] with max 50
  workout.service.ts              # logSingle, logBulk (shared conversion logic)
  workouts.controller.ts          # POST /:userId/workouts + bulk
  workouts.module.ts

src/modules/idempotency/
  idempotency.service.ts          # check/insert/replay/mark-done
  idempotency.module.ts
```

---

## 1. DTOs (commit 1)

### `LogSetDto` (`log-set.dto.ts`)
```typescript
@IsInt() @Min(1)              reps: number
@IsNumber({ maxDecimalPlaces: 2 }) @Min(0)  weight: number
@IsString() @IsNotEmpty()     unit: string   // validated in service, not DTO enum
```

### `LogWorkoutDto` (`log-workout.dto.ts`)
```typescript
// date: ISO 8601 with offset or Z (plain date rejected)
@IsISO8601({ strict: true })
@Matches(/Z|[+-]\d{2}:\d{2}$/, { message: 'date must include UTC offset or Z' })
date: string

@IsString() @IsNotEmpty() @MaxLength(200)
exerciseName: string

@ValidateNested({ each: true }) @Type(() => LogSetDto)
@ArrayMinSize(1)
sets: LogSetDto[]
```

### `LogWorkoutBulkDto` (`log-workout-bulk.dto.ts`)
```typescript
@ValidateNested({ each: true }) @Type(() => LogWorkoutDto)
@ArrayMinSize(1) @ArrayMaxSize(50)
entries: LogWorkoutDto[]
// sets per entry checked in service (AppError BULK_LIMIT_EXCEEDED if > 50)
```

### `UserParamDto` (`src/common/dto/user-param.dto.ts`)
```typescript
@Matches(/^[A-Za-z0-9_-]{1,64}$/)
userId: string
```

---

## 2. WorkoutService (commits 2 + 3)

**Location:** `src/modules/workouts/workout.service.ts`

**Core private method: `buildEntry(dto, userId, manager)`**
1. `ExerciseService.findOrCreate(dto.exerciseName)` → `exercise`
2. For each set:
   - `UnitService.findByCode(set.unit)` → unit (throws `UNSUPPORTED_UNIT` if bad)
   - `weightKg = new Decimal(set.weight).mul(unit.factorToKg).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toString()`
3. Build `WorkoutEntry` + `WorkoutSet[]` objects, return them (not persisted yet)

**`logSingle(userId, dto, idempotencyKey?, rawBody?): Promise<WorkoutEntry>`**
- Runs in a transaction via `manager.transaction()`
- Calls `buildEntry`
- Saves entry + sets (cascade insert via `manager.save(WorkoutEntry, entry)`)
- If idempotency key: calls `idempotencyService.check()` at start, `idempotencyService.markDone()` after save
- Returns the saved entry with sets and exercise loaded

**`logBulk(userId, dto, idempotencyKey?, rawBody?): Promise<WorkoutEntry[]>`**
- Same transaction wraps ALL entries atomically
- Checks sets-per-entry limit (> 50 → `AppError(BULK_LIMIT_EXCEEDED, 400)`) inside the transaction before any inserts
- Error path in `buildEntry` includes `entries[i].sets[j].unit` as the `details[].path`
- Returns entries in request order

**Response shape** (matches GET /workouts entry shape):
```typescript
{
  id, userId, exerciseName, muscleGroup, date,
  sets: [{ id, setIndex, reps, weight, unit, weightKg }]
}
```

Mapper function converts `WorkoutEntry` entity → response object (use `performedAt` as `date`).

---

## 3. IdempotencyService (commit 4)

**Location:** `src/modules/idempotency/idempotency.service.ts`

**`check(userId, key, requestHash, manager): Promise<CheckResult>`**

Logic (all within the caller's transaction using `manager`):
1. If `expires_at < now`: DELETE old row (treat as fresh)
2. INSERT `(userId, key, requestHash, 'pending', now()+24h)` ON CONFLICT DO NOTHING
3. If rowsAffected = 0 (conflict — another request holds the key):
   - SELECT the row
   - `status = 'pending'` → throw `AppError(IDEMPOTENCY_IN_PROGRESS, 409)`
   - `status = 'done'` and hash matches → return `{ action: 'replay', response }`
   - `status = 'done'` and hash differs → throw `AppError(IDEMPOTENCY_KEY_REUSED, 422)`
4. If inserted → return `{ action: 'proceed' }`

**`markDone(userId, key, responseStatus, responseBody, manager): Promise<void>`**
- UPDATE `status='done', response_status, response_body` within the same transaction

**`hashBody(body: unknown): string`**
- `crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')`

---

## 4. Controller

```typescript
@Controller('users/:userId/workouts')
export class WorkoutsController {
  @Post()          // single: @Param() param: UserParamDto, @Body() dto: LogWorkoutDto
  @Post('bulk')    // bulk:   @Param() param: UserParamDto, @Body() dto: LogWorkoutBulkDto
  @HttpCode(201)
}
```

Idempotency-Key read from `@Headers('idempotency-key')`.

---

## 5. Module wiring

**`WorkoutsModule`** imports:
- `TypeOrmModule.forFeature([WorkoutEntry, WorkoutSet])`
- `ExercisesModule` (for `ExerciseService`)
- `UnitsModule` (for `UnitService`)
- `IdempotencyModule`

**`IdempotencyModule`** imports:
- `TypeOrmModule.forFeature([IdempotencyKey])`
- exports `IdempotencyService`

Both modules registered in `AppModule`.

---

## Key constraints

- `decimal.js` only for `weight_kg` computation — never `Number()` on weight
- `unit` not validated in DTO (no hardcoded enum); `UnitService.findByCode` throws `UNSUPPORTED_UNIT`
- Idempotency INSERT is inside the same transaction as the workout data
- Bulk: if `buildEntry` throws for entry `i`, the entire transaction rolls back
- `sets` per entry > 50 → `BULK_LIMIT_EXCEEDED`, not `VALIDATION_ERROR`
- `sets` empty → caught by `@ArrayMinSize(1)` in DTO → `VALIDATION_ERROR`

---

## Verification

```bash
npm run lint && npm run build && npm test
# Then docker compose up and manually:
curl -X POST http://localhost:3000/users/u1/workouts \
  -H 'Content-Type: application/json' \
  -d '{"date":"2024-01-15T10:00:00Z","exerciseName":"Barbell Squat","sets":[{"reps":5,"weight":100,"unit":"kg"}]}'
# → 201 with entry
# Replay with same Idempotency-Key → same 201
# Different body + same key → 422
```
