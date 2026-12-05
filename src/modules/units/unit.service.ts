import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Unit } from './entities/unit.entity';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';

const TTL_MS = 60_000;

@Injectable()
export class UnitService {
  private cache: Unit[] = [];
  private cacheLoadedAt = 0;

  constructor(
    @InjectRepository(Unit)
    private readonly unitRepo: Repository<Unit>,
  ) {}

  async findAll(): Promise<Unit[]> {
    if (Date.now() - this.cacheLoadedAt > TTL_MS) {
      this.cache = await this.unitRepo.find({ where: { isActive: true } });
      this.cacheLoadedAt = Date.now();
    }
    return this.cache;
  }

  async findByCode(code: string): Promise<Unit> {
    const units = await this.findAll();
    const unit = units.find((u) => u.code === code);
    if (!unit) {
      throw new AppError(
        ErrorCode.UNSUPPORTED_UNIT,
        `Unit '${code}' is not supported`,
        400,
        [{ path: 'unit', message: `Unknown or inactive unit: ${code}` }],
      );
    }
    return unit;
  }
}
