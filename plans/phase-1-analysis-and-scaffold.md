# Plan: Phase 1 Analysis + Phase 1 Scaffold

## 1. Key Constraints (10 bullets)

1. **Units are data, not code** — `units` table drives all conversion; adding a new unit = one `INSERT`, no code change, no redeploy. `factor_to_kg` is immutable once data exists.
2. **No `number`/float for weight/volume/e1RM** — `decimal.js` everywhere; round to 3 decimals half-up at the final step only.
3. **Keyset pagination only** — no `OFFSET`; cursor encodes `(performed_at, id)`.
4. **Redis failures must never fail a request** — catch all Redis errors, log `warn`, fall back to DB.
5. **No stack traces or SQL errors in responses** — global exception filter always; emit `{ error: { code, message, details }, requestId }`.
6. **Schema via migrations only** — `synchronize: false` always; migrations run from an empty DB.
7. **Env validated at startup with class-validator** — no Joi/Zod; numeric/boolean env vars need `@Type`/`@Transform`; app refuses to start on bad config.
8. **Controllers are thin** — zero business logic, DI only.
9. **No features outside scope** — no update/delete, user table, or auth.
10. **`AI_WORKFLOW.md` must be updated honestly after every phase** — mistakes logged immediately when found.

---

## 2. Design Details Confirmed from DESIGN.md (§1.7.1–1.7.3)

These were previously unclear; now fully specified in DESIGN.md:

**`userId` regex:** `^[A-Za-z0-9_-]{1,64}$` (covers UUIDs, ObjectIds, slugs)

**`details[]` item shape:** `{ path, message }` — service errors must also carry a `path`

**Idempotency expiry re-use:** expired key (past `expires_at`) is treated as a new request; old row is overwritten — no cleanup job needed.

**GET /workouts params:** `exerciseName` (partial match), `from`/`to` (YYYY-MM-DD), `muscleGroup` (exact), `unit`, `timezone` (default UTC), `limit` (1–100, default 20), `cursor`. Fixed order: newest first.

**GET /personal-records params:** `exerciseName` **required** (exact normalized match); `current` (from,to); `previous` (from,to, only valid with `current`); `unit` (default: original unit; in compare mode default: `kg`); `timezone`.

**GET /exercises params:** `search` (partial), `muscleGroup` (exact), `limit` (1–500, default 100). No cursor.

**Confirmed error codes (§1.7.3):**

| Code | HTTP | Trigger |
|------|------|---------|
| `VALIDATION_ERROR` | 400 | Missing/wrong type/out of bounds in body, path, or query |
| `UNSUPPORTED_UNIT` | 400 | Unit doesn't exist or `is_active = false` |
| `INVALID_TIMEZONE` | 400 | `timezone` is not a valid IANA name |
| `INVALID_DATE_RANGE` | 400 | `from > to` |
| `INVALID_CURSOR` | 400 | Cursor is invalid or corrupt |
| `BULK_LIMIT_EXCEEDED` | 400 | > 50 entries or > 50 sets/entry |
| `IDEMPOTENCY_KEY_REUSED` | 422 | Same key, different payload |
| `IDEMPOTENCY_IN_PROGRESS` | 409 | Same key, still in-flight |
| `NOT_FOUND` | 404 | Route doesn't exist |
| `INTERNAL_ERROR` | 500 | Unexpected failure (no details leaked) |

---

## 3. Phase 1 Plan

### Context

Phase 1 creates the skeleton everything else builds on: NestJS project scaffold, config/env validation, structured logging, the global exception filter, Docker Compose, health check, and the e2e test harness. No domain logic yet.

### Commits (from DESIGN.md §2 roadmap)

1. `chore: scaffold NestJS project`
2. `feat: config validation and pino logging`
3. `feat: AppError and global exception filter`
4. `chore: docker compose and health check`
5. `test: e2e harness with real Postgres`

### Files to create

| File                                      | Purpose                                                                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`                            | NestJS core + nestjs-pino, pino-http, @nestjs/config, class-validator, class-transformer, @nestjs/swagger, decimal.js, typeorm, pg, ioredis |
| `tsconfig.json` / `tsconfig.build.json`   | `strict: true` from day one                                                                                                                 |
| `nest-cli.json`                           | NestJS CLI config                                                                                                                           |
| `.eslintrc.js` / `.prettierrc`            | Linting + formatting                                                                                                                        |
| `src/main.ts`                             | Bootstrap: `ValidationPipe` (transform + whitelist), pino middleware, Swagger, global exception filter                                      |
| `src/app.module.ts`                       | Root module: `ConfigModule`, `LoggerModule`, `HealthModule`                                                                                 |
| `src/config/env.config.ts`                | `AppConfig` class with class-validator decorators; numeric/boolean fields use `@Type`/`@Transform`                                          |
| `src/common/errors/error-codes.ts`        | `ErrorCode` const enum (see proposed list below)                                                                                            |
| `src/common/errors/app-error.ts`          | `AppError extends Error` with `code`, `statusCode`, `details[]`                                                                             |
| `src/common/errors/exception.filter.ts`   | Handles `AppError`, `HttpException`, unknown — never leaks stack traces; injects `requestId`                                                |
| `src/modules/health/health.controller.ts` | `GET /health` → `{ status: 'ok' }`                                                                                                          |
| `src/modules/health/health.module.ts`     | Health module                                                                                                                               |
| `Dockerfile`                              | Multi-stage build (node:20-alpine)                                                                                                          |
| `docker-compose.yml`                      | `app` + `postgres` + `redis` services                                                                                                       |
| `.env.example`                            | All env vars with placeholder values                                                                                                        |
| `test/jest-e2e.json`                      | e2e Jest config                                                                                                                             |
| `test/app.e2e-spec.ts`                    | Health check → 200; bad route → standard error shape                                                                                        |

### Env vars (Phase 1)

```
NODE_ENV=development
PORT=3000
DATABASE_URL=postgres://...
LOG_LEVEL=info
CACHE_ENABLED=false
REDIS_URL=redis://localhost:6379
```

### Error codes to implement in `error-codes.ts` (from DESIGN.md §1.7.3)

| Code | HTTP | Trigger |
|------|------|---------|
| `VALIDATION_ERROR` | 400 | DTO / pipe failure |
| `UNSUPPORTED_UNIT` | 400 | Unit missing or `is_active = false` |
| `INVALID_TIMEZONE` | 400 | IANA string not recognized |
| `INVALID_DATE_RANGE` | 400 | `from > to` |
| `INVALID_CURSOR` | 400 | Cursor invalid or corrupt |
| `BULK_LIMIT_EXCEEDED` | 400 | > 50 entries or > 50 sets/entry |
| `IDEMPOTENCY_KEY_REUSED` | 422 | Same key, different payload |
| `IDEMPOTENCY_IN_PROGRESS` | 409 | Same key, still in-flight |
| `NOT_FOUND` | 404 | Route doesn't exist |
| `INTERNAL_ERROR` | 500 | Unhandled / unexpected errors |

### Key risks

| Risk                                         | Mitigation                                                                                |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `requestId` not on every log line            | Use `pino-http` middleware; verify in e2e log output                                      |
| Exception filter misses a TypeORM error type | Catch-all branch → `500 INTERNAL_ERROR`, unit tested                                      |
| e2e test DB isolation                        | Separate `TEST_DATABASE_URL`; `beforeEach` truncates tables                               |
| TypeScript strict failures at scaffold time  | Fix all errors before first commit, don't suppress with `any`                             |
| `ValidationPipe` not globally applied        | Register with `transform: true, whitelist: true, forbidNonWhitelisted: true` in `main.ts` |
