import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class ExercisesQueryDto {
  @ApiPropertyOptional({
    description: 'Partial name search (case-insensitive)',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Exact muscle group match (case-insensitive)',
  })
  @IsOptional()
  @IsString()
  muscleGroup?: string;

  @ApiPropertyOptional({ description: 'Page size (1–500)', default: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number = 100;
}
