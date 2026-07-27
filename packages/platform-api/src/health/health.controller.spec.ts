import { Test, TestingModule } from '@nestjs/testing';
import { HealthCheckService, HealthIndicatorResult } from '@nestjs/terminus';
import { HealthController } from './health.controller';
import { DRIZZLE } from '../common/drizzle.provider';

describe('HealthController', () => {
  let controller: HealthController;
  let healthCheckService: jest.Mocked<HealthCheckService>;
  let db: Record<string, jest.Mock>;

  beforeEach(async () => {
    db = {
      execute: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    };

    healthCheckService = {
      check: jest.fn(),
    } as unknown as jest.Mocked<HealthCheckService>;

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: HealthCheckService, useValue: healthCheckService },
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    controller = module.get<HealthController>(HealthController);
  });

  describe('check', () => {
    it('should return health check result with status ok', async () => {
      const expectedResult = {
        status: 'ok' as const,
        details: { database: { status: 'up' as const } },
      };

      healthCheckService.check.mockImplementation(async (indicators) => {
        // Execute the indicator function to verify it works
        const indicatorFn = indicators[0] as () => Promise<HealthIndicatorResult>;
        await indicatorFn();
        return expectedResult as never;
      });

      const result = await controller.check();

      expect(result).toEqual(expectedResult);
      expect(healthCheckService.check).toHaveBeenCalledWith(
        expect.arrayContaining([expect.any(Function)]),
      );
      expect(db.execute).toHaveBeenCalled();
    });

    it('should propagate error when database is unreachable', async () => {
      const dbError = new Error('Connection refused');

      healthCheckService.check.mockImplementation(async (indicators) => {
        const indicatorFn = indicators[0] as () => Promise<HealthIndicatorResult>;
        db.execute.mockRejectedValueOnce(dbError);
        await indicatorFn();
        throw dbError;
      });

      await expect(controller.check()).rejects.toThrow('Connection refused');
    });
  });
});
