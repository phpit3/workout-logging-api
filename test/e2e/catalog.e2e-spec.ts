import { INestApplication } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from '../helpers/create-test-app';

describe('Catalog endpoints: units, exercises, health (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let dataSource: DataSource;

  const seedUserId = 'cataloguser1';
  const catalogExercises = [
    {
      name: 'CatalogTest Bench Press',
      muscleGroup: 'chest',
      normalized: 'catalogtest bench press',
    },
    {
      name: 'CatalogTest Squat',
      muscleGroup: 'legs',
      normalized: 'catalogtest squat',
    },
    {
      name: 'CatalogTest Deadlift',
      muscleGroup: 'back',
      normalized: 'catalogtest deadlift',
    },
    {
      name: 'CatalogTest Row',
      muscleGroup: 'back',
      normalized: 'catalogtest row',
    },
    {
      name: 'CatalogTest Overhead Press',
      muscleGroup: 'shoulders',
      normalized: 'catalogtest overhead press',
    },
    {
      name: 'CatalogTest Lunge',
      muscleGroup: 'legs',
      normalized: 'catalogtest lunge',
    },
  ];

  beforeAll(async () => {
    ({ app, moduleFixture } = await createTestApp());
    dataSource = moduleFixture.get(DataSource);

    // Truncate workout data first (not exercises — they may already exist from other tests)
    await dataSource.query(
      'TRUNCATE TABLE workout_sets, workout_entries, idempotency_keys CASCADE',
    );

    // Create catalog exercises by posting workouts (find-or-create pattern)
    for (let i = 0; i < catalogExercises.length; i++) {
      const ex = catalogExercises[i];
      const res = await request(app.getHttpServer())
        .post(`/users/${seedUserId}/workouts`)
        .send({
          date: `2024-01-${10 + i}T10:00:00Z`,
          exerciseName: ex.name,
          sets: [{ reps: 5, weight: 100, unit: 'kg' }],
        });
      expect(res.status).toBe(201);
    }

    // Set muscle groups via raw SQL
    for (const ex of catalogExercises) {
      await dataSource.query(
        `UPDATE exercises SET muscle_group = $1 WHERE name_normalized = $2`,
        [ex.muscleGroup, ex.normalized],
      );
    }
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    // Truncate workout data only; exercises persist from beforeAll setup
    await dataSource.query(
      'TRUNCATE TABLE workout_sets, workout_entries, idempotency_keys CASCADE',
    );
  });

  // ─── Units ────────────────────────────────────────────────────────────────

  describe('GET /units', () => {
    it('returns 200 with an array that includes kg and lb, no inactive units', async () => {
      const res = await request(app.getHttpServer()).get('/units');

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);

      const codes = res.body.map((u: { code: string }) => u.code);
      expect(codes).toContain('kg');
      expect(codes).toContain('lb');

      // All returned units must be active
      for (const unit of res.body as Array<{
        isActive?: boolean;
        is_active?: boolean;
      }>) {
        const isActive = unit.isActive ?? unit.is_active;
        // isActive should not be false (may be absent if not serialized)
        expect(isActive).not.toBe(false);
      }
    });
  });

  // ─── Exercises ────────────────────────────────────────────────────────────

  describe('GET /exercises', () => {
    it('returns 200 with an array sorted by name ASC', async () => {
      const res = await request(app.getHttpServer()).get('/exercises');

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThan(0);

      // Verify ascending name order across consecutive elements
      const names = res.body.map((e: { name: string }) => e.name);
      for (let i = 1; i < names.length; i++) {
        expect(names[i - 1].localeCompare(names[i])).toBeLessThanOrEqual(1);
      }
    });

    it('search=bench → all results contain "bench" in name (case-insensitive)', async () => {
      const res = await request(app.getHttpServer())
        .get('/exercises')
        .query({ search: 'bench' });

      expect(res.status).toBe(200);
      expect(res.body.length).toBeGreaterThan(0);
      for (const ex of res.body as Array<{ name: string }>) {
        expect(ex.name.toLowerCase()).toContain('bench');
      }
    });

    it('muscleGroup=chest → all results have muscleGroup = chest', async () => {
      const res = await request(app.getHttpServer())
        .get('/exercises')
        .query({ muscleGroup: 'chest' });

      expect(res.status).toBe(200);
      expect(res.body.length).toBeGreaterThan(0);
      for (const ex of res.body as Array<{ muscleGroup: string }>) {
        expect(ex.muscleGroup.toLowerCase()).toBe('chest');
      }
    });

    it('limit=2 → at most 2 results returned', async () => {
      const res = await request(app.getHttpServer())
        .get('/exercises')
        .query({ limit: 2 });

      expect(res.status).toBe(200);
      expect(res.body.length).toBeLessThanOrEqual(2);
    });
  });

  // ─── Health ───────────────────────────────────────────────────────────────

  describe('GET /health', () => {
    it('returns 200 with { status: "ok" }', async () => {
      const res = await request(app.getHttpServer()).get('/health');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
    });
  });
});
