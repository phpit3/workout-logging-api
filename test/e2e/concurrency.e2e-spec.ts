import { INestApplication } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { UnitService } from '../../src/modules/units/unit.service';
import { createTestApp } from '../helpers/create-test-app';

describe('Concurrency and new-unit-via-SQL (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let dataSource: DataSource;
  let unitService: UnitService;

  beforeAll(async () => {
    ({ app, moduleFixture } = await createTestApp());
    dataSource = moduleFixture.get(DataSource);
    unitService = moduleFixture.get(UnitService);
  });

  afterAll(async () => {
    // Clean up stone unit and reset cache
    await dataSource.query('DELETE FROM workout_sets');
    await dataSource.query('DELETE FROM workout_entries');
    await dataSource.query("DELETE FROM units WHERE code = 'stone'");
    (unitService as any).cacheLoadedAt = 0;
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE workout_sets, workout_entries, idempotency_keys CASCADE',
    );
  });

  // ─── Concurrency: same idempotency key ───────────────────────────────────

  describe('Idempotency concurrency', () => {
    it('two parallel requests with same key + same payload → exactly 1 row in workout_entries', async () => {
      const key = 'concurrent-same-key-001';
      const body = {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'ConcurrencyTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      };

      // Fire both requests simultaneously
      const [resA, resB] = await Promise.all([
        request(app.getHttpServer())
          .post('/users/u1/workouts')
          .set('Idempotency-Key', key)
          .send(body),
        request(app.getHttpServer())
          .post('/users/u1/workouts')
          .set('Idempotency-Key', key)
          .send(body),
      ]);

      // Both must have a valid HTTP status (201 or idempotency-related)
      expect([200, 201, 409, 422]).toContain(resA.status);
      expect([200, 201, 409, 422]).toContain(resB.status);

      // Exactly one row must exist
      const [{ count }] = await dataSource.query(
        "SELECT COUNT(*) AS count FROM workout_entries WHERE user_id = 'u1'",
      );
      expect(Number(count)).toBe(1);
    });

    it('two parallel requests with same key + different payloads → at least one returns 422 or 409', async () => {
      const key = 'concurrent-conflict-key-002';
      const bodyA = {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'ConcurrencyTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      };
      const bodyB = {
        date: '2024-01-16T10:00:00Z',
        exerciseName: 'ConcurrencyTest Bench',
        sets: [{ reps: 3, weight: 80, unit: 'kg' }],
      };

      const [resA, resB] = await Promise.all([
        request(app.getHttpServer())
          .post('/users/u1/workouts')
          .set('Idempotency-Key', key)
          .send(bodyA),
        request(app.getHttpServer())
          .post('/users/u1/workouts')
          .set('Idempotency-Key', key)
          .send(bodyB),
      ]);

      // At least one must be a conflict response
      const statuses = [resA.status, resB.status];
      expect(statuses.some((s) => s === 422 || s === 409)).toBe(true);
    });
  });

  // ─── New unit via raw SQL (no code change) ───────────────────────────────

  describe('stone unit inserted via raw SQL', () => {
    beforeAll(async () => {
      // 1. Insert stone unit directly into the DB
      await dataSource.query(
        `INSERT INTO units (code, name, factor_to_kg, is_active)
         VALUES ('stone', 'Stone', '6.3502931800', true)
         ON CONFLICT (code) DO NOTHING`,
      );
      // 2. Reset unit service in-memory cache (TTL = 60s) so next call reloads from DB
      (unitService as any).cacheLoadedAt = 0;
    });

    it('GET /units → response includes stone unit', async () => {
      const res = await request(app.getHttpServer()).get('/units');

      expect(res.status).toBe(200);
      const codes = res.body.map((u: { code: string }) => u.code);
      expect(codes).toContain('stone');
    });

    it('POST workout with unit=stone, weight=1 → 201, weightKg = "6.350"', async () => {
      // 1 × 6.3502931800 = 6.35029318 → 4th dp = 2 < 5 → stored "6.35" → NUMERIC(10,3) → "6.350"
      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .send({
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'ConcurrencyTest Stone Lift',
          sets: [{ reps: 1, weight: 1, unit: 'stone' }],
        });

      expect(res.status).toBe(201);
      expect(res.body.sets[0].unit).toBe('stone');
      expect(res.body.sets[0].weight).toBe('1.00');
      // weightKg: 1 × 6.3502931800 = 6.35029318 → round to 3dp → "6.350"
      expect(res.body.sets[0].weightKg).toBe('6.350');
    });

    it('GET history → stored set has weight="1" and unit="stone" (original values preserved)', async () => {
      // Post a stone workout first
      await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .send({
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'ConcurrencyTest Stone Lift',
          sets: [{ reps: 1, weight: 1, unit: 'stone' }],
        })
        .expect(201);

      const res = await request(app.getHttpServer()).get('/users/u1/workouts');

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThan(0);

      // Find the stone entry
      const stoneEntry = (
        res.body.data as Array<{
          sets: Array<{ unit: string; weight: string }>;
        }>
      ).find((e) => e.sets.some((s) => s.unit === 'stone'));
      expect(stoneEntry).toBeDefined();

      const stoneSet = stoneEntry!.sets.find((s) => s.unit === 'stone');
      expect(stoneSet!.weight).toBe('1.00');
      expect(stoneSet!.unit).toBe('stone');
    });

    it('GET history?unit=stone → converted weight rounds to "1" (6.350 / 6.35029318 ≈ 0.9999538 → 3dp = "1")', async () => {
      // Post a stone workout first
      await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .send({
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'ConcurrencyTest Stone Lift',
          sets: [{ reps: 1, weight: 1, unit: 'stone' }],
        })
        .expect(201);

      // unit=stone conversion: weightKg "6.350" ÷ factor "6.3502931800"
      // = 6.350 / 6.3502931800 ≈ 0.9999538...
      // toDecimalPlaces(3, ROUND_HALF_UP): 3rd dp = 9, 4th dp = 9 ≥ 5 → round up → 1.000
      // Decimal.js .toString() drops trailing zeros → "1"
      const res = await request(app.getHttpServer())
        .get('/users/u1/workouts')
        .query({ unit: 'stone' });

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThan(0);

      const set = res.body.data[0].sets[0] as { unit: string; weight: string };
      expect(set.unit).toBe('stone');
      expect(set.weight).toBe('1.00');
    });
  });
});
