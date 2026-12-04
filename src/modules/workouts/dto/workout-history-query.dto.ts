import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class WorkoutHistoryQueryDto {
  @ApiPropertyOptional({
    example: 'Barbell',
    description: 'Partial exercise name match',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  exerciseName?: string;

  @ApiPropertyOptional({
    example: '2024-01-01',
    description: 'Start date inclusive (YYYY-MM-DD)',
  })
  @IsOptional()
  @Matches(DATE_RE, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({
    example: '2024-01-31',
    description: 'End date inclusive (YYYY-MM-DD)',
  })
  @IsOptional()
  @Matches(DATE_RE, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  @ApiPropertyOptional({
    example: 'legs',
    description: 'Exact muscle group match (case-insensitive)',
  })
  @IsOptional()
  @IsString()
  muscleGroup?: string;

  @ApiPropertyOptional({
    example: 'lb',
    description: 'Return sets in this unit (default: original unit)',
  })
  @IsOptional()
  @IsString()
  unit?: string;

  @ApiPropertyOptional({
    example: 'America/New_York',
    description: 'IANA timezone for date filter (default UTC)',
  })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({
    example: 20,
    description: 'Page size 1–100 (default 20)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    description: 'Opaque pagination cursor from previous response',
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}
