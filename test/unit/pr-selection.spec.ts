/**
 * Unit tests for PR metric computation and tie-break logic (DESIGN.md §1.3).
 *
 * Three PR metrics (computed per set, using weight_kg):
 *   maxWeight  = weight_kg
 *   maxVolume  = reps × weight_kg
 *   bestE1rm   = Epley: weight_kg × (1 + reps/30)
 *
 * Tie-break (DESIGN.md §1.3): ORDER BY metric DESC, performed_at DESC, id DESC
 *   → most recent set wins; if same timestamp, highest id wins.
 *
 * These tests verify pure formulas and sort-key ordering.
 * Actual DB ordering is verified in e2e tests.
 *
 * All expected values computed by hand.
 */

import Decimal from 'decimal.js';
import { epley } from '../../src/common/pr/epley';

// ─── Helper: compute each metric value as a Decimal string ─────────────────

function maxWeightValue(weightKg: string): string {
  // maxWeight metric = weight_kg directly (DESIGN.md §1.3)
  return new Decimal(weightKg)
    .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
    .toString();
}

function maxVolumeValue(weightKg: string, reps: number): string {
  // maxVolume metric = reps × weight_kg (DESIGN.md §1.3)
  return new Decimal(weightKg)
    .mul(reps)
    .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
    .toString();
}

function bestE1rmValue(weightKg: string, reps: number): string {
  // bestE1rm metric = Epley formula (DESIGN.md §1.3)
  return epley(weightKg, reps)
    .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
    .toString();
}

// ─── Reference sets A and B from the test plan ─────────────────────────────
//   Set A: 100 kg × 1 rep
//   Set B: 90  kg × 8 reps

describe('PR metric computation — Set A (100 kg × 1) vs Set B (90 kg × 8)', () => {
  it('maxWeight: Set A wins (100 > 90)', () => {
    // 100 vs 90
    expect(Number(maxWeightValue('100'))).toBeGreaterThan(
      Number(maxWeightValue('90')),
    );
    expect(maxWeightValue('100')).toBe('100');
    expect(maxWeightValue('90')).toBe('90');
  });

  it('maxVolume: Set B wins — 90×8=720 > 100×1=100', () => {
    // Set A: 100 × 1 = 100
    // Set B: 90 × 8 = 720
    expect(maxVolumeValue('100', 1)).toBe('100');
    expect(maxVolumeValue('90', 8)).toBe('720');
    expect(Number(maxVolumeValue('90', 8))).toBeGreaterThan(
      Number(maxVolumeValue('100', 1)),
    );
  });

  it('bestE1rm: Set B wins — epley(90,8)=114 > epley(100,1)=103.333', () => {
    // Set A: 100 × (1 + 1/30) = 100 × 31/30 = 103.333…  → 103.333
    // Set B: 90  × (1 + 8/30) = 90  × 38/30 = 114.000   → 114
    expect(bestE1rmValue('100', 1)).toBe('103.333');
    expect(bestE1rmValue('90', 8)).toBe('114');
    expect(Number(bestE1rmValue('90', 8))).toBeGreaterThan(
      Number(bestE1rmValue('100', 1)),
    );
  });

  it('the three metrics can come from DIFFERENT sets', () => {
    // This is the key multi-winner scenario from the test plan
    const aWeight = new Decimal(maxWeightValue('100'));
    const bWeight = new Decimal(maxWeightValue('90'));
    const aVolume = new Decimal(maxVolumeValue('100', 1));
    const bVolume = new Decimal(maxVolumeValue('90', 8));
    const aE1rm = new Decimal(bestE1rmValue('100', 1));
    const bE1rm = new Decimal(bestE1rmValue('90', 8));

    expect(aWeight.greaterThan(bWeight)).toBe(true); // A wins maxWeight
    expect(bVolume.greaterThan(aVolume)).toBe(true); // B wins maxVolume
    expect(bE1rm.greaterThan(aE1rm)).toBe(true); // B wins bestE1rm
  });
});

describe('PR tie-break — ORDER BY metric DESC, performed_at DESC, id DESC', () => {
  it('a later performed_at makes a set take priority over an equal metric value', () => {
    // Two sets with identical weight_kg:
    //   Set A: performedAt = 2024-01-10 (earlier)
    //   Set C: performedAt = 2024-01-15 (later)
    // Both have maxWeight = 100; C is more recent → C wins (performed_at DESC)
    const A = {
      weightKg: '100',
      performedAt: new Date('2024-01-10T00:00:00Z'),
      id: 'aaa',
    };
    const C = {
      weightKg: '100',
      performedAt: new Date('2024-01-15T00:00:00Z'),
      id: 'ccc',
    };

    // Sort key: performed_at DESC (later = higher sort priority)
    const winner = [A, C].sort(
      (x, y) =>
        y.performedAt.getTime() - x.performedAt.getTime() ||
        (y.id > x.id ? 1 : -1),
    )[0];

    expect(winner.id).toBe('ccc'); // C wins: later date
  });

  it('when performed_at is equal, the lexicographically higher id wins', () => {
    // Both sets performed at the exact same time (e.g. inserted via bulk log)
    // Set A: id = 'aaa-000-lower'
    // Set C: id = 'ccc-999-higher'  ← lexicographically greater
    const sameTime = new Date('2024-01-15T00:00:00Z');
    const A = { weightKg: '100', performedAt: sameTime, id: 'aaa-000-lower' };
    const C = { weightKg: '100', performedAt: sameTime, id: 'ccc-999-higher' };

    const winner = [A, C].sort(
      (x, y) =>
        y.performedAt.getTime() - x.performedAt.getTime() ||
        (y.id > x.id ? 1 : -1),
    )[0];

    expect(winner.id).toBe('ccc-999-higher'); // C wins: higher id
  });

  it('a set with higher metric value wins regardless of time (metric is primary sort key)', () => {
    // Set A: weight=100, performed 2024-01-15 (more recent)
    // Set B: weight=90,  performed 2024-01-10 (older)
    // maxWeight sort: A > B, so A wins even though B could be "first" by some logic
    const A = {
      weightKg: '100',
      performedAt: new Date('2024-01-15T00:00:00Z'),
    };
    const B = { weightKg: '90', performedAt: new Date('2024-01-10T00:00:00Z') };

    const aValue = new Decimal(maxWeightValue(A.weightKg));
    const bValue = new Decimal(maxWeightValue(B.weightKg));

    expect(aValue.greaterThan(bValue)).toBe(true); // A's metric beats B's
  });
});
