import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import Decimal from 'decimal.js';
import { WorkoutEntry } from './workout-entry.entity';
import { WorkoutSet } from './workout-set.entity';
import { ExerciseService } from '../exercises/exercise.service';
import { UnitService } from '../units/unit.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { LogWorkoutDto } from './dto/log-workout.dto';
import { LogWorkoutBulkDto } from './dto/log-workout-bulk.dto';
import { WorkoutHistoryQueryDto } from './dto/workout-history-query.dto';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { validateTimezone, toUtcRange } from '../../common/time/timezone.util';
import { encodeCursor, decodeCursor } from '../../common/pagination/cursor';

function normalizeSearch(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

export interface WorkoutSetResponse {
  id: string;
  setIndex: number;
  reps: number;
  weight: string;
  unit: string;
  weightKg: string;
}

export interface WorkoutEntryResponse {
  id: string;
  userId: string;
  exerciseName: string;
  muscleGroup: string | null;
  date: string;
  sets: WorkoutSetResponse[];
}

export interface HistoryResponse {
  data: WorkoutEntryResponse[];
  pagination: { limit: number; nextCursor: string | null };
  message?: string;
}

function toResponse(entry: WorkoutEntry): WorkoutEntryResponse {
  return {
    id: entry.id,
    userId: entry.userId,
    exerciseName: entry.exercise.name,
    muscleGroup: entry.exercise.muscleGroup ?? null,
    date: entry.performedAt.toISOString(),
    sets: entry.sets.map((s) => ({
      id: s.id,
      setIndex: s.setIndex,
      reps: s.reps,
      weight: s.weight,
      unit: s.unit,
      weightKg: s.weightKg,
    })),
  };
}

@Injectable()
export class WorkoutService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly exerciseService: ExerciseService,
    private readonly unitService: UnitService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  async logSingle(
    userId: string,
    dto: LogWorkoutDto,
    idempotencyKey?: string,
    rawBody?: unknown,
  ): Promise<WorkoutEntryResponse> {
    return this.dataSource.transaction(async (manager) => {
      if (idempotencyKey) {
        const hash = this.idempotencyService.hashBody(rawBody);
        const result = await this.idempotencyService.check(
          userId,
          idempotencyKey,
          hash,
          manager,
        );
        if (result.action === 'replay') {
          return result.responseBody as WorkoutEntryResponse;
        }
      }

      const entry = await this.buildAndSaveEntry(dto, userId, manager);
      const response = toResponse(entry);

      if (idempotencyKey) {
        await this.idempotencyService.markDone(
          userId,
          idempotencyKey,
          201,
          response,
          manager,
        );
      }

      return response;
    });
  }

  async logBulk(
    userId: string,
    dto: LogWorkoutBulkDto,
    idempotencyKey?: string,
    rawBody?: unknown,
  ): Promise<WorkoutEntryResponse[]> {
    return this.dataSource.transaction(async (manager) => {
      if (idempotencyKey) {
        const hash = this.idempotencyService.hashBody(rawBody);
        const result = await this.idempotencyService.check(
          userId,
          idempotencyKey,
          hash,
          manager,
        );
        if (result.action === 'replay') {
          return result.responseBody as WorkoutEntryResponse[];
        }
      }

      // Check per-entry set limits before any inserts
      for (let i = 0; i < dto.entries.length; i++) {
        if (dto.entries[i].sets.length > 50) {
          throw new AppError(
            ErrorCode.BULK_LIMIT_EXCEEDED,
            `Entry at index ${i} exceeds the 50-set limit`,
            400,
            [
              {
                path: `entries[${i}].sets`,
                message: 'Must have at most 50 sets',
              },
            ],
          );
        }
      }

      const entries: WorkoutEntry[] = [];
      for (let i = 0; i < dto.entries.length; i++) {
        const entry = await this.buildAndSaveEntry(
          dto.entries[i],
          userId,
          manager,
          `entries[${i}]`,
        );
        entries.push(entry);
      }

      const response = entries.map(toResponse);

      if (idempotencyKey) {
        await this.idempotencyService.markDone(
          userId,
          idempotencyKey,
          201,
          response,
          manager,
        );
      }

      return response;
    });
  }

  async getHistory(
    userId: string,
    query: WorkoutHistoryQueryDto,
  ): Promise<HistoryResponse> {
    const limit = query.limit ?? 20;
    const tz = query.timezone ?? 'UTC';

    if (tz !== 'UTC') {
      validateTimezone(tz);
    }

    if (query.from && query.to && query.from > query.to) {
      throw new AppError(
        ErrorCode.INVALID_DATE_RANGE,
        '`from` must not be after `to`',
        400,
        [{ path: 'from', message: '`from` date is after `to` date' }],
      );
    }

    // Resolve response unit if requested
    const responseUnit = query.unit
      ? await this.unitService.findByCode(query.unit)
      : null;

    const qb = this.dataSource
      .getRepository(WorkoutEntry)
      .createQueryBuilder('e')
      .leftJoinAndSelect('e.exercise', 'ex')
      .leftJoinAndSelect('e.sets', 's')
      .where('e.userId = :userId', { userId })
      .orderBy('e.performedAt', 'DESC')
      .addOrderBy('e.id', 'DESC')
      .take(limit + 1);

    if (query.exerciseName) {
      const term = normalizeSearch(query.exerciseName);
      qb.andWhere('ex.nameNormalized LIKE :term', { term: `%${term}%` });
    }

    if (query.muscleGroup) {
      qb.andWhere('LOWER(ex.muscleGroup) = LOWER(:mg)', {
        mg: query.muscleGroup,
      });
    }

    if (query.from && query.to) {
      const { start, end } = toUtcRange(query.from, query.to, tz);
      qb.andWhere('e.performedAt >= :start AND e.performedAt < :end', {
        start,
        end,
      });
    } else if (query.from) {
      const { start } = toUtcRange(query.from, query.from, tz);
      qb.andWhere('e.performedAt >= :start', { start });
    } else if (query.to) {
      const { end } = toUtcRange(query.to, query.to, tz);
      qb.andWhere('e.performedAt < :end', { end });
    }

    if (query.cursor) {
      const { performedAt, id } = decodeCursor(query.cursor);
      qb.andWhere(
        '(e.performedAt < :cursorPat OR (e.performedAt = :cursorPat AND e.id < :cursorId))',
        { cursorPat: new Date(performedAt), cursorId: id },
      );
    }

    const rows = await qb.getMany();
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    const nextCursor = hasMore
      ? encodeCursor({
          performedAt: page[page.length - 1].performedAt.toISOString(),
          id: page[page.length - 1].id,
        })
      : null;

    const data = page.map((entry) => {
      const base = toResponse(entry);
      if (!responseUnit) return base;

      // Convert each set's weightKg to the requested unit
      return {
        ...base,
        sets: entry.sets.map((s, i) => {
          if (s.unit === responseUnit.code) {
            // Same unit — return stored value, no round trip
            return { ...base.sets[i], unit: s.unit, weight: s.weight };
          }
          const converted = new Decimal(s.weightKg)
            .div(responseUnit.factorToKg)
            .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
            .toString();
          return {
            ...base.sets[i],
            unit: responseUnit.code,
            weight: converted,
          };
        }),
      };
    });

    const result: HistoryResponse = {
      data,
      pagination: { limit, nextCursor },
    };

    if (data.length === 0) {
      result.message = 'No workouts found';
    }

    return result;
  }

  private async buildAndSaveEntry(
    dto: LogWorkoutDto,
    userId: string,
    manager: EntityManager,
    pathPrefix?: string,
  ): Promise<WorkoutEntry> {
    const exercise = await this.exerciseService.findOrCreate(dto.exerciseName);

    const sets: Partial<WorkoutSet>[] = [];
    for (let i = 0; i < dto.sets.length; i++) {
      const setDto = dto.sets[i];
      const unit = await this.unitService
        .findByCode(setDto.unit)
        .catch((err: AppError) => {
          const path = pathPrefix
            ? `${pathPrefix}.sets[${i}].unit`
            : `sets[${i}].unit`;
          throw new AppError(err.code, err.message, err.statusCode, [
            { path, message: `Unknown or inactive unit: ${setDto.unit}` },
          ]);
        });

      const weightKg = new Decimal(setDto.weight)
        .mul(unit.factorToKg)
        .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
        .toString();

      sets.push({
        setIndex: i,
        reps: setDto.reps,
        weight: setDto.weight.toString(),
        unit: setDto.unit,
        weightKg,
        userId,
        exerciseId: exercise.id,
        performedAt: new Date(dto.date),
      });
    }

    const entry = manager.create(WorkoutEntry, {
      userId,
      exerciseId: exercise.id,
      exercise,
      performedAt: new Date(dto.date),
      sets: sets as WorkoutSet[],
    });

    const saved = await manager.save(WorkoutEntry, entry);

    // Reload with sets (cascade insert populates IDs)
    const loaded = await manager.findOneOrFail(WorkoutEntry, {
      where: { id: saved.id },
      relations: ['sets', 'exercise'],
    });

    return loaded;
  }
}
