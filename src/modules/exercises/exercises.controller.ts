import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ExerciseService } from './exercise.service';
import { Exercise } from './entities/exercise.entity';
import { ExercisesQueryDto } from './dto/exercises-query.dto';

@ApiTags('exercises')
@Controller('exercises')
export class ExercisesController {
  constructor(private readonly exerciseService: ExerciseService) {}

  @Get()
  @ApiOperation({
    summary:
      'List exercises with optional partial name search and muscle group filter',
  })
  @ApiOkResponse({ description: 'Exercise list' })
  findAll(@Query() query: ExercisesQueryDto): Promise<Exercise[]> {
    return this.exerciseService.findAll(query);
  }
}
