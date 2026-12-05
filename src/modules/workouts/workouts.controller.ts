import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { WorkoutService } from './workouts.service';
import { LogWorkoutDto } from './dto/log-workout.dto';
import { LogWorkoutBulkDto } from './dto/log-workout-bulk.dto';
import { WorkoutHistoryQueryDto } from './dto/workout-history-query.dto';
import { UserParamDto } from '../../common/dto/user-param.dto';
import {
  WorkoutEntryResponse,
  HistoryResponse,
} from './interfaces/workouts.interface';

@ApiTags('workouts')
@ApiParam({
  name: 'userId',
  description: 'User ID (alphanumeric, underscore, hyphen; max 64 chars)',
})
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

  @Get()
  @ApiOperation({
    summary: 'Get workout history with filters and keyset pagination',
  })
  @ApiOkResponse({ description: 'Paginated workout history' })
  getHistory(
    @Param() param: UserParamDto,
    @Query() query: WorkoutHistoryQueryDto,
  ): Promise<HistoryResponse> {
    return this.workoutService.getHistory(param.userId, query);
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
