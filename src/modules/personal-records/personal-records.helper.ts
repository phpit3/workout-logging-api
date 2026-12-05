import Decimal from 'decimal.js';
import { WorkoutSet } from '../workouts/entities/workout-set.entity';
import { Unit } from '../units/entities/unit.entity';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { epley } from '../../common/pr/epley';

export type Metric = 'maxWeight' | 'maxVolume' | 'bestE1rm';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseRange(
  param: string,
  paramName: string,
): { from: string; to: string } {
  const parts = param.split(',');
  if (
    parts.length !== 2 ||
    !DATE_RE.test(parts[0]) ||
    !DATE_RE.test(parts[1])
  ) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      `${paramName} must be in format YYYY-MM-DD,YYYY-MM-DD`,
      400,
      [{ path: paramName, message: `Invalid format for ${paramName}` }],
    );
  }
  const [from, to] = parts as [string, string];
  if (from > to) {
    throw new AppError(
      ErrorCode.INVALID_DATE_RANGE,
      '`from` must not be after `to`',
      400,
      [{ path: paramName, message: '`from` date is after `to` date' }],
    );
  }
  return { from, to };
}

export function orderByExpr(metric: Metric): string {
  switch (metric) {
    case 'maxWeight':
      return 's.weight_kg';
    case 'maxVolume':
      return 's.volume_kg';
    case 'bestE1rm':
      return 's.e1rm_kg';
  }
}

export function computeValue(
  metric: Metric,
  set: WorkoutSet,
  targetUnit: Unit,
): string {
  const weightInUnit = new Decimal(set.weightKg)
    .div(targetUnit.factorToKg)
    .toDecimalPlaces(3, Decimal.ROUND_HALF_UP);

  switch (metric) {
    case 'maxWeight':
      return weightInUnit.toString();
    case 'maxVolume':
      return weightInUnit
        .mul(set.reps)
        .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
        .toString();
    case 'bestE1rm':
      return epley(set.weightKg, set.reps)
        .div(targetUnit.factorToKg)
        .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
        .toString();
  }
}

export function computeValueOriginal(metric: Metric, set: WorkoutSet): string {
  // No unit conversion — compute in the stored original unit
  switch (metric) {
    case 'maxWeight':
      return set.weight;
    case 'maxVolume':
      return new Decimal(set.weight)
        .mul(set.reps)
        .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
        .toString();
    case 'bestE1rm':
      // Epley is linear in weight, so computing it on the stored weight gives e1RM in the original unit
      return epley(set.weight, set.reps)
        .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
        .toString();
  }
}
