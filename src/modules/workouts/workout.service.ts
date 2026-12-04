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
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';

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
