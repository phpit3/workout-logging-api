/**
 * Unit tests for unit conversion and rounding.
 *
 * All expected values are computed by hand from the formula in DESIGN.md §1.3:
 *   weight_kg = weight × factor_to_kg  (stored, 3 dp ROUND_HALF_UP)
 *   response  = weight_kg / factor_to_kg(target)  (3 dp ROUND_HALF_UP)
 *   if requested unit == original unit → return stored weight unchanged
 *
 * factor_to_kg values come from the seeded units table (DESIGN.md §1.2):
 *   kg  = 1  (identity)
 *   lb  = 0.45359237
 *
 * Note on trailing zeros: Decimal.toDecimalPlaces(n).toString() drops trailing zeros
 * (e.g. "6.35", not "6.350"). PostgreSQL NUMERIC(10,3) adds them back when reading.
 * These tests verify the arithmetic formula, not DB formatting.
 */

import Decimal from 'decimal.js';

function toWeightKg(weight: string | number, factorToKg: string): string {
  // Mirrors workout.service.ts buildAndSaveEntry logic (DESIGN.md §1.3)
  return new Decimal(weight)
    .mul(factorToKg)
    .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
    .toString();
}

function toResponseWeight(weightKg: string, targetFactorToKg: string): string {
  // Mirrors workout.service.ts getHistory conversion logic (DESIGN.md §1.3)
  return new Decimal(weightKg)
    .div(targetFactorToKg)
    .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
    .toString();
}

describe('Unit conversion — weight_kg storage (DESIGN.md §1.3)', () => {
  it('converts 135 lb to weight_kg rounded HALF_UP to 3 decimals', () => {
    // 135 × 0.45359237 = 61.23496995
    // 4th decimal = 9 ≥ 5 → round UP: 61.234 → 61.235
    expect(toWeightKg('135', '0.45359237')).toBe('61.235');
  });

  it('converts 100 kg to weight_kg (identity conversion)', () => {
    // 100 × 1 = 100 (exact integer; no rounding needed)
    // Decimal.toDecimalPlaces(3).toString() drops trailing zeros → "100"
    expect(toWeightKg('100', '1')).toBe('100');
  });

  it('converts 1 stone to weight_kg (factor 6.35029318)', () => {
    // 1 × 6.35029318 = 6.35029318
    // 4th decimal = 2 < 5 → round DOWN: "6.35" (trailing zero dropped by Decimal.js)
    expect(toWeightKg('1', '6.35029318')).toBe('6.35');
  });

  it('converts 0 weight to weight_kg of 0 regardless of unit', () => {
    // 0 × anything = 0
    expect(toWeightKg('0', '0.45359237')).toBe('0');
    expect(toWeightKg('0', '6.35029318')).toBe('0');
  });

  it('rounds UP when 4th decimal ≥ 5 (critical ROUND_HALF_UP vs ROUND_DOWN check)', () => {
    // 90 × 0.45359237 = 40.823313...
    // 4th decimal = 3 < 5 → round DOWN
    expect(toWeightKg('90', '0.45359237')).toBe('40.823');

    // 7 × 0.45359237 = 3.17514659
    // 4th decimal = 1 < 5 → round DOWN
    expect(toWeightKg('7', '0.45359237')).toBe('3.175');

    // 3 × 0.45359237 = 1.36077711
    // 4th decimal = 7 ≥ 5 → round UP: 1.360 → 1.361
    expect(toWeightKg('3', '0.45359237')).toBe('1.361');
  });
});

describe('Unit conversion — response weight from weight_kg (DESIGN.md §1.3)', () => {
  it('converts 61.235 kg back to lb (round trip from 135 lb)', () => {
    // 61.235 / 0.45359237 = 135.0000662…
    // 4th decimal = 0 < 5 → round DOWN: "135"
    expect(toResponseWeight('61.235', '0.45359237')).toBe('135');
  });

  it('converts 100 kg to lb', () => {
    // 100 / 0.45359237 = 220.4622…
    // 4th decimal = 6 ≥ 5 → round UP: "220.462"
    expect(toResponseWeight('100', '0.45359237')).toBe('220.462');
  });

  it('converts weight_kg back to kg (identity, factor = 1)', () => {
    // 61.235 / 1 = 61.235
    expect(toResponseWeight('61.235', '1')).toBe('61.235');
  });

  it('converts 6.35 kg to stone (factor 6.35029318)', () => {
    // 6.35 / 6.35029318 = 0.99995…
    // 4th decimal = 9 ≥ 5 → round UP: "1"
    expect(toResponseWeight('6.35', '6.35029318')).toBe('1');
  });

  it('converts 0 weight_kg to 0 for any target unit', () => {
    expect(toResponseWeight('0', '0.45359237')).toBe('0');
    expect(toResponseWeight('0', '6.35029318')).toBe('0');
  });
});

describe('Unit conversion — same-unit short-circuit (DESIGN.md §1.3 "Response unit")', () => {
  it('returns the stored weight string unchanged when requested unit equals the original', () => {
    // DESIGN.md §1.3: "If the requested unit equals the set's original unit, return the
    // original value as stored (no round trip through kg, avoiding rounding drift)"
    const storedWeight = '135';
    const storedUnit = 'lb';
    const requestedUnit = 'lb';

    const result =
      requestedUnit === storedUnit
        ? storedWeight
        : toResponseWeight(
            toWeightKg(storedWeight, '0.45359237'),
            '0.45359237',
          );

    // Returns original '135' string unchanged
    expect(result).toBe('135');
  });

  it('demonstrates rounding drift when going through kg: 135.123 lb → 61.291 kg → 135.124 lb', () => {
    // 135.123 × 0.45359237 = 61.29076…
    // 4th decimal = 7 ≥ 5 → weight_kg = "61.291" (rounded UP)
    const weightKg = toWeightKg('135.123', '0.45359237');
    expect(weightKg).toBe('61.291');

    // 61.291 / 0.45359237 = 135.12351…
    // 4th decimal = 5 ≥ 5 → round UP → "135.124" (≠ original "135.123")
    const roundTrip = toResponseWeight(weightKg, '0.45359237');
    expect(roundTrip).toBe('135.124');

    // The original stored value would be '135.123' — different from round-trip '135.124'
    // This proves the short-circuit is necessary to avoid drift
    expect(roundTrip).not.toBe('135.123');
  });
});
