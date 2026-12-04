import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class PrQueryDto {
  @ApiProperty({
    example: 'Barbell Back Squat',
    description: 'Exercise name (exact match after normalization)',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  exerciseName!: string;

  @ApiPropertyOptional({
    example: '2024-01-01,2024-01-31',
    description: 'Current range YYYY-MM-DD,YYYY-MM-DD (omit for all time)',
  })
  @IsOptional()
  @IsString()
  current?: string;

  @ApiPropertyOptional({
    example: '2023-12-01,2023-12-31',
    description: 'Previous range for comparison (requires current)',
  })
  @IsOptional()
  @IsString()
  previous?: string;

  @ApiPropertyOptional({
    example: 'lb',
    description:
      'Response unit (default: original unit; compare mode default: kg)',
  })
  @IsOptional()
  @IsString()
  unit?: string;

  @ApiPropertyOptional({
    example: 'America/New_York',
    description: 'IANA timezone for date ranges (default UTC)',
  })
  @IsOptional()
  @IsString()
  timezone?: string;
}
