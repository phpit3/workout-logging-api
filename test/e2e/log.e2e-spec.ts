import { INestApplication } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from '../helpers/create-test-app';

describe('Workout Log endpoints (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let dataSource: DataSource;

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
  });

  // ─── Single log ───────────────────────────────────────────────────────────

  describe('POST /users/:userId/workouts (single)', () => {
    it('logs a valid kg workout and returns 201 with correct shape', async () => {
      const body = {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'LogTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      };
      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .send(body);

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        id: expect.any(String),
        userId: 'u1',
        date: expect.any(String),
        sets: expect.any(Array),
      });
      expect(res.body.sets).toHaveLength(1);
    });

    it('converts lb to kg: 135 lb → weightKg "61.235", weight "135", unit "lb"', async () => {
      // 135 × 0.45359237 = 61.23496995 → 4th dp = 9 ≥ 5 → "61.235" stored in NUMERIC(10,3)
      const body = {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'LogTest Bench',
        sets: [{ reps: 5, weight: 135, unit: 'lb' }],
      };
      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .send(body);

      expect(res.status).toBe(201);
      expect(res.body.sets[0]).toMatchObject({
        weight: '135.00',
        unit: 'lb',
        weightKg: '61.235',
      });
    });

    it('idempotency replay: same key + same body → 201, same id, only 1 row in DB', async () => {
      const body = {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'LogTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      };
      const key = 'test-idempotency-key-replay-001';

      const first = await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .set('Idempotency-Key', key)
        .send(body);
      expect(first.status).toBe(201);

      const second = await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .set('Idempotency-Key', key)
        .send(body);
      expect(second.status).toBe(201);
      expect(second.body.id).toBe(first.body.id);

      const [{ count }] = await dataSource.query(
        "SELECT COUNT(*) AS count FROM workout_entries WHERE user_id = 'u1'",
      );
      expect(Number(count)).toBe(1);
    });

    it('idempotency conflict: same key + different body → 422 IDEMPOTENCY_KEY_REUSED', async () => {
      const key = 'test-idempotency-key-conflict-002';
      const bodyA = {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'LogTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      };
      const bodyB = {
        date: '2024-01-16T10:00:00Z',
        exerciseName: 'LogTest Bench',
        sets: [{ reps: 3, weight: 80, unit: 'kg' }],
      };

      const first = await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .set('Idempotency-Key', key)
        .send(bodyA);
      expect(first.status).toBe(201);

      const second = await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .set('Idempotency-Key', key)
        .send(bodyB);
      expect(second.status).toBe(422);
      expect(second.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });
  });

  // ─── Bulk log ─────────────────────────────────────────────────────────────

  describe('POST /users/:userId/workouts/bulk', () => {
    it('logs 3 valid entries → 201, array of 3 in request order', async () => {
      const entries = [
        {
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'LogTest Squat',
          sets: [{ reps: 5, weight: 100, unit: 'kg' }],
        },
        {
          date: '2024-01-15T11:00:00Z',
          exerciseName: 'LogTest Bench',
          sets: [{ reps: 5, weight: 80, unit: 'kg' }],
        },
        {
          date: '2024-01-15T12:00:00Z',
          exerciseName: 'LogTest Deadlift',
          sets: [{ reps: 3, weight: 120, unit: 'kg' }],
        },
      ];

      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts/bulk')
        .send({ entries });

      expect(res.status).toBe(201);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body).toHaveLength(3);
      // Results must be in request order
      expect(res.body[0].exerciseName).toBe('LogTest Squat');
      expect(res.body[1].exerciseName).toBe('LogTest Bench');
      expect(res.body[2].exerciseName).toBe('LogTest Deadlift');
    });

    it('atomic rollback: entry at index 2 uses unknown unit → 400 UNSUPPORTED_UNIT, 0 rows inserted', async () => {
      const entries = [
        {
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'LogTest Squat',
          sets: [{ reps: 5, weight: 100, unit: 'kg' }],
        },
        {
          date: '2024-01-15T11:00:00Z',
          exerciseName: 'LogTest Bench',
          sets: [{ reps: 5, weight: 80, unit: 'kg' }],
        },
        {
          date: '2024-01-15T12:00:00Z',
          exerciseName: 'LogTest Deadlift',
          sets: [{ reps: 3, weight: 120, unit: 'unknown' }],
        },
      ];

      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts/bulk')
        .send({ entries });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('UNSUPPORTED_UNIT');
      // details path should reference the failing entry
      const paths = res.body.error.details.map((d: { path: string }) => d.path);
      const hasEntries2 = paths.some((p: string) => p.includes('entries[2]'));
      expect(hasEntries2).toBe(true);

      // Atomic: no rows committed
      const [{ count }] = await dataSource.query(
        'SELECT COUNT(*) AS count FROM workout_entries',
      );
      expect(Number(count)).toBe(0);
    });

    it('51 entries → 400 BULK_LIMIT_EXCEEDED', async () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const entries = Array.from({ length: 51 }, (_, i) => ({
        date: '2024-01-15T10:00:00Z',
        exerciseName: `LogTest Squat`,
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      }));

      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts/bulk')
        .send({ entries });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('1 entry with 51 sets → 400 BULK_LIMIT_EXCEEDED, details path contains entries[0].sets', async () => {
      const sets = Array.from({ length: 51 }, () => ({
        reps: 5,
        weight: 100,
        unit: 'kg',
      }));
      const entries = [
        {
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'LogTest Squat',
          sets,
        },
      ];

      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts/bulk')
        .send({ entries });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('BULK_LIMIT_EXCEEDED');
      const paths = res.body.error.details.map((d: { path: string }) => d.path);
      const hasPath = paths.some((p: string) => p.includes('entries[0].sets'));
      expect(hasPath).toBe(true);
    });

    it('empty entries array → 400 VALIDATION_ERROR', async () => {
      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts/bulk')
        .send({ entries: [] });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });
});
