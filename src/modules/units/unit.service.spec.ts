import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { UnitService } from './unit.service';
import { Unit } from './unit.entity';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';

const makeUnit = (code: string): Unit =>
  ({ code, name: code, factorToKg: '1', isActive: true }) as Unit;

describe('UnitService', () => {
  let service: UnitService;
  let mockFind: jest.Mock;

  beforeEach(async () => {
    mockFind = jest.fn();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UnitService,
        { provide: getRepositoryToken(Unit), useValue: { find: mockFind } },
      ],
    }).compile();

    service = module.get(UnitService);
  });

  describe('findAll', () => {
    it('returns active units from DB on first call', async () => {
      const units = [makeUnit('kg'), makeUnit('lb')];
      mockFind.mockResolvedValue(units);

      const result = await service.findAll();

      expect(result).toEqual(units);
      expect(mockFind).toHaveBeenCalledWith({ where: { isActive: true } });
    });

    it('does not hit DB on second call within TTL', async () => {
      mockFind.mockResolvedValue([makeUnit('kg')]);

      await service.findAll();
      await service.findAll();

      expect(mockFind).toHaveBeenCalledTimes(1);
    });

    it('re-fetches from DB after TTL expires', async () => {
      mockFind.mockResolvedValue([makeUnit('kg')]);

      await service.findAll();
      // Wind the clock back past TTL
      service['cacheLoadedAt'] = Date.now() - 61_000;
      await service.findAll();

      expect(mockFind).toHaveBeenCalledTimes(2);
    });
  });

  describe('findByCode', () => {
    it('returns the matching unit', async () => {
      const kg = makeUnit('kg');
      const lb = makeUnit('lb');
      mockFind.mockResolvedValue([kg, lb]);

      const result = await service.findByCode('kg');

      expect(result).toBe(kg);
    });

    it('throws AppError UNSUPPORTED_UNIT for unknown code', async () => {
      mockFind.mockResolvedValue([makeUnit('kg')]);

      await expect(service.findByCode('stone')).rejects.toMatchObject({
        code: ErrorCode.UNSUPPORTED_UNIT,
        statusCode: 400,
      } satisfies Partial<AppError>);
    });
  });
});
