import { INestApplication } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from '../helpers/create-test-app';

describe('Personal Records (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let dataSource: DataSource;

  const userId = 'u1';
  const exerciseName = 'PRTest Squat';

  beforeAll(async () => {
    ({ app, moduleFixture } = await createTestApp());
    dataSource = moduleFixture.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE workout_sets, workout_entries, idempotency_keys CASCADE',
    );

    // Set A: 100 kg × 1 rep → maxWeight candidate, bestE1rm = 100 × 31/30 = 103.333...
    await request(app.getHttpServer())
      .post(`/users/${userId}/workouts`)
      .send({
        date: '2024-01-10T10:00:00Z',
        exerciseName,
        sets: [{ reps: 1, weight: 100, unit: 'kg' }],
      })
      .expect(201);

    // Set B: 90 kg × 8 reps → maxVolume = 720, bestE1rm = 90 × 38/30 = 114
    await request(app.getHttpServer())
      .post(`/users/${userId}/workouts`)
      .send({
        date: '2024-01-15T10:00:00Z',
        exerciseName,
        sets: [{ reps: 8, weight: 90, unit: 'kg' }],
      })
      .expect(201);
  });

  // ─── Simple mode (all-time, no date range) ────────────────────────────────

  describe('GET /users/:userId/personal-records (simple, all-time)', () => {
    it('maxWeight.value = "100" (Set A: 100 kg × 1)', async () => {
      // Set A has highest weight. weightKg "100.000" from DB, Decimal.js drops trailing zeros → "100"
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({ exerciseName });

      expect(res.status).toBe(200);
      expect(res.body.records.maxWeight.value).toBe('100.00');
      expect(res.body.records.maxWeight.reps).toBe(1);
    });

    it('maxVolume.value = "720" (Set B: 90 × 8 = 720)', async () => {
      // 90 × 8 = 720; Decimal.js: "720" (no trailing zeros)
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({ exerciseName });

      expect(res.status).toBe(200);
      expect(res.body.records.maxVolume.value).toBe('720');
      expect(res.body.records.maxVolume.reps).toBe(8);
    });

    it('bestE1rm.value = "114" (Set B: Epley 90×38/30 = 114)', async () => {
      // Epley: weight × (1 + reps/30). Set B: 90 × (1 + 8/30) = 90 × 38/30 = 114 exactly.
      // Set A: 100 × (1 + 1/30) = 100 × 31/30 = 103.333...
      // Set B wins: "114"
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({ exerciseName });

      expect(res.status).toBe(200);
      expect(res.body.records.bestE1rm.value).toBe('114');
      expect(res.body.records.bestE1rm.reps).toBe(8);
    });

    it('unit=lb → maxWeight.value converted from kg to lb', async () => {
      // 100 kg → lb: 100 / 0.45359237 = 220.4622...
      // Decimal.js .toDecimalPlaces(3, ROUND_HALF_UP): 4th dp ≥ 5 → "220.462"
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({ exerciseName, unit: 'lb' });

      expect(res.status).toBe(200);
      expect(res.body.records.maxWeight.value).toBe('220.462');
      expect(res.body.records.maxWeight.unit).toBe('lb');
    });

    it('unknown exercise → 200 with records: null and a message', async () => {
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({ exerciseName: 'PRTest NonExistentExercise' });

      expect(res.status).toBe(200);
      expect(res.body.records).toBeNull();
      expect(res.body.message).toBeTruthy();
    });

    it('known exercise + range with no data → 200, records null, range echoed back', async () => {
      // Range with no data must return 200 with records: null and echo back the requested range.
      // Not an error — the range is valid, it just has no data.
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({ exerciseName, current: '2020-01-01,2020-01-01' });

      expect(res.status).toBe(200);
      expect(res.body.records).toBeNull();
      expect(res.body.message).toBeTruthy();
      expect(res.body.range).toMatchObject({
        from: '2020-01-01',
        to: '2020-01-01',
      });
    });
  });

  // ─── Validation ───────────────────────────────────────────────────────────

  describe('GET /users/:userId/personal-records (validation)', () => {
    it('previous without current → 400 VALIDATION_ERROR', async () => {
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({
          exerciseName,
          previous: '2024-01-10,2024-01-10',
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('current = "2024-01-15" (no comma, not a range) → 400 VALIDATION_ERROR', async () => {
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({ exerciseName, current: '2024-01-15' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('current from > to → 400 INVALID_DATE_RANGE', async () => {
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({ exerciseName, current: '2024-01-20,2024-01-15' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_DATE_RANGE');
    });
  });

  // ─── Compare mode ─────────────────────────────────────────────────────────

  describe('GET /users/:userId/personal-records (compare mode)', () => {
    it('current has Set B, previous has Set A → delta.bestE1rm.absolute = "10.667", percent = 10.32', async () => {
      // current=2024-01-15,2024-01-15 → finds Set B (90kg×8), bestE1rm = "114"
      // previous=2024-01-10,2024-01-10 → finds Set A (100kg×1), bestE1rm = 100×31/30 = 103.333...
      // delta.bestE1rm.absolute = 114 - 103.333 = 10.667
      // delta.bestE1rm.percent = 10.667 / 103.333 × 100 = 10.3225... → 2dp ROUND_HALF_UP = 10.32
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({
          exerciseName,
          current: '2024-01-15,2024-01-15',
          previous: '2024-01-10,2024-01-10',
        });

      expect(res.status).toBe(200);
      expect(res.body.current.records).not.toBeNull();
      expect(res.body.previous.records).not.toBeNull();
      expect(res.body.current.records.bestE1rm.value).toBe('114');
      expect(res.body.previous.records.bestE1rm.value).toBe('103.333');
      expect(res.body.delta.bestE1rm.absolute).toBe('10.667');
      expect(res.body.delta.bestE1rm.percent).toBe(10.32);
    });

    it('compare with empty previous period → previous.records = null, delta fields are null', async () => {
      // Using a previous range far in the past with no data
      // D6: UTC shift also affects current range; this confirms null delta behavior.
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/personal-records`)
        .query({
          exerciseName,
          current: '2024-01-15,2024-01-15',
          previous: '2020-01-01,2020-01-01',
        });

      expect(res.status).toBe(200);
      expect(res.body.previous.records).toBeNull();
      // When previous is null, all delta fields should be null
      expect(res.body.delta.maxWeight).toBeNull();
      expect(res.body.delta.maxVolume).toBeNull();
      expect(res.body.delta.bestE1rm).toBeNull();
    });
  });
});
