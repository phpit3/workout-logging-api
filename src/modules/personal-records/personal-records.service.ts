import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import Decimal from 'decimal.js';
import { WorkoutSet } from '../workouts/workout-set.entity';
import { ExerciseService } from '../exercises/exercise.service';
import { UnitService } from '../units/unit.service';
import { Unit } from '../units/unit.entity';
import { PrQueryDto } from './dto/pr-query.dto';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { validateTimezone, toUtcRange } from '../../common/time/timezone.util';
import { epley } from '../../common/pr/epley';

type Metric = 'maxWeight' | 'maxVolume' | 'bestE1rm';

export interface PrRecord {
  value: string;
  weight: string;
  reps: number;
  unit: string;
  achievedAt: string;
}

export interface PrRecords {
  maxWeight: PrRecord;
  maxVolume: PrRecord;
  bestE1rm: PrRecord;
}

export interface PrDelta {
  absolute: string;
  percent: number | null;
}

export interface PrResponse {
  exerciseName: string;
  unit: string;
  range: { from: string; to: string } | null;
  records: PrRecords | null;
  message?: string;
}

export interface PrCompareResponse {
  exerciseName: string;
  unit: string;
  current: { range: { from: string; to: string }; records: PrRecords | null };
  previous: { range: { from: string; to: string }; records: PrRecords | null };
  delta: {
    maxWeight: PrDelta | null;
    maxVolume: PrDelta | null;
    bestE1rm: PrDelta | null;
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseRange(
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

function normalize(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function orderByExpr(metric: Metric): string {
  switch (metric) {
    case 'maxWeight':
      return 'CAST(s.weight_kg AS decimal)';
    case 'maxVolume':
      return '(s.reps * CAST(s.weight_kg AS decimal))';
    case 'bestE1rm':
      return '(CAST(s.weight_kg AS decimal) * (1.0 + s.reps / 30.0))';
  }
}

function computeValue(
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

@Injectable()
export class PersonalRecordsService {
  constructor(
    @InjectRepository(WorkoutSet)
    private readonly setRepo: Repository<WorkoutSet>,
    private readonly exerciseService: ExerciseService,
    private readonly unitService: UnitService,
  ) {}

  async getPersonalRecords(
    userId: string,
    query: PrQueryDto,
  ): Promise<PrResponse | PrCompareResponse> {
    if (query.previous && !query.current) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        '`previous` requires `current` to be set',
        400,
        [
          {
            path: 'previous',
            message: '`previous` is only valid together with `current`',
          },
        ],
      );
    }

    if (query.previous) {
      return this.getWithCompare(userId, query);
    }
    return this.getSimple(userId, query);
  }

  private async getSimple(
    userId: string,
    query: PrQueryDto,
  ): Promise<PrResponse> {
    const tz = query.timezone ?? 'UTC';
    if (tz !== 'UTC') validateTimezone(tz);

    const nameNormalized = normalize(query.exerciseName);
    const exercise =
      await this.exerciseService.findByNormalizedName(nameNormalized);

    let utcRange: { start: Date; end: Date } | null = null;
    let rangeLabel: { from: string; to: string } | null = null;

    if (query.current) {
      const parsed = parseRange(query.current, 'current');
      utcRange = toUtcRange(parsed.from, parsed.to, tz);
      rangeLabel = parsed;
    }

    const resolvedUnit = query.unit
      ? await this.unitService.findByCode(query.unit)
      : null;

    const noData = (unit: string): PrResponse => ({
      exerciseName: query.exerciseName,
      unit,
      range: rangeLabel,
      records: null,
      message: 'No personal records found',
    });

    if (!exercise) return noData(resolvedUnit?.code ?? 'kg');

    const metrics: Metric[] = ['maxWeight', 'maxVolume', 'bestE1rm'];
    const sets = await Promise.all(
      metrics.map((m) => this.findPrSet(userId, exercise.id, m, utcRange)),
    );

    const [maxWeightSet, maxVolumeSet, bestE1rmSet] = sets;

    if (!maxWeightSet && !maxVolumeSet && !bestE1rmSet) {
      return noData(resolvedUnit?.code ?? 'kg');
    }

    const toRecord = (set: WorkoutSet, metric: Metric): PrRecord => {
      const unit =
        resolvedUnit ?? ({ code: set.unit, factorToKg: '1' } as Unit);
      // If no unit conversion requested, return stored weight without round-trip
      const weight =
        resolvedUnit === null
          ? set.weight
          : new Decimal(set.weightKg)
              .div(resolvedUnit.factorToKg)
              .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
              .toString();

      return {
        value:
          resolvedUnit === null
            ? computeValueOriginal(metric, set)
            : computeValue(metric, set, unit),
        weight,
        reps: set.reps,
        unit: resolvedUnit?.code ?? set.unit,
        achievedAt: set.performedAt.toISOString(),
      };
    };

    return {
      exerciseName: query.exerciseName,
      unit: resolvedUnit?.code ?? 'mixed',
      range: rangeLabel,
      records: {
        maxWeight: toRecord(maxWeightSet!, 'maxWeight'),
        maxVolume: toRecord(maxVolumeSet!, 'maxVolume'),
        bestE1rm: toRecord(bestE1rmSet!, 'bestE1rm'),
      },
    };
  }

  private async getWithCompare(
    userId: string,
    query: PrQueryDto,
  ): Promise<PrCompareResponse> {
    const tz = query.timezone ?? 'UTC';
    if (tz !== 'UTC') validateTimezone(tz);

    const currentRange = parseRange(query.current!, 'current');
    const previousRange = parseRange(query.previous!, 'previous');

    const resolvedUnit = query.unit
      ? await this.unitService.findByCode(query.unit)
      : await this.unitService.findByCode('kg');

    const nameNormalized = normalize(query.exerciseName);
    const exercise =
      await this.exerciseService.findByNormalizedName(nameNormalized);

    const currentUtc = toUtcRange(currentRange.from, currentRange.to, tz);
    const previousUtc = toUtcRange(previousRange.from, previousRange.to, tz);

    const metrics: Metric[] = ['maxWeight', 'maxVolume', 'bestE1rm'];

    let currentRecords: PrRecords | null = null;
    let previousRecords: PrRecords | null = null;

    if (exercise) {
      const [cSets, pSets] = await Promise.all([
        Promise.all(
          metrics.map((m) =>
            this.findPrSet(userId, exercise.id, m, currentUtc),
          ),
        ),
        Promise.all(
          metrics.map((m) =>
            this.findPrSet(userId, exercise.id, m, previousUtc),
          ),
        ),
      ]);

      const toRecord = (
        set: WorkoutSet | null,
        metric: Metric,
      ): PrRecord | null => {
        if (!set) return null;
        return {
          value: computeValue(metric, set, resolvedUnit),
          weight: new Decimal(set.weightKg)
            .div(resolvedUnit.factorToKg)
            .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
            .toString(),
          reps: set.reps,
          unit: resolvedUnit.code,
          achievedAt: set.performedAt.toISOString(),
        };
      };

      const buildRecords = (sets: (WorkoutSet | null)[]): PrRecords | null => {
        const [mw, mv, e1] = sets.map((s, i) => toRecord(s, metrics[i]));
        if (!mw && !mv && !e1) return null;
        return {
          maxWeight: mw!,
          maxVolume: mv!,
          bestE1rm: e1!,
        };
      };

      currentRecords = buildRecords(cSets);
      previousRecords = buildRecords(pSets);
    }

    const computeDelta = (
      curr: PrRecord | null | undefined,
      prev: PrRecord | null | undefined,
    ): PrDelta | null => {
      if (!curr || !prev) return null;
      const absolute = new Decimal(curr.value)
        .sub(prev.value)
        .toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
      const prevVal = new Decimal(prev.value);
      const percent = prevVal.isZero()
        ? null
        : absolute
            .div(prevVal)
            .mul(100)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toNumber();
      return { absolute: absolute.toString(), percent };
    };

    return {
      exerciseName: query.exerciseName,
      unit: resolvedUnit.code,
      current: { range: currentRange, records: currentRecords },
      previous: { range: previousRange, records: previousRecords },
      delta: {
        maxWeight: computeDelta(
          currentRecords?.maxWeight,
          previousRecords?.maxWeight,
        ),
        maxVolume: computeDelta(
          currentRecords?.maxVolume,
          previousRecords?.maxVolume,
        ),
        bestE1rm: computeDelta(
          currentRecords?.bestE1rm,
          previousRecords?.bestE1rm,
        ),
      },
    };
  }

  private async findPrSet(
    userId: string,
    exerciseId: string,
    metric: Metric,
    utcRange: { start: Date; end: Date } | null,
  ): Promise<WorkoutSet | null> {
    const qb = this.setRepo
      .createQueryBuilder('s')
      .where('s.userId = :userId', { userId })
      .andWhere('s.exerciseId = :exerciseId', { exerciseId })
      .orderBy(orderByExpr(metric), 'DESC')
      .addOrderBy('s.performedAt', 'DESC')
      .addOrderBy('s.id', 'DESC')
      .limit(1);

    if (utcRange) {
      qb.andWhere('s.performedAt >= :start AND s.performedAt < :end', {
        start: utcRange.start,
        end: utcRange.end,
      });
    }

    return qb.getOne();
  }
}

function computeValueOriginal(metric: Metric, set: WorkoutSet): string {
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
