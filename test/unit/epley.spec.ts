/**
 * Unit tests for the Epley e1RM formula (DESIGN.md §1.3).
 *
 * Formula: weight × (1 + reps / 30)
 * Applied as-is even for reps = 1 (spec: "formula kept as-is even for reps = 1").
 * Returns unrounded Decimal; callers round to 3 dp ROUND_HALF_UP.
 *
 * All expected values computed by hand.
 */

import Decimal from 'decimal.js';
import { epley } from '../../src/common/pr/epley';

describe('epley — e1RM formula (DESIGN.md §1.3)', () => {
  it('90 kg × 8 reps = 114.000', () => {
    // 90 × (1 + 8/30) = 90 × (30/30 + 8/30) = 90 × 38/30 = 3420/30 = 114 exactly
    const result = epley('90', 8).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
    expect(result.toString()).toBe('114');
    expect(result.toFixed(3)).toBe('114.000');
  });

  it('100 kg × 1 rep = 103.333 (reps=1 uses formula as-is per spec)', () => {
    // 100 × (1 + 1/30) = 100 × 31/30 = 3100/30 = 103.333…
    // 4th decimal = 3 < 5 → round DOWN
    const result = epley('100', 1).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
    expect(result.toString()).toBe('103.333');
  });

  it('0 kg × any reps = 0', () => {
    // 0 × (1 + 10/30) = 0
    const result = epley('0', 10).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
    expect(result.toString()).toBe('0');
  });

  it('50 kg × 30 reps = 100.000', () => {
    // 50 × (1 + 30/30) = 50 × 2 = 100 exactly
    const result = epley('50', 30).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
    expect(result.toFixed(3)).toBe('100.000');
  });

  it('returns unrounded Decimal (caller is responsible for rounding)', () => {
    // 100 × (1 + 1/30) = 103.3333…  (recurring)
    const result = epley('100', 1);
    // Unrounded — has more than 3 decimal places
    expect(result.decimalPlaces()).toBeGreaterThan(3);
  });

  it('bestE1rm > maxWeight when reps > 0: epley(90,8)=114 > epley(100,1)=103.333', () => {
    // This is the key PR case: a lighter weight × more reps can beat max weight
    const e1rmB = epley('90', 8).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
    const e1rmA = epley('100', 1).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
    // 114 > 103.333
    expect(e1rmB.greaterThan(e1rmA)).toBe(true);
  });
});
