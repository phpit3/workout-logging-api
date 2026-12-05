import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import Decimal from 'decimal.js';
import { WorkoutSet } from '../workouts/entities/workout-set.entity';
import { ExerciseService } from '../exercises/exercise.service';
import { UnitService } from '../units/unit.service';
import { PrQueryDto } from './dto/pr-query.dto';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { validateTimezone, toUtcRange } from '../../common/time/timezone.util';
import { normalize } from '../../common/normalize/normalize.util';
import {
  PrCompareResponse,
  PrDelta,
  PrRecord,
  PrRecords,
  PrResponse,
} from './interfaces/personal-records.interface';
import {
  computeValue,
  computeValueOriginal,
  Metric,
  orderByExpr,
  parseRange,
} from './personal-records.helper';
import { Unit } from '../units/entities/unit.entity';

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
