# Plan: Phase 2 — Base Data Layer

## Context
Phase 2 creates everything the workout endpoints depend on: the full DB schema (via migrations), TypeORM entities, the data source wiring, `UnitService` with TTL cache, `GET /units`, exercise seed data, and `GET /exercises`. No workout logging yet — just the foundation tables and the two read-only endpoints.

## Commits (from DESIGN.md §2 roadmap)
1. `feat: TypeORM data source and migrations for all five tables`
2. `feat: units seed in migration, UnitService with TTL cache, GET /units`
3. `feat: exercise seed and GET /exercises`

---

## Files to create / modify

### Database wiring
| File | Purpose |
|------|---------|
| `src/database/data-source.ts` | TypeORM `DataSource` for CLI (`migration:run`, `migration:generate`) — reads env vars directly |
| `src/database/migrations/<ts>-InitialSchema.ts` | Single migration: all 5 tables + indexes + seed kg/lb units |

### Entities
| File | Purpose |
|------|---------|
| `src/modules/units/unit.entity.ts` | `Unit` entity (`code` PK, `name`, `factor_to_kg`, `is_active`, `created_at`) |
| `src/modules/exercises/exercise.entity.ts` | `Exercise` entity (`id` UUID, `name`, `name_normalized` UNIQUE, `muscle_group` nullable, `created_at`) |
| `src/modules/workouts/workout-entry.entity.ts` | `WorkoutEntry` entity |
| `src/modules/workouts/workout-set.entity.ts` | `WorkoutSet` entity (with denormalized `user_id`, `exercise_id`, `performed_at`) |
| `src/modules/idempotency/idempotency-key.entity.ts` | `IdempotencyKey` entity (`(user_id, key)` composite PK) |

### Units module
| File | Purpose |
|------|---------|
| `src/modules/units/unit.service.ts` | Reads `units` table; in-memory TTL cache (60s Map); `findByCode()` throws `AppError(UNSUPPORTED_UNIT, 400)` for missing/inactive |
| `src/modules/units/units.controller.ts` | `GET /units` → active units list |
| `src/modules/units/units.module.ts` | Module wiring |

### Exercises module
| File | Purpose |
|------|---------|
| `src/database/seeds/exercises.seed.json` | Array of `{ name, muscleGroup }` entries |
| `src/database/seeds/seed-exercises.ts` | Standalone script: upserts exercises from JSON into DB |
| `src/modules/exercises/exercise.service.ts` | `findAll(search?, muscleGroup?, limit?)` via QueryBuilder; `findOrCreate(name)` using `ON CONFLICT DO NOTHING` |
| `src/modules/exercises/exercises.controller.ts` | `GET /exercises` with `search`, `muscleGroup`, `limit` params |
| `src/modules/exercises/exercises.module.ts` | Module wiring |

### App wiring
| File | Change |
|------|--------|
| `src/app.module.ts` | Add `TypeOrmModule.forRootAsync` (inject `databaseConfig`) + import `UnitsModule`, `ExercisesModule` |
| `package.json` | Add `seed:exercises` script |

---

## Schema details (migration)

### Extensions
```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

### `units`
```sql
CREATE TABLE units (
  code        VARCHAR(20) PRIMARY KEY,
  name        VARCHAR(50) NOT NULL,
  factor_to_kg NUMERIC(18,10) NOT NULL,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO units (code, name, factor_to_kg) VALUES
  ('kg', 'Kilogram', 1.0000000000),
  ('lb', 'Pound',    0.4535923700);
```

### `exercises`
```sql
CREATE TABLE exercises (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            VARCHAR(200) NOT NULL,
  name_normalized VARCHAR(200) NOT NULL,
  muscle_group    VARCHAR(100),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_exercises_name_normalized UNIQUE (name_normalized)
);
CREATE INDEX idx_exercises_name_normalized_trgm
  ON exercises USING GIN (name_normalized gin_trgm_ops);
```

### `workout_entries`
```sql
CREATE TABLE workout_entries (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      VARCHAR(64) NOT NULL,
  exercise_id  UUID NOT NULL REFERENCES exercises(id),
  performed_at TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_entries_user_performed ON workout_entries (user_id, performed_at DESC, id DESC);
CREATE INDEX idx_entries_user_exercise  ON workout_entries (user_id, exercise_id, performed_at DESC);
```

### `workout_sets`
```sql
CREATE TABLE workout_sets (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id     UUID NOT NULL REFERENCES workout_entries(id),
  set_index    INT NOT NULL,
  reps         INT NOT NULL,
  weight       NUMERIC(10,2) NOT NULL,
  unit         VARCHAR(20) NOT NULL REFERENCES units(code),
  weight_kg    NUMERIC(10,3) NOT NULL,
  -- denormalized for PR queries (safe: no UPDATE/DELETE)
  user_id      VARCHAR(64) NOT NULL,
  exercise_id  UUID NOT NULL,
  performed_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_sets_user_exercise_performed ON workout_sets (user_id, exercise_id, performed_at DESC);
```

### `idempotency_keys`
```sql
CREATE TABLE idempotency_keys (
  user_id         VARCHAR(64) NOT NULL,
  key             VARCHAR(128) NOT NULL,
  request_hash    VARCHAR(64) NOT NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'pending',  -- 'pending' | 'done'
  response_status INT,
  response_body   JSONB,
  expires_at      TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE INDEX idx_idempotency_expires ON idempotency_keys (expires_at);
```

---

## UnitService TTL cache design

```typescript
// In-memory cache: reloaded when TTL (60s) has elapsed
private cache: Unit[] = [];
private cacheLoadedAt = 0;
private readonly TTL_MS = 60_000;

async findAll(): Promise<Unit[]> {
  if (Date.now() - this.cacheLoadedAt > this.TTL_MS) {
    this.cache = await this.unitRepo.find({ where: { isActive: true } });
    this.cacheLoadedAt = Date.now();
  }
  return this.cache;
}

async findByCode(code: string): Promise<Unit> {
  const units = await this.findAll();
  const unit = units.find(u => u.code === code);
  if (!unit) throw new AppError(ErrorCode.UNSUPPORTED_UNIT, `Unit '${code}' is not supported`, 400, [{ path: 'unit', message: `Unknown or inactive unit: ${code}` }]);
  return unit;
}
```

---

## Exercise normalization
```typescript
function normalize(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}
```

## GET /exercises query
```sql
SELECT id, name, muscle_group FROM exercises
WHERE ($1::text IS NULL OR name_normalized LIKE '%' || $1 || '%')
  AND ($2::text IS NULL OR LOWER(muscle_group) = LOWER($2))
ORDER BY name ASC
LIMIT $3
```
The GIN trigram index on `name_normalized` accelerates the `LIKE '%term%'` pattern after `pg_trgm` is enabled.

---

## TypeORM data source (`src/database/data-source.ts`)
```typescript
import { DataSource } from 'typeorm';
import * as dotenv from 'dotenv';
dotenv.config();

export const AppDataSource = new DataSource({
  type: 'postgres',
  url: process.env['DATABASE_URL'],
  entities: ['src/modules/**/*.entity.ts'],
  migrations: ['src/database/migrations/*.ts'],
  synchronize: false,
  logging: false,
});
```

---

## Risks and mitigations

| Risk | Mitigation |
|------|-----------|
| `pg_trgm` not available | `CREATE EXTENSION IF NOT EXISTS pg_trgm` in migration; fails fast if Postgres lacks it |
| `gen_random_uuid()` requires Postgres 13+ | docker-compose uses postgres:16 — safe |
| UnitService cache stale across multiple app instances | Documented in README as a known trade-off; acceptable for single-instance scope |
| Exercise `findOrCreate` race condition | Use `ON CONFLICT (name_normalized) DO NOTHING` + re-select; atomic at DB level |
| `dotenv` not in dependencies (needed for data-source.ts at CLI time) | Add `dotenv` to dependencies |

---

## Verification
```bash
npm run migration:run          # applies migration, creates all 5 tables
npm run seed:exercises         # upserts exercises from JSON
curl localhost:3000/units      # → [{ code: 'kg', ... }, { code: 'lb', ... }]
curl localhost:3000/exercises  # → [{ id, name, muscleGroup }, ...]
curl "localhost:3000/exercises?search=bench&limit=5"
npm run lint && npm run build && npm test
```
