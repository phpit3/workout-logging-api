import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ValidateNested } from 'class-validator';
import { LogWorkoutDto } from './log-workout.dto';

export class LogWorkoutBulkDto {
  @ApiProperty({
    type: [LogWorkoutDto],
    description: '1–50 workout entries to log atomically',
  })
  @ValidateNested({ each: true })
  @Type(() => LogWorkoutDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  entries!: LogWorkoutDto[];
}
