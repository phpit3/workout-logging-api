import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WorkoutEntry } from './workout-entry.entity';
import { WorkoutSet } from './workout-set.entity';
import { WorkoutService } from './workout.service';
import { WorkoutsController } from './workouts.controller';
import { ExercisesModule } from '../exercises/exercises.module';
import { UnitsModule } from '../units/units.module';
import { IdempotencyModule } from '../idempotency/idempotency.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([WorkoutEntry, WorkoutSet]),
    ExercisesModule,
    UnitsModule,
    IdempotencyModule,
  ],
  controllers: [WorkoutsController],
  providers: [WorkoutService],
  exports: [WorkoutService],
})
export class WorkoutsModule {}
