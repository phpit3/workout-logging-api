import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WorkoutSet } from '../workouts/entities/workout-set.entity';
import { PersonalRecordsService } from './personal-records.service';
import { PersonalRecordsController } from './personal-records.controller';
import { ExercisesModule } from '../exercises/exercises.module';
import { UnitsModule } from '../units/units.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([WorkoutSet]),
    ExercisesModule,
    UnitsModule,
  ],
  controllers: [PersonalRecordsController],
  providers: [PersonalRecordsService],
})
export class PersonalRecordsModule {}
