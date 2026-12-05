import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UnitService } from './unit.service';
import { Unit } from './entities/unit.entity';

@ApiTags('units')
@Controller('units')
export class UnitsController {
  constructor(private readonly unitService: UnitService) {}

  @Get()
  @ApiOperation({ summary: 'List all active units' })
  @ApiOkResponse({ description: 'Active units' })
  findAll(): Promise<Unit[]> {
    return this.unitService.findAll();
  }
}
