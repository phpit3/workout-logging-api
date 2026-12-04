# ESTIMATE.md — Workout Logging API

> Date: 2026-12-04

**Total: ~12 hours (≈ 1.5 working days)**, working together with Claude Code.

| Phase | Scope                                                                                                | Estimate |
| ----- | ---------------------------------------------------------------------------------------------------- | -------- |
| 0     | Design and documentation (`ESTIMATE.md`, `DESIGN.md`, `AI_WORKFLOW.md`, `CLAUDE.md`), roadmap        | 1.5h     |
| 1     | Foundation: NestJS scaffold, config, logging, error filter, Docker Compose, health check, e2e        | 0.75h    |
| 2     | Base data: migrations, `units` + `UnitService`, `exercises` + seed, `GET /units`, `GET /exercises`   | 0.75h    |
| 3     | Workout logging: single + bulk (atomic), validation, idempotency                                     | 1.5h     |
| 4     | History: filters (name, date, muscle group), cursor pagination, timezone, unit conversion            | 1h       |
| 5     | Personal records: max weight, max volume, best e1RM, compare two ranges                              | 1h       |
| 6     | Unit tests, e2e tests, edge cases                                                                    | 1.5h     |
| 7     | Performance: seed 50k entries, `EXPLAIN ANALYZE`, index tuning                                       | 1h       |
| 8     | Redis cache for PRs, before/after measurement                                                        | 1h       |
| 9     | Documentation and final checks: README, finalize `AI_WORKFLOW.md`, clean clone + `docker compose up` | 1h       |
| —     | Buffer / debugging (~10%)                                                                            | 1h       |
|       | **Total**                                                                                            | **~12h** |
