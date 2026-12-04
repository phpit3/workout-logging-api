import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsNumber, IsString, Min } from 'class-validator';

export class LogSetDto {
  @ApiProperty({ example: 5, description: 'Number of reps (≥ 1)' })
  @IsInt()
  @Min(1)
  reps!: number;

  @ApiProperty({
    example: 100,
    description: 'Weight (≥ 0, at most 2 decimal places)',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  weight!: number;

  @ApiProperty({
    example: 'kg',
    description: 'Unit code (must exist in units table)',
  })
  @IsString()
  @IsNotEmpty()
  unit!: string;
}
