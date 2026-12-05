/**
 * Benchmark seed script.
 *
 * Usage:
 *   npm run seed:benchmark                  # seed=42, skip if already seeded
 *   npm run seed:benchmark -- --reset       # delete bench-* rows, then re-seed
 *   npm run seed:benchmark -- --seed 123    # custom seed
 *
 * Dataset:
 *   bench-heavy          50,000 entries  ~175,000 sets
 *   bench-user-01..20       500 entries  ~1,750 sets each
 */
import { randomUUID } from 'crypto';
import * as dotenv from 'dotenv';
import Decimal from 'decimal.js';
import { AppDataSource } from '../data-source';

dotenv.config();

// ─── Guard ────────────────────────────────────────────────────────────────────

if (process.env['NODE_ENV'] === 'production') {
  console.error('Refusing to run benchmark seed in production.');
  process.exit(1);
}

// ─── Args ─────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const doReset = args.includes('--reset');
const seedIdx = args.indexOf('--seed');
const SEED = seedIdx !== -1 ? parseInt(args[seedIdx + 1], 10) : 42;

// ─── PRNG (xorshift32, no dependency) ────────────────────────────────────────

function makeRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return (): number => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0xffffffff; // [0, 1)
  };
}

// ─── Constants ────────────────────────────────────────────────────────────────

const HEAVY_USER = 'bench-heavy';
const HEAVY_COUNT = 50_000;
const LIGHT_COUNT = 500;
const LIGHT_USERS = Array.from(
  { length: 20 },
  (_, i) => `bench-user-${String(i + 1).padStart(2, '0')}`,
);

// Sets per entry drawn from this distribution (avg ≈ 3.5)
const SETS_DIST = [1, 1, 2, 3, 3, 4, 4, 4, 5, 5, 6];

// performed_at range: 2021-01-01 to 2024-12-31
const RANGE_START = Date.UTC(2021, 0, 1);
const RANGE_END = Date.UTC(2024, 11, 31);
const RANGE_DAYS = Math.floor((RANGE_END - RANGE_START) / 86_400_000) + 1; // 1461

// kg weight pool: 20 to 200 in 2.5-step increments
const KG_POOL: number[] = [];
for (let w = 20; w <= 200; w += 2.5) KG_POOL.push(w);

// lb weight pool: 45 to 405 in 5-step increments
const LB_POOL: number[] = [];
for (let w = 45; w <= 405; w += 5) LB_POOL.push(w);

const ENTRY_BATCH = 1_000; // 4 params × 1000 = 4,000  (limit 65,535)
const SET_BATCH = 500; // 10 params × 500  = 5,000  (limit 65,535)

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pickIndex(rng: () => number, length: number): number {
  return Math.floor(rng() * length);
}

/**
 * Build a weighted picker. weights[i] is the relative probability for index i.
 * Returns a function that maps rng() → index.
 */
function makeWeightedPicker(weights: number[]): (r: number) => number {
  const total = weights.reduce((a, b) => a + b, 0);
  const cumulative: number[] = [];
  let acc = 0;
  for (const w of weights) {
    acc += w / total;
    cumulative.push(acc);
  }
  return (r: number): number => {
    for (let i = 0; i < cumulative.length; i++) {
      if (r < cumulative[i]) return i;
    }
    return cumulative.length - 1;
  };
}

/** Format a duration in ms as a human-readable string. */
function elapsed(ms: number): string {
  if (ms < 1_000) return `${ms}ms`;
  return `${(ms / 1_000).toFixed(1)}s`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const totalStart = Date.now();

  await AppDataSource.initialize();
  const ds = AppDataSource;

  // ── Load units ──────────────────────────────────────────────────────────────
  const unitRows = (await ds.query(
    `SELECT code, factor_to_kg FROM units WHERE is_active = true`,
  )) as Array<{ code: string; factor_to_kg: string }>;

  if (unitRows.length === 0) {
    console.error(
      'No active units found. Run migrations and seed:exercises first.',
    );
    await ds.destroy();
    process.exit(1);
  }

  const unitMap: Record<string, string> = {};
  for (const u of unitRows) unitMap[u.code] = u.factor_to_kg;

  if (!unitMap['kg'] || !unitMap['lb']) {
    console.error('kg and lb units must exist. Run migrations first.');
    await ds.destroy();
    process.exit(1);
  }

  // ── Load exercises ──────────────────────────────────────────────────────────
  const exerciseRows = (await ds.query(
    `SELECT id, name_normalized FROM exercises ORDER BY name_normalized`,
  )) as Array<{ id: string; name_normalized: string }>;

  if (exerciseRows.length === 0) {
    console.error('No exercises found. Run seed:exercises first.');
    await ds.destroy();
    process.exit(1);
  }

  const exerciseIds = exerciseRows.map((e) => e.id);
  const exCount = exerciseIds.length;

  // Top 5 by name_normalized (after sort): Barbell Back Squat, Barbell Bench Press,
  // Barbell Curl, Barbell Deadlift, Barbell Front Squat — 40% combined weight.
  // Next 15 → 35%. Remaining → 25%.
  const weights: number[] = exerciseIds.map((_, i) => {
    if (i < 5) return 0.4 / 5;
    if (i < 20) return 0.35 / 15;
    return 0.25 / Math.max(1, exCount - 20);
  });
  const pickExercise = makeWeightedPicker(weights);

  // ── Reset ───────────────────────────────────────────────────────────────────
  if (doReset) {
    process.stdout.write('Deleting existing bench-* rows … ');
    await ds.query(`DELETE FROM workout_sets   WHERE user_id LIKE 'bench-%'`);
    await ds.query(`DELETE FROM workout_entries WHERE user_id LIKE 'bench-%'`);
    console.log('done.');
  }

  // ── Idempotency check ───────────────────────────────────────────────────────
  const [{ count }] = (await ds.query(
    `SELECT COUNT(*) AS count FROM workout_entries WHERE user_id = $1`,
    [HEAVY_USER],
  )) as [{ count: string }];

  if (Number(count) > 0) {
    console.log(
      `bench-heavy already has ${count} entries. ` +
        `Run with --reset to re-seed.`,
    );
    await ds.destroy();
    process.exit(0);
  }

  // ── Seed ────────────────────────────────────────────────────────────────────
  console.log(`Seeding with PRNG seed=${SEED} …`);

  const rng = makeRng(SEED);
  const allUsers = [HEAVY_USER, ...LIGHT_USERS];

  let totalEntries = 0;
  let totalSets = 0;

  for (const userId of allUsers) {
    const userStart = Date.now();
    const targetEntries = userId === HEAVY_USER ? HEAVY_COUNT : LIGHT_COUNT;

    // ── Generate entries ───────────────────────────────────────────────────────
    type EntryRow = {
      id: string;
      userId: string;
      exerciseId: string;
      performedAt: Date;
    };

    // We collect used timestamps so 5% of entries can reuse one.
    const usedTimestamps: Date[] = [];
    const entries: EntryRow[] = [];

    for (let i = 0; i < targetEntries; i++) {
      const exerciseId = exerciseIds[pickExercise(rng())];

      let performedAt: Date;
      if (usedTimestamps.length > 0 && rng() < 0.05) {
        // Reuse an existing timestamp (forces id tiebreaker in keyset pagination)
        performedAt = usedTimestamps[pickIndex(rng, usedTimestamps.length)];
      } else {
        const dayOffset = Math.floor(rng() * RANGE_DAYS);
        const hourOffset = Math.floor(rng() * 15 + 6) * 3_600_000; // 06:00–20:00
        performedAt = new Date(
          RANGE_START + dayOffset * 86_400_000 + hourOffset,
        );
        usedTimestamps.push(performedAt);
      }

      entries.push({ id: randomUUID(), userId, exerciseId, performedAt });
    }

    // ── Generate sets ──────────────────────────────────────────────────────────
    type SetRow = {
      id: string;
      entryId: string;
      setIndex: number;
      reps: number;
      weight: string;
      unit: string;
      weightKg: string;
      userId: string;
      exerciseId: string;
      performedAt: Date;
    };

    const sets: SetRow[] = [];

    for (const entry of entries) {
      const numSets = SETS_DIST[pickIndex(rng, SETS_DIST.length)];

      for (let si = 0; si < numSets; si++) {
        const reps = Math.floor(rng() * 15) + 1; // 1–15

        let weight: string;
        let unit: string;

        if (rng() < 0.03) {
          // 3% bodyweight
          weight = '0';
          unit = 'kg';
        } else {
          unit = rng() < 0.6 ? 'kg' : 'lb';
          if (unit === 'kg') {
            let base = KG_POOL[pickIndex(rng, KG_POOL.length)];
            if (rng() < 0.1) base = parseFloat((base + 0.25).toFixed(2));
            weight = base.toFixed(2);
          } else {
            let base = LB_POOL[pickIndex(rng, LB_POOL.length)];
            if (rng() < 0.1) base = parseFloat((base + 2.5).toFixed(2));
            weight = base.toFixed(2);
          }
        }

        // Production formula — no reimplementation
        const weightKg = new Decimal(weight)
          .mul(unitMap[unit])
          .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
          .toString();

        sets.push({
          id: randomUUID(),
          entryId: entry.id,
          setIndex: si,
          reps,
          weight,
          unit,
          weightKg,
          userId: entry.userId,
          exerciseId: entry.exerciseId,
          performedAt: entry.performedAt,
        });
      }
    }

    // ── Insert inside a single transaction ────────────────────────────────────
    await ds.transaction(async (manager) => {
      // Disable timeouts for this long-running seed transaction
      await manager.query(`SET LOCAL statement_timeout = 0`);
      await manager.query(`SET LOCAL idle_in_transaction_session_timeout = 0`);

      // Batch INSERT entries (1,000 per batch, 4 params each)
      for (let i = 0; i < entries.length; i += ENTRY_BATCH) {
        const batch = entries.slice(i, i + ENTRY_BATCH);
        const placeholders = batch
          .map((_, j) => {
            const b = j * 4;
            return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4})`;
          })
          .join(', ');
        const values = batch.flatMap((e) => [
          e.id,
          e.userId,
          e.exerciseId,
          e.performedAt,
        ]);
        await manager.query(
          `INSERT INTO workout_entries (id, user_id, exercise_id, performed_at)
           VALUES ${placeholders}`,
          values,
        );
      }

      // Batch INSERT sets (500 per batch, 10 params each)
      for (let i = 0; i < sets.length; i += SET_BATCH) {
        const batch = sets.slice(i, i + SET_BATCH);
        const placeholders = batch
          .map((_, j) => {
            const b = j * 10;
            return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10})`;
          })
          .join(', ');
        const values = batch.flatMap((s) => [
          s.id,
          s.entryId,
          s.setIndex,
          s.reps,
          s.weight,
          s.unit,
          s.weightKg,
          s.userId,
          s.exerciseId,
          s.performedAt,
        ]);
        await manager.query(
          `INSERT INTO workout_sets
             (id, entry_id, set_index, reps, weight, unit, weight_kg,
              user_id, exercise_id, performed_at)
           VALUES ${placeholders}`,
          values,
        );
      }
    });

    totalEntries += entries.length;
    totalSets += sets.length;
    console.log(
      `  ${userId.padEnd(20)} ${String(entries.length).padStart(6)} entries  ` +
        `${String(sets.length).padStart(7)} sets  (${elapsed(Date.now() - userStart)})`,
    );
  }

  // ── ANALYZE ─────────────────────────────────────────────────────────────────
  process.stdout.write('Running ANALYZE … ');
  await ds.query(`ANALYZE workout_entries, workout_sets`);
  console.log('done.');

  // ── Summary + assertions ─────────────────────────────────────────────────────
  console.log(
    `\nTotal: ${totalEntries.toLocaleString()} entries, ` +
      `${totalSets.toLocaleString()} sets  (${elapsed(Date.now() - totalStart)})`,
  );

  // Verify row counts from the DB
  const [{ heavy }] = (await ds.query(
    `SELECT COUNT(*) AS heavy FROM workout_entries WHERE user_id = $1`,
    [HEAVY_USER],
  )) as [{ heavy: string }];

  if (Number(heavy) !== HEAVY_COUNT) {
    console.error(
      `ASSERTION FAILED: bench-heavy has ${heavy} entries, expected ${HEAVY_COUNT}`,
    );
    await ds.destroy();
    process.exit(1);
  }

  for (const u of LIGHT_USERS) {
    const [{ c }] = (await ds.query(
      `SELECT COUNT(*) AS c FROM workout_entries WHERE user_id = $1`,
      [u],
    )) as [{ c: string }];
    if (Number(c) !== LIGHT_COUNT) {
      console.error(
        `ASSERTION FAILED: ${u} has ${c} entries, expected ${LIGHT_COUNT}`,
      );
      await ds.destroy();
      process.exit(1);
    }
  }

  console.log('All assertions passed.');
  await ds.destroy();
}

main().catch((err: unknown) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
