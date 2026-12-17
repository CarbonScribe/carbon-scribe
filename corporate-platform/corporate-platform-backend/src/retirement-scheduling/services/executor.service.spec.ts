import { Logger } from '@nestjs/common';
import { ExecutorService } from './executor.service';
import {
  classifyExecutionError,
  computeRetryDelay,
  resolveRetryConfig,
} from './error-classifier';

describe('ExecutorService', () => {
  let service: ExecutorService;
  let prisma: any;
  let scheduleService: any;

  const schedule = {
    id: 'sched_1',
    companyId: 'company_1',
    createdBy: 'user_1',
    name: 'Annual retirement',
    amount: 10,
    creditSelection: 'automatic',
    creditIds: [],
    frequency: 'annual',
    interval: 1,
    nextRunDate: new Date('2026-02-23T12:00:00.000Z'),
    isActive: true,
    runCount: 0,
    notifyAfter: true,
  };

  beforeEach(() => {
    prisma = {
      retirementSchedule: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(schedule),
        update: jest.fn().mockResolvedValue({}),
      },
      scheduleExecution: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({
          id: 'exec_1',
          scheduleId: schedule.id,
          retryCount: 0,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      credit: { findMany: jest.fn().mockResolvedValue([]) },
    };
    scheduleService = {
      calculateNextRunDate: jest.fn(() => new Date('2027-02-23T12:00:00.000Z')),
    };
    service = new ExecutorService(prisma, scheduleService);
  });

  it('identifies and executes only due schedules', async () => {
    prisma.retirementSchedule.findMany.mockResolvedValue([
      { id: 'sched_due_1' },
      { id: 'sched_due_2' },
    ]);
    prisma.scheduleExecution.findMany.mockResolvedValue([]);

    const executeSpy = jest
      .spyOn(service as any, 'executeSchedule')
      .mockResolvedValue({ status: 'success' });

    const now = new Date('2026-02-23T12:00:00.000Z');
    const result = await service.executeDueSchedules(now);

    expect(prisma.retirementSchedule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          nextRunDate: { lte: now },
        }),
      }),
    );
    expect(executeSpy).toHaveBeenCalledTimes(2);
    expect(result.processedSchedules).toBe(2);
  });

  it('does not retry permanent errors and pauses the schedule', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    (service as any).performRetirement = jest
      .fn()
      .mockRejectedValue(new Error('Insufficient balance for credit'));

    const result = await service.executeNow(schedule.id);

    expect(result.status).toBe('dead');
    expect(result.errorCategory).toBe('permanent');
    expect(result.nextRetryDate).toBeNull();

    const execUpdate = prisma.scheduleExecution.update.mock.calls[0][0].data;
    expect(execUpdate.status).toBe('dead');
    expect(execUpdate.errorCategory).toBe('permanent');
    expect(execUpdate.retryCount).toEqual({ increment: 1 });
    expect(execUpdate.nextRetryDate).toBeNull();

    const scheduleUpdate = prisma.retirementSchedule.update.mock.calls[0][0]
      .data;
    expect(scheduleUpdate.isActive).toBe(false);
    expect(scheduleUpdate.pausedReason).toContain('permanent');

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('retirement-schedule-paused'),
    );
  });

  it('treats insufficient balance result as a permanent failure', async () => {
    (service as any).performRetirement = jest.fn().mockResolvedValue({
      retirementIds: [],
      amountRetired: 0,
      remainingAmount: 10,
    });

    const result = await service.executeNow(schedule.id);

    expect(result.errorCategory).toBe('permanent');
    expect(result.status).toBe('dead');
    expect(prisma.retirementSchedule.update.mock.calls[0][0].data.isActive).toBe(
      false,
    );
  });

  it('retries transient errors with exponential backoff and jitter', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
    (service as any).performRetirement = jest
      .fn()
      .mockRejectedValue(new Error('RPC network timeout'));

    const result = await service.executeNow(schedule.id);

    expect(result.status).toBe('failed');
    expect(result.errorCategory).toBe('transient');
    expect(result.nextRetryDate).not.toBeNull();

    const update = prisma.scheduleExecution.update.mock.calls[0][0].data;
    expect(update.status).toBe('failed');
    expect(update.errorCategory).toBe('transient');
    expect(update.nextRetryDate.getTime()).toBe(1_000_000 + 60 * 1000);
    expect(prisma.retirementSchedule.update.mock.calls[0][0].data.isActive).toBe(
      undefined,
    );

    nowSpy.mockRestore();
    randomSpy.mockRestore();
  });

  it('marks the execution dead, pauses the schedule, and notifies when retries are exhausted', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    prisma.scheduleExecution.create.mockResolvedValue({
      id: 'exec_exhausted',
      scheduleId: schedule.id,
      retryCount: 2,
    });
    (service as any).performRetirement = jest
      .fn()
      .mockRejectedValue(new Error('RPC connection refused'));

    const result = await service.executeNow(schedule.id);

    expect(result.status).toBe('dead');
    expect(result.errorCategory).toBe('transient');
    expect(result.retryCount).toBe(3);

    const execUpdate = prisma.scheduleExecution.update.mock.calls[0][0].data;
    expect(execUpdate.status).toBe('dead');
    expect(execUpdate.nextRetryDate).toBeNull();

    const scheduleUpdate = prisma.retirementSchedule.update.mock.calls[0][0]
      .data;
    expect(scheduleUpdate.isActive).toBe(false);
    expect(scheduleUpdate.pausedReason).toContain('failed attempts');

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('retirement-schedule-paused'),
    );
  });
});

describe('error classification and backoff', () => {
  it('classifies known errors', () => {
    expect(classifyExecutionError(new Error('Insufficient balance'))).toBe(
      'permanent',
    );
    expect(classifyExecutionError(new Error('Credit is inactive'))).toBe(
      'permanent',
    );
    expect(classifyExecutionError(new Error('Validation failed'))).toBe(
      'permanent',
    );
    expect(classifyExecutionError(new Error('RPC timeout'))).toBe('transient');
    expect(classifyExecutionError(new Error('Network error'))).toBe('transient');
    expect(classifyExecutionError(new Error('Unexpected'))).toBe('unknown');
  });

  it('applies exponential backoff capped at max with jitter', () => {
    const config = resolveRetryConfig({
      RETIREMENT_RETRY_BASE_MS: '1000',
      RETIREMENT_RETRY_MAX_MS: '5000',
      RETIREMENT_RETRY_MAX_ATTEMPTS: '3',
    } as any);

    expect(computeRetryDelay(1, config, () => 0)).toBe(1000);
    expect(computeRetryDelay(2, config, () => 0)).toBe(2000);
    expect(computeRetryDelay(4, config, () => 0)).toBe(5000);
    const withJitter = computeRetryDelay(1, config, () => 1);
    expect(withJitter).toBeGreaterThan(1000);
    expect(withJitter).toBeLessThanOrEqual(5000);
  });
});
