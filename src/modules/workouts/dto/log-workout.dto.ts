import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsISO8601,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { LogSetDto } from './log-set.dto';

export class LogWorkoutDto {
  @ApiProperty({
    example: '2024-01-15T10:00:00Z',
    description: 'ISO 8601 datetime with UTC offset or Z (plain date rejected)',
  })
  @IsISO8601({ strict: true })
  @Matches(/Z|[+-]\d{2}:\d{2}$/, {
    message: 'date must include a UTC offset (e.g. Z or +07:00)',
  })
  date!: string;

  @ApiProperty({ example: 'Barbell Back Squat' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  exerciseName!: string;

  @ApiProperty({ type: [LogSetDto], description: 'At least one set required' })
  @ValidateNested({ each: true })
  @Type(() => LogSetDto)
  @ArrayMinSize(1)
  sets!: LogSetDto[];
}
