import Decimal from 'decimal.js';

/**
 * Epley estimated one-rep max: weight × (1 + reps / 30)
 * Applied as-is for reps = 1 (gives weight × 1.0333…).
 * Input `weightKg` is a numeric string (stored value from workout_sets).
 * Returns the unrounded Decimal so callers can round at the final step.
 */
export function epley(weightKg: string, reps: number): Decimal {
  return new Decimal(weightKg).mul(
    new Decimal(1).add(new Decimal(reps).div(30)),
  );
}
