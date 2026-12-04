import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { WorkoutService, WorkoutEntryResponse } from './workout.service';
import { LogWorkoutDto } from './dto/log-workout.dto';
import { LogWorkoutBulkDto } from './dto/log-workout-bulk.dto';
import { UserParamDto } from '../../common/dto/user-param.dto';

@ApiTags('workouts')
@Controller('users/:userId/workouts')
export class WorkoutsController {
  constructor(private readonly workoutService: WorkoutService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Log a single workout entry' })
  @ApiHeader({
    name: 'idempotency-key',
    required: false,
    description: '1–128 char idempotency key',
  })
  @ApiCreatedResponse({ description: 'Created workout entry' })
  logSingle(
    @Param() param: UserParamDto,
    @Body() dto: LogWorkoutDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<WorkoutEntryResponse> {
    return this.workoutService.logSingle(
      param.userId,
      dto,
      idempotencyKey,
      dto,
    );
  }

  @Post('bulk')
  @HttpCode(201)
  @ApiOperation({ summary: 'Log multiple workout entries atomically' })
  @ApiHeader({
    name: 'idempotency-key',
    required: false,
    description: '1–128 char idempotency key',
  })
  @ApiCreatedResponse({
    description: 'Created workout entries in request order',
  })
  logBulk(
    @Param() param: UserParamDto,
    @Body() dto: LogWorkoutBulkDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<WorkoutEntryResponse[]> {
    return this.workoutService.logBulk(param.userId, dto, idempotencyKey, dto);
  }
}
