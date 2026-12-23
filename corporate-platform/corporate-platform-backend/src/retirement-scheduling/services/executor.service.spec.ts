import { Logger } from '@nestjs/common';
import { ExecutorService } from './executor.service';
import {
  classifyExecutionError,
  computeRetryDelay,
  resolveRetryConfig,
} from './error-classifier';

/** Minimal Prisma `where` evaluator for the fields the executor uses. */
function matches(row: any, where: any): boolean {
  return Object.entries(where ?? {}).every(([field, cond]: [string, any]) => {
    if (field === 'OR') return cond.some((c: any) => matches(row, c));
    if (field === 'AND') return cond.every((c: any) => matches(row, c));
    const value = row[field];
    if (cond === null) return value === null || value === undefined;
    if (cond instanceof Date || typeof cond !== 'object') return value === cond;
    if (value === null || value === undefined) return false;
    if ('lte' in cond && !(value <= cond.lte)) return false;
    if ('lt' in cond && !(value < cond.lt)) return false;
    if ('gte' in cond && !(value >= cond.gte)) return false;
    return true;
  });
}

function apply(row: any, data: any) {
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && 'increment' in (v as any)) {
      row[k] = (row[k] ?? 0) + (v as any).increment;
    } else {
      row[k] = v;
    }
  }
  return { ...row };
}

/**
 * In-memory stand-in for the two tables. `updateMany` evaluates and writes
 * synchronously, i.e. atomically with respect to other callers — the same
 * guarantee a single conditional UPDATE statement gives in Postgres.
 */
function createFakePrisma() {
  const schedules = new Map<string, any>();
  const executions = new Map<string, any>();
  let seq = 0;
  const table = (rows: Map<string, any>) => ({
    findMany: jest.fn(async ({ where }: any) =>
      [...rows.values()]
        .filter((r) => matches(r, where))
        .map((r) => ({ ...r })),
    ),
    findUnique: jest.fn(async ({ where }: any) => {
      const row = rows.get(where.id);
      return row ? { ...row } : null;
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hits = [...rows.values()].filter((r) => matches(r, where));
      hits.forEach((r) => apply(r, data));
      return { count: hits.length };
    }),
    update: jest.fn(async ({ where, data }: any) =>
      apply(rows.get(where.id), data),
    ),
    create: jest.fn(async ({ data }: any) => {
      const row = {
        id: `exec_${++seq}`,
        retryCount: 0,
        lockedUntil: null,
        ...data,
      };
      rows.set(row.id, row);
      return { ...row };
    }),
  });
  return {
    schedules,
    executions,
    retirementSchedule: table(schedules),
    scheduleExecution: table(executions),
    $transaction: jest.fn(async (ops: any) =>
      Array.isArray(ops) ? Promise.all(ops) : ops({}),
    ),
  };
}

const scheduleService = {
  calculateNextRunDate: (from: Date) =>
    new Date(from.getTime() + 24 * 60 * 60 * 1000),
};

function dueSchedule(id: string, nextRunDate: Date) {
  return {
    id,
    companyId: 'c1',
    createdBy: 'u1',
    name: id,
    amount: 5,
    frequency: 'daily',
    interval: 1,
    isActive: true,
    endDate: null,
    nextRunDate,
    notifyAfter: false,
    lockedUntil: null,
    lockedBy: null,
    runCount: 0,
  };
}

describe('ExecutorService', () => {
  const now = new Date('2026-02-23T12:00:00.000Z');
  let prisma: ReturnType<typeof createFakePrisma>;
  let performRetirement: jest.SpyInstance;

  beforeEach(() => {
    prisma = createFakePrisma();
    performRetirement = jest
      .spyOn(ExecutorService.prototype as any, 'performRetirement')
      .mockImplementation(async () => {
        // Yield so concurrent runners genuinely interleave.
        await new Promise((r) => setTimeout(r, 5));
        return {
          amountRetired: 5,
          retirementIds: ['ret_1'],
          remainingAmount: 0,
        };
      });
  });

  afterEach(() => jest.restoreAllMocks());

  const chainRecorder = {
    assertSimulationAllowed: jest.fn(),
    initialChainFields: jest
      .fn()
      .mockReturnValue({ chainStatus: 'simulated', isSimulated: true }),
    recordOutcome: jest.fn().mockResolvedValue(undefined),
  };

  const newInstance = () =>
    new ExecutorService(
      prisma as any,
      scheduleService as any,
      chainRecorder as any,
    );

  it('identifies and executes only due schedules', async () => {
    prisma.schedules.set(
      'due_1',
      dueSchedule('due_1', new Date(now.getTime() - 1000)),
    );
    prisma.schedules.set('due_2', dueSchedule('due_2', now));
    prisma.schedules.set(
      'future',
      dueSchedule('future', new Date(now.getTime() + 60_000)),
    );

    const result = await newInstance().executeDueSchedules(now);

    expect(prisma.retirementSchedule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          nextRunDate: { lte: now },
        }),
      }),
    );
    expect(result.processedSchedules).toBe(2);
    expect(performRetirement).toHaveBeenCalledTimes(2);
  });

  it('executes each due schedule exactly once across two concurrent runners (#814)', async () => {
    prisma.schedules.set('s1', dueSchedule('s1', now));
    prisma.schedules.set('s2', dueSchedule('s2', now));

    const [a, b] = await Promise.all([
      newInstance().executeDueSchedules(now),
      newInstance().executeDueSchedules(now),
    ]);

    expect(performRetirement).toHaveBeenCalledTimes(2);
    expect(a.processedSchedules + b.processedSchedules).toBe(2);
    expect(a.skippedClaims + b.skippedClaims).toBe(2);
    for (const id of ['s1', 's2']) {
      const s = prisma.schedules.get(id);
      expect(s.runCount).toBe(1);
      expect(s.nextRunDate.getTime()).toBeGreaterThan(now.getTime());
      expect(s.lockedUntil).toBeNull();
    }
    expect(prisma.executions.size).toBe(2);
  });

  it('does not re-run a schedule another instance already advanced', async () => {
    prisma.schedules.set('s1', dueSchedule('s1', now));
    await newInstance().executeDueSchedules(now);
    await newInstance().executeDueSchedules(now);
    expect(prisma.schedules.get('s1').runCount).toBe(1);
  });

  it('skips a schedule whose lease is held and reclaims it once the lease expires', async () => {
    const held = {
      ...dueSchedule('s1', now),
      lockedUntil: new Date(now.getTime() + 60_000),
      lockedBy: 'crashed-instance',
    };
    prisma.schedules.set('s1', held);

    const first = await newInstance().executeDueSchedules(now);
    expect(first.processedSchedules).toBe(0);
    expect(performRetirement).not.toHaveBeenCalled();

    // The holder crashed; after its lease expires the row is reclaimable.
    const later = new Date(now.getTime() + 61_000);
    const second = await newInstance().executeDueSchedules(later);
    expect(second.processedSchedules).toBe(1);
    expect(performRetirement).toHaveBeenCalledTimes(1);
    expect(prisma.schedules.get('s1').lockedUntil).toBeNull();
  });

  it('retries a failed execution exactly once across two concurrent runners', async () => {
    prisma.schedules.set('s1', {
      ...dueSchedule('s1', new Date(now.getTime() + 60_000)),
    });
    prisma.executions.set('exec_failed', {
      id: 'exec_failed',
      scheduleId: 's1',
      status: 'failed',
      retryCount: 1,
      nextRetryDate: now,
      lockedUntil: null,
      lockedBy: null,
    });
    const [a, b] = await Promise.all([
      newInstance().executeDueSchedules(now),
      newInstance().executeDueSchedules(now),
    ]);

    expect(a.retriedExecutions + b.retriedExecutions).toBe(1);
    expect(performRetirement).toHaveBeenCalledTimes(1);
    expect(prisma.executions.get('exec_failed').status).toBe('completed');
    expect(prisma.executions.get('exec_failed').lockedUntil).toBeNull();
  });

  it('commits the execution record and nextRunDate advance in one transaction', async () => {
    prisma.schedules.set('s1', dueSchedule('s1', now));
    await newInstance().executeDueSchedules(now);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(2);
  });

  it('refuses a manual run while another runner holds the schedule', async () => {
    prisma.schedules.set('s1', {
      ...dueSchedule('s1', now),
      lockedUntil: new Date(Date.now() + 60_000),
    });
    const result = await newInstance().executeNow('s1');
    expect(result.status).toBe('failed');
    expect(performRetirement).not.toHaveBeenCalled();
  });

  it('does not retry permanent errors and pauses the schedule', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    prisma.schedules.set('s1', {
      ...dueSchedule('s1', now),
      creditSelection: 'automatic',
      creditIds: [],
    });
    performRetirement.mockRejectedValue(
      new Error('Insufficient balance for credit'),
    );

    const result = await newInstance().executeNow('s1');

    expect(result.status).toBe('dead');
    expect(result.errorCategory).toBe('permanent');
    expect(result.nextRetryDate).toBeNull();

    const execution = [...prisma.executions.values()][0];
    expect(execution.status).toBe('dead');
    expect(execution.errorCategory).toBe('permanent');
    expect(execution.retryCount).toBe(1);
    expect(execution.nextRetryDate).toBeNull();
    expect(execution.lockedUntil).toBeNull();

    const updatedSchedule = prisma.schedules.get('s1');
    expect(updatedSchedule.isActive).toBe(false);
    expect(updatedSchedule.pausedReason).toContain('permanent');
    expect(updatedSchedule.lockedUntil).toBeNull();

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('retirement-schedule-paused'),
    );
  });

  it('treats insufficient balance result as a permanent failure', async () => {
    prisma.schedules.set('s1', {
      ...dueSchedule('s1', now),
      creditSelection: 'automatic',
      creditIds: [],
    });
    performRetirement.mockResolvedValue({
      retirementIds: [],
      amountRetired: 0,
      remainingAmount: 10,
    });

    const result = await newInstance().executeNow('s1');

    expect(result.errorCategory).toBe('permanent');
    expect(result.status).toBe('dead');
    expect(prisma.schedules.get('s1').isActive).toBe(false);
    expect([...prisma.executions.values()][0].errorCategory).toBe('permanent');
  });

  it('retries transient errors with exponential backoff and jitter', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
    prisma.schedules.set('s1', {
      ...dueSchedule('s1', now),
      creditSelection: 'automatic',
      creditIds: [],
    });
    performRetirement.mockRejectedValue(new Error('RPC network timeout'));

    const result = await newInstance().executeNow('s1');

    expect(result.status).toBe('failed');
    expect(result.errorCategory).toBe('transient');
    expect(result.nextRetryDate).not.toBeNull();

    const execution = [...prisma.executions.values()][0];
    expect(execution.status).toBe('failed');
    expect(execution.errorCategory).toBe('transient');
    expect(execution.nextRetryDate.getTime()).toBe(1_000_000 + 60 * 1000);
    expect(prisma.schedules.get('s1').isActive).toBe(true);
    expect(prisma.schedules.get('s1').pausedReason).toBeUndefined();
    expect(prisma.schedules.get('s1').lockedUntil).toBeNull();

    nowSpy.mockRestore();
    randomSpy.mockRestore();
  });

  it('marks the execution dead, pauses the schedule, and notifies when retries are exhausted', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    prisma.schedules.set('s1', {
      ...dueSchedule('s1', new Date(now.getTime() + 60_000)),
      creditSelection: 'automatic',
      creditIds: [],
    });
    prisma.executions.set('exec_exhausted', {
      id: 'exec_exhausted',
      scheduleId: 's1',
      status: 'failed',
      retryCount: 2,
      nextRetryDate: now,
      lockedUntil: null,
      lockedBy: null,
    });
    performRetirement.mockRejectedValue(new Error('RPC connection refused'));

    await newInstance().executeDueSchedules(now);

    const execution = prisma.executions.get('exec_exhausted');
    expect(execution.status).toBe('dead');
    expect(execution.errorCategory).toBe('transient');
    expect(execution.retryCount).toBe(3);
    expect(execution.nextRetryDate).toBeNull();

    const updatedSchedule = prisma.schedules.get('s1');
    expect(updatedSchedule.isActive).toBe(false);
    expect(updatedSchedule.pausedReason).toContain('failed attempts');

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('retirement-schedule-paused'),
    );
  });
});

// #915 — exercises the real performRetirement, which the suite above
// deliberately mocks out at the prototype level for its own scheduling tests.
describe('ExecutorService on-chain recording', () => {
  function buildPrismaWithCredits(credits: any[]) {
    const prisma = createFakePrisma() as any;
    prisma.credit = {
      findMany: jest.fn(async () => credits.map((c) => ({ ...c }))),
      update: jest.fn(async ({ where, data }: any) => {
        const credit = credits.find((c) => c.id === where.id);
        if ('decrement' in (data.availableAmount ?? {})) {
          credit.availableAmount -= data.availableAmount.decrement;
        }
        return { ...credit };
      }),
    };
    prisma.retirement = {
      create: jest.fn(async ({ data }: any) => ({ id: 'ret_1', ...data })),
    };
    prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
    return prisma;
  }

  const chainRecorder = {
    assertSimulationAllowed: jest.fn(),
    initialChainFields: jest
      .fn()
      .mockReturnValue({ chainStatus: 'simulated', isSimulated: true }),
    recordOutcome: jest.fn().mockResolvedValue(undefined),
  };

  const schedule = {
    companyId: 'c1',
    createdBy: 'u1',
    amount: 5,
    purpose: 'scope1',
    name: 'Monthly offset',
    creditSelection: 'any',
  };

  beforeEach(() => jest.clearAllMocks());

  it('refuses to retire when the chain recorder blocks simulated retirements', async () => {
    const prisma = buildPrismaWithCredits([
      { id: 'cr1', availableAmount: 10, pricePerTon: 7 },
    ]);
    chainRecorder.assertSimulationAllowed.mockImplementation(() => {
      throw new Error('simulated retirements are not permitted');
    });
    const service = new ExecutorService(
      prisma,
      scheduleService as any,
      chainRecorder as any,
    );

    await expect(
      (service as any).performRetirement(schedule),
    ).rejects.toThrow('simulated retirements are not permitted');
    expect(prisma.retirement.create).not.toHaveBeenCalled();
  });

  it('uses the real credit price and chain recorder fields, never a fabricated hash', async () => {
    const prisma = buildPrismaWithCredits([
      { id: 'cr1', availableAmount: 10, pricePerTon: 7 },
    ]);
    chainRecorder.assertSimulationAllowed.mockImplementation(() => undefined);
    const service = new ExecutorService(
      prisma,
      scheduleService as any,
      chainRecorder as any,
    );

    await (service as any).performRetirement(schedule);

    expect(prisma.retirement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        priceAtRetirement: 7,
        chainStatus: 'simulated',
        isSimulated: true,
      }),
    });
    expect(
      prisma.retirement.create.mock.calls[0][0].data.transactionHash,
    ).toBeUndefined();
    expect(chainRecorder.recordOutcome).toHaveBeenCalledWith({
      retirementId: 'ret_1',
      companyId: 'c1',
      userId: 'u1',
      creditId: 'cr1',
      amount: 5,
      purpose: 'scope1',
    });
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
    expect(classifyExecutionError(new Error('Network error'))).toBe(
      'transient',
    );
    expect(classifyExecutionError(new Error('Unexpected'))).toBe('unknown');
  });

  it('applies exponential backoff capped at max with jitter', () => {
    const config = resolveRetryConfig({
      RETIREMENT_RETRY_BASE_MS: '1000',
      RETIREMENT_RETRY_MAX_MS: '5000',
      RETRY_MAX_ATTEMPTS: '3',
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
