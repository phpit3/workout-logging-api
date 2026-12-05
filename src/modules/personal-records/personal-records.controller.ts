import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { PersonalRecordsService } from './personal-records.service';
import { PrQueryDto } from './dto/pr-query.dto';
import { UserParamDto } from '../../common/dto/user-param.dto';
import {
  PrCompareResponse,
  PrResponse,
} from './interfaces/personal-records.interface';

@ApiTags('personal-records')
@ApiParam({
  name: 'userId',
  description: 'User ID (alphanumeric, underscore, hyphen; max 64 chars)',
})
@Controller('users/:userId/personal-records')
export class PersonalRecordsController {
  constructor(private readonly prService: PersonalRecordsService) {}

  @Get()
  @ApiOperation({
    summary: 'Get personal records with optional range comparison',
  })
  @ApiOkResponse({ description: 'Personal records (with optional delta)' })
  getPersonalRecords(
    @Param() param: UserParamDto,
    @Query() query: PrQueryDto,
  ): Promise<PrResponse | PrCompareResponse> {
    return this.prService.getPersonalRecords(param.userId, query);
  }
}
