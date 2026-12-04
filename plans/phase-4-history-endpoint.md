# Plan: Phase 4 — History endpoint (timezone, filters, keyset pagination)

## Context

Phase 4 adds `GET /users/:userId/workouts`: timezone-aware date filtering, exerciseName/muscleGroup filters, unit conversion in responses, and keyset cursor pagination on `(performed_at DESC, id DESC)`. Design source: `docs/DESIGN.md` §1.4, §1.6, §1.7.1–1.7.2.

---

## Commits (per roadmap)

| # | Message | What's in it |
|---|---------|--------------|
| 1 | `feat: timezone-aware date range` | `timezone.util.ts` with IANA validation + UTC range |
| 2 | `feat: history endpoint with filters` | query DTO, `getHistory()`, GET route (no pagination yet) |
| 3 | `feat: keyset pagination` | `cursor.ts`, integrate cursor into `getHistory()` and response |

---

## Files to create

```
src/common/time/timezone.util.ts     # validateTimezone, toUtcRange
src/common/pagination/cursor.ts      # encodeCursor, decodeCursor

src/modules/workouts/dto/
  workout-history-query.dto.ts       # query params DTO
```

## Files to modify

```
src/modules/workouts/workout.service.ts    # add getHistory()
src/modules/workouts/workouts.controller.ts # add GET handler
```

---

## 1. `timezone.util.ts` (commit 1)

```
src/common/time/timezone.util.ts
```

### `validateTimezone(tz: string): void`
```typescript
try {
  Intl.DateTimeFormat(undefined, { timeZone: tz });
} catch {
  throw new AppError(ErrorCode.INVALID_TIMEZONE, `Invalid timezone: ${tz}`, 400);
}
```

### `localMidnightToUtc(dateStr: string, timezone: string): Date`
Converts a `YYYY-MM-DD` date + IANA timezone into the UTC Date that equals midnight of that day in that timezone.

**Algorithm** (no new deps — pure `Intl`):
```typescript
// 1. Use midnight UTC of dateStr as a reference point
const ref = new Date(`${dateStr}T00:00:00Z`);

// 2. Format it in the target timezone to get local date/time parts
const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: timezone,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hour12: false,
});
const parts = Object.fromEntries(
  formatter.formatToParts(ref).map(({ type, value }) => [type, value])
);

// 3. Compute the UTC offset at this reference point
//    offsetMs = ref_utc - local_time_as_utc
const localAtRef = new Date(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);
const offsetMs = ref.getTime() - localAtRef.getTime();

// 4. UTC of local midnight = Date.UTC(y,m,d,0,0,0) + offsetMs
const [y, mo, d] = dateStr.split('-').map(Number);
return new Date(Date.UTC(y, mo - 1, d, 0, 0, 0) + offsetMs);
```

This handles DST correctly: the offset is derived from the actual UTC reference point, so spring/fall transitions are reflected.

### `toUtcRange(from: string, to: string, timezone: string): { start: Date; end: Date }`
```typescript
// Half-open interval: [from 00:00 tz, (to + 1 day) 00:00 tz)
const start = localMidnightToUtc(from, timezone);
const end   = localMidnightToUtc(toNextDay(to), timezone); // adds 1 day to YYYY-MM-DD
return { start, end };
```

`toNextDay` increments the date by 1 day using `Date.UTC` arithmetic (no libs needed).

---

## 2. Query DTO + `getHistory()` (commit 2)

### `WorkoutHistoryQueryDto`
```typescript
@IsOptional() @IsString() @MaxLength(100)      exerciseName?: string;
@IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
@IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
@IsOptional() @IsString()                       muscleGroup?: string;
@IsOptional() @IsString()                       unit?: string;  // validated in service
@IsOptional() @IsString()                       timezone?: string; // default 'UTC'
@IsOptional() @IsInt() @Min(1) @Max(100)
@Type(() => Number)                             limit?: number; // default 20
@IsOptional() @IsString()                       cursor?: string;
```

### `getHistory(userId, query)` in `workout.service.ts`

```
1. tz = query.timezone ?? 'UTC'
2. If tz !== 'UTC': validateTimezone(tz) → throws INVALID_TIMEZONE
3. If from AND to: check from > to → throw AppError(INVALID_DATE_RANGE, 400)
4. If from or to: build utcRange via toUtcRange()
5. Build QueryBuilder:
   SELECT e, exercise ex, sets s
   WHERE e.userId = :userId
   ORDER BY e.performedAt DESC, e.id DESC
   TAKE limit + 1
6. Apply filters (all parameterized):
   - exerciseName: normalize + LIKE on ex.nameNormalized
   - muscleGroup:  LOWER(ex.muscleGroup) = LOWER(:mg)
   - from/to:      e.performedAt >= :start AND e.performedAt < :end
7. Apply cursor (commit 3)
8. Map results to response shape:
   - If query.unit present: convert each set → weight = Decimal(s.weightKg) / unit.factorToKg, rounded to 3 decimals
   - If no query.unit: return s.weight + s.unit as stored (no conversion, no rounding drift)
9. Return { data, pagination: { limit, nextCursor }, message? }
```

### Response shape
```typescript
interface HistoryResponse {
  data: WorkoutEntryResponse[];
  pagination: { limit: number; nextCursor: string | null };
  message?: string;
}
```

Reuse `WorkoutEntryResponse` from `workout.service.ts` (already defined).

### GET route in `workouts.controller.ts`
```typescript
@Get()
@ApiOperation({ summary: 'Get workout history with filters and pagination' })
getHistory(
  @Param() param: UserParamDto,
  @Query() query: WorkoutHistoryQueryDto,
): Promise<HistoryResponse> {
  return this.workoutService.getHistory(param.userId, query);
}
```

---

## 3. `cursor.ts` + integration (commit 3)

### `src/common/pagination/cursor.ts`

```typescript
interface CursorPayload { performedAt: string; id: string; }

export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

export function decodeCursor(cursor: string): CursorPayload {
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof decoded.performedAt !== 'string' || typeof decoded.id !== 'string') throw new Error();
    return decoded;
  } catch {
    throw new AppError(ErrorCode.INVALID_CURSOR, 'Invalid or corrupt cursor', 400);
  }
}
```

### Cursor integration in `getHistory()`

**Apply cursor filter** (before the query):
```typescript
if (query.cursor) {
  const { performedAt, id } = decodeCursor(query.cursor);
  qb.andWhere(
    '(e.performedAt < :cursorPat OR (e.performedAt = :cursorPat AND e.id < :cursorId))',
    { cursorPat: new Date(performedAt), cursorId: id }
  );
}
```

**Compute nextCursor** (after the query):
```typescript
const rows = await qb.getMany();
const hasMore = rows.length > limit;
const page = hasMore ? rows.slice(0, limit) : rows;
const nextCursor = hasMore
  ? encodeCursor({ performedAt: page[page.length - 1].performedAt.toISOString(), id: page[page.length - 1].id })
  : null;
```

---

## Key constraints

- `from > to` → `INVALID_DATE_RANGE` (checked before `toUtcRange`)
- `from` without `to` (or vice versa) is valid — apply only the bound that is present
- Invalid IANA timezone → `INVALID_TIMEZONE`; `UTC` always valid (default)
- `unit` in query → validated via `UnitService.findByCode()` → `UNSUPPORTED_UNIT` if bad
- Unit conversion in response: only when `query.unit` provided; use `Decimal(weightKg).div(unit.factorToKg).toDecimalPlaces(3)` — never re-convert from original weight
- Empty result → `200` with `data: []`, `message: 'No workouts found'`
- Corrupt cursor → `INVALID_CURSOR` before the query runs

---

## Verification

```bash
npm run lint && npm run build && npm test
```

Manual smoke test (after migrations + docker compose up):
```bash
# History with no data
GET /users/u1/workouts → 200 { data: [], pagination: { limit: 20, nextCursor: null }, message }

# History with date filter and timezone
GET /users/u1/workouts?from=2024-01-15&to=2024-01-15&timezone=Asia/Ho_Chi_Minh

# Pagination: seed multiple entries, get page 1 → nextCursor, fetch page 2
GET /users/u1/workouts?limit=2 → nextCursor
GET /users/u1/workouts?limit=2&cursor=<token> → next page

# Invalid timezone
GET /users/u1/workouts?timezone=Mars/Olympus → 400 INVALID_TIMEZONE

# Invalid cursor
GET /users/u1/workouts?cursor=garbage → 400 INVALID_CURSOR
```
