import { INestApplication } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from '../helpers/create-test-app';

describe('Edge cases and validation (e2e)', () => {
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

  // ─── Single workout DTO validation table ──────────────────────────────────

  describe('POST /users/u1/workouts — DTO validation', () => {
    it.each([
      [
        'date = null',
        {
          date: null,
          exerciseName: 'EdgeTest',
          sets: [{ reps: 5, weight: 100, unit: 'kg' }],
        },
      ],
      [
        'date without timezone offset',
        {
          date: '2024-01-15',
          exerciseName: 'EdgeTest',
          sets: [{ reps: 5, weight: 100, unit: 'kg' }],
        },
      ],
      [
        'reps = 0',
        {
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'EdgeTest',
          sets: [{ reps: 0, weight: 100, unit: 'kg' }],
        },
      ],
      [
        'reps = -1',
        {
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'EdgeTest',
          sets: [{ reps: -1, weight: 100, unit: 'kg' }],
        },
      ],
      [
        'weight = -1',
        {
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'EdgeTest',
          sets: [{ reps: 5, weight: -1, unit: 'kg' }],
        },
      ],
      [
        'weight = 1.123 (3 decimal places, max is 2)',
        {
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'EdgeTest',
          sets: [{ reps: 5, weight: 1.123, unit: 'kg' }],
        },
      ],
      [
        'sets = [] (empty array)',
        { date: '2024-01-15T10:00:00Z', exerciseName: 'EdgeTest', sets: [] },
      ],
    ])('%s → 400 VALIDATION_ERROR', async (_label: string, body: object) => {
      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .send(body);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.requestId).toBeTruthy();
    });
  });

  // ─── Bulk validation ──────────────────────────────────────────────────────

  describe('POST /users/u1/workouts/bulk — validation', () => {
    it('empty entries array → 400 VALIDATION_ERROR', async () => {
      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts/bulk')
        .send({ entries: [] });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('51 entries → 400 VALIDATION_ERROR', async () => {
      const entries = Array.from({ length: 51 }, () => ({
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'EdgeTest',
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

      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts/bulk')
        .send({
          entries: [
            {
              date: '2024-01-15T10:00:00Z',
              exerciseName: 'EdgeTest',
              sets,
            },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('BULK_LIMIT_EXCEEDED');
      const paths = res.body.error.details.map((d: { path: string }) => d.path);
      expect(paths.some((p: string) => p.includes('entries[0].sets'))).toBe(
        true,
      );
    });
  });

  // ─── userId validation ────────────────────────────────────────────────────

  describe('userId param validation', () => {
    it('POST /users/!bad/workouts → 400 VALIDATION_ERROR (invalid userId chars)', async () => {
      const res = await request(app.getHttpServer())
        .post('/users/!bad/workouts')
        .send({
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'EdgeTest',
          sets: [{ reps: 5, weight: 100, unit: 'kg' }],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('GET /users/!bad/workouts → 400 VALIDATION_ERROR (invalid userId chars)', async () => {
      const res = await request(app.getHttpServer()).get(
        '/users/!bad/workouts',
      );

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  // ─── Empty range / no data ────────────────────────────────────────────────

  describe('GET /users/u1/workouts — empty result', () => {
    it('no data in date range → 200 with empty data and "No workouts found" message', async () => {
      // D6 note: date filter test — UTC range shift may cause unexpected results;
      // correct behavior is 200 empty when querying a range with no data.
      const res = await request(app.getHttpServer())
        .get('/users/u1/workouts')
        .query({ from: '2020-01-01', to: '2020-01-01' });

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
      expect(res.body.message).toBe('No workouts found');
    });
  });

  // ─── Unsupported unit ─────────────────────────────────────────────────────

  describe('POST /users/u1/workouts — unsupported unit', () => {
    it('unit="stone" (not seeded) → 400 UNSUPPORTED_UNIT, details[0].path contains sets[0].unit', async () => {
      const res = await request(app.getHttpServer())
        .post('/users/u1/workouts')
        .send({
          date: '2024-01-15T10:00:00Z',
          exerciseName: 'EdgeTest',
          sets: [{ reps: 5, weight: 1, unit: 'stone' }],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('UNSUPPORTED_UNIT');
      // AppError details ARE preserved (not the D1 bug path)
      expect(res.body.error.details.length).toBeGreaterThan(0);
      const paths = res.body.error.details.map((d: { path: string }) => d.path);
      expect(paths.some((p: string) => p.includes('unit'))).toBe(true);
    });
  });
});
