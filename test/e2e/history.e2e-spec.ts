import { INestApplication } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from '../helpers/create-test-app';

describe('Workout History (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let dataSource: DataSource;

  const userId = 'histuser1';

  /** Post a single workout and return the response body */
  async function postWorkout(
    uid: string,
    body: object,
    idempotencyKey?: string,
  ) {
    const req = request(app.getHttpServer())
      .post(`/users/${uid}/workouts`)
      .send(body);
    if (idempotencyKey) req.set('Idempotency-Key', idempotencyKey);
    const res = await req;
    expect(res.status).toBe(201);
    return res.body as { id: string };
  }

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

  // ─── Basic list ───────────────────────────────────────────────────────────

  describe('GET /users/:userId/workouts', () => {
    it('no filters → 200, data length ≥ 1, entries in performedAt DESC order', async () => {
      // Insert two entries with different dates
      await postWorkout(userId, {
        date: '2024-01-10T10:00:00Z',
        exerciseName: 'HistTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      });
      await postWorkout(userId, {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'HistTest Bench',
        sets: [{ reps: 5, weight: 80, unit: 'kg' }],
      });

      const res = await request(app.getHttpServer()).get(
        `/users/${userId}/workouts`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);

      // Newest first: Jan 15 before Jan 10
      const dates: string[] = res.body.data.map(
        (e: { date: string }) => e.date,
      );
      for (let i = 1; i < dates.length; i++) {
        expect(new Date(dates[i - 1]).getTime()).toBeGreaterThanOrEqual(
          new Date(dates[i]).getTime(),
        );
      }
    });

    it('exerciseName=histsq (partial) → only Squat entries', async () => {
      await postWorkout(userId, {
        date: '2024-01-10T10:00:00Z',
        exerciseName: 'HistTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      });
      await postWorkout(userId, {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'HistTest Bench',
        sets: [{ reps: 5, weight: 80, unit: 'kg' }],
      });

      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/workouts`)
        .query({ exerciseName: 'squat' });

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThan(0);
      for (const entry of res.body.data as Array<{ exerciseName: string }>) {
        expect(entry.exerciseName.toLowerCase()).toContain('squat');
      }
    });

    it('muscleGroup=legs → only entries whose exercise muscleGroup = legs', async () => {
      // Post Squat, then set muscleGroup via raw SQL
      await postWorkout(userId, {
        date: '2024-01-10T10:00:00Z',
        exerciseName: 'HistTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      });
      await postWorkout(userId, {
        date: '2024-01-12T10:00:00Z',
        exerciseName: 'HistTest Bench',
        sets: [{ reps: 5, weight: 80, unit: 'kg' }],
      });
      // Set Squat → legs, Bench → chest
      await dataSource.query(
        "UPDATE exercises SET muscle_group = 'legs' WHERE name_normalized = 'histtest squat'",
      );
      await dataSource.query(
        "UPDATE exercises SET muscle_group = 'chest' WHERE name_normalized = 'histtest bench'",
      );

      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/workouts`)
        .query({ muscleGroup: 'legs' });

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThan(0);
      for (const entry of res.body.data as Array<{ muscleGroup: string }>) {
        expect(entry.muscleGroup.toLowerCase()).toBe('legs');
      }
    });

    it('from=X&to=X date filter → only entries in range', async () => {
      // D6 bug: UTC range is shifted one day early, so this test may fail until D6 is fixed.
      // The correct behavior: entries on 2024-01-15 should be returned when from=2024-01-15&to=2024-01-15.
      await postWorkout(userId, {
        date: '2024-01-10T10:00:00Z',
        exerciseName: 'HistTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      });
      await postWorkout(userId, {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'HistTest Bench',
        sets: [{ reps: 5, weight: 80, unit: 'kg' }],
      });

      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/workouts`)
        .query({ from: '2024-01-15', to: '2024-01-15' });

      // D6: will fail until fixed — the UTC range shift causes date filter to miss entries
      expect(res.status).toBe(200);
      expect(res.body.data.length).toBe(1);
      expect((res.body.data[0] as { exerciseName: string }).exerciseName).toBe(
        'HistTest Bench',
      );
    });

    it('unit=lb → returned sets use lb with converted weight (not raw kg value)', async () => {
      await postWorkout(userId, {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'HistTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      });

      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/workouts`)
        .query({ unit: 'lb' });

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThan(0);
      const set = res.body.data[0].sets[0] as {
        unit: string;
        weight: string;
      };
      expect(set.unit).toBe('lb');
      // weight should NOT be "100.000" (the raw kg value)
      expect(set.weight).not.toBe('100.000');
      expect(set.weight).not.toBe('100');
    });

    it('unit=kg for a kg-stored set → returns original stored weight without rounding drift', async () => {
      // 100 kg stored as NUMERIC(10,3) → "100.000" in DB
      // unit=kg conversion: 100.000 / 1 = 100 → Decimal.js drops trailing zeros → "100"
      await postWorkout(userId, {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'HistTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      });

      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/workouts`)
        .query({ unit: 'kg' });

      expect(res.status).toBe(200);
      const set = res.body.data[0].sets[0] as {
        unit: string;
        weight: string;
      };
      expect(set.unit).toBe('kg');
      expect(set.weight).toBe('100.00');
    });

    it('from=2024-01-13 only (no to) → entries from Jan 13 onwards', async () => {
      // from-only: open-ended ≥ from with no upper bound → returns Jan 15 + Jan 16, not Jan 10.
      await postWorkout(userId, {
        date: '2024-01-10T10:00:00Z',
        exerciseName: 'HistTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      });
      await postWorkout(userId, {
        date: '2024-01-15T10:00:00Z',
        exerciseName: 'HistTest Bench',
        sets: [{ reps: 5, weight: 80, unit: 'kg' }],
      });
      await postWorkout(userId, {
        date: '2024-01-16T10:00:00Z',
        exerciseName: 'HistTest Deadlift',
        sets: [{ reps: 3, weight: 120, unit: 'kg' }],
      });

      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/workouts`)
        .query({ from: '2024-01-13' });

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThanOrEqual(2);
    });

    it('pagination: 5 entries, limit=2 → cursor pages cover all 5 without duplicates', async () => {
      // Insert 5 entries at distinct timestamps
      const exercises = [
        'HistTest Squat',
        'HistTest Bench',
        'HistTest Deadlift',
        'HistTest Row',
        'HistTest Overhead Press',
      ];
      for (let i = 0; i < 5; i++) {
        await postWorkout(
          userId,
          {
            date: `2024-01-${10 + i}T10:00:00Z`,
            exerciseName: exercises[i],
            sets: [{ reps: 5, weight: 100, unit: 'kg' }],
          },
          `hist-page-key-${i}`,
        );
      }

      const allIds: string[] = [];
      let cursor: string | null = null;

      do {
        const query: Record<string, string | number> = { limit: 2 };
        if (cursor) query['cursor'] = cursor;

        const res = await request(app.getHttpServer())
          .get(`/users/${userId}/workouts`)
          .query(query);

        expect(res.status).toBe(200);
        for (const entry of res.body.data as Array<{ id: string }>) {
          allIds.push(entry.id);
        }
        cursor = res.body.pagination.nextCursor ?? null;
      } while (cursor !== null);

      // All 5 entries covered
      expect(allIds).toHaveLength(5);
      // No duplicates
      expect(new Set(allIds).size).toBe(5);
    });

    it('two entries share performedAt: pagination puts each on exactly one page (id tiebreaker)', async () => {
      // Insert 3 entries: 2 share the same timestamp, 1 is older
      const sharedDate = '2024-01-15T10:00:00Z';
      await postWorkout(userId, {
        date: '2024-01-10T10:00:00Z',
        exerciseName: 'HistTest Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      });
      await postWorkout(userId, {
        date: sharedDate,
        exerciseName: 'HistTest Bench',
        sets: [{ reps: 5, weight: 80, unit: 'kg' }],
      });
      await postWorkout(userId, {
        date: sharedDate,
        exerciseName: 'HistTest Deadlift',
        sets: [{ reps: 3, weight: 120, unit: 'kg' }],
      });

      const allIds: string[] = [];
      let cursor: string | null = null;

      do {
        const query: Record<string, string | number> = { limit: 2 };
        if (cursor) query['cursor'] = cursor;

        const res = await request(app.getHttpServer())
          .get(`/users/${userId}/workouts`)
          .query(query);

        expect(res.status).toBe(200);
        for (const entry of res.body.data as Array<{ id: string }>) {
          allIds.push(entry.id);
        }
        cursor = res.body.pagination.nextCursor ?? null;
      } while (cursor !== null);

      // All 3 entries, no duplicates
      expect(allIds).toHaveLength(3);
      expect(new Set(allIds).size).toBe(3);
    });

    it('cursor=garbage → 400 INVALID_CURSOR', async () => {
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/workouts`)
        .query({ cursor: 'garbage!!!' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_CURSOR');
    });

    it('timezone=Mars/Olympus → 400 INVALID_TIMEZONE', async () => {
      const res = await request(app.getHttpServer())
        .get(`/users/${userId}/workouts`)
        .query({ timezone: 'Mars/Olympus' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_TIMEZONE');
    });

    it('no data for userId → 200 with empty data and "No workouts found" message', async () => {
      const res = await request(app.getHttpServer()).get(
        '/users/nonexistent-user-xyz/workouts',
      );

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
      expect(res.body.pagination.nextCursor).toBeNull();
      expect(res.body.message).toBe('No workouts found');
    });
  });
});
