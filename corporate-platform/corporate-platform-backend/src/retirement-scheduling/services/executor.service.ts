import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';
import { ScheduleService } from './schedule.service';
import {
  classifyExecutionError,
  computeRetryDelay,
  ExecutionErrorCategory,
  resolveRetryConfig,
  RetryConfig,
} from './error-classifier';

@Injectable()
export class ExecutorService {
  private readonly logger = new Logger(ExecutorService.name);
  private readonly retryConfig: RetryConfig = resolveRetryConfig();

  constructor(
    private readonly prisma: PrismaService,
    private readonly scheduleService: ScheduleService,
  ) {}

  async executeDueSchedules(now: Date = new Date()) {
    const prisma = this.prisma as any;

    const dueSchedules = (await prisma.retirementSchedule.findMany({
      where: {
        isActive: true,
        nextRunDate: { lte: now },
        OR: [{ endDate: null }, { endDate: { gte: now } }],
      },
      orderBy: { nextRunDate: 'asc' },
    } as any)) as any[];

    const retriable = (await prisma.scheduleExecution.findMany({
      where: {
        status: 'failed',
        retryCount: { lt: this.retryConfig.maxAttempts },
        nextRetryDate: { lte: now },
      },
      include: { schedule: true },
    } as any)) as any[];

    const scheduleResults = [];
    for (const schedule of dueSchedules) {
      scheduleResults.push(await this.executeSchedule(schedule.id, false));
    }

    const retryResults = [];
    for (const execution of retriable) {
      retryResults.push(
        await this.executeSchedule(execution.scheduleId, false, execution.id),
      );
    }

    return {
      processedSchedules: scheduleResults.length,
      retriedExecutions: retryResults.length,
      scheduleResults,
      retryResults,
    };
  }

  async executeNow(scheduleId: string) {
    return this.executeSchedule(scheduleId, true);
  }

  private async executeSchedule(
    scheduleId: string,
    isManual: boolean,
    existingExecutionId?: string,
  ): Promise<any> {
    const prisma = this.prisma as any;

    const schedule = (await prisma.retirementSchedule.findUnique({
      where: { id: scheduleId },
    })) as any;

    if (!schedule) {
      return { scheduleId, status: 'failed', error: 'Schedule not found' };
    }

    const execution = existingExecutionId
      ? await prisma.scheduleExecution.update({
          where: { id: existingExecutionId },
          data: {
            status: 'processing',
            executedDate: new Date(),
          } as any,
        })
      : await prisma.scheduleExecution.create({
          data: {
            scheduleId: schedule.id,
            scheduledDate: schedule.nextRunDate,
            status: 'processing',
            executedDate: new Date(),
          } as any,
        });

    try {
      const result = await this.performRetirement(schedule);

      if (result.amountRetired === 0 && result.remainingAmount > 0) {
        return this.handleFailure(
          schedule,
          execution,
          `Insufficient balance. Remaining amount: ${result.remainingAmount}`,
          'permanent',
          isManual,
        );
      }

      const completedStatus =
        result.remainingAmount > 0 ? 'partial' : 'success';

      const executionStatus =
        completedStatus === 'success' || completedStatus === 'partial'
          ? 'completed'
          : 'failed';

      await prisma.scheduleExecution.update({
        where: { id: execution.id },
        data: {
          status: executionStatus,
          amountRetired: result.amountRetired,
          retirementIds: result.retirementIds,
          errorMessage:
            result.remainingAmount > 0
              ? `Insufficient balance. Remaining amount: ${result.remainingAmount}`
              : null,
          errorCategory: null,
          nextRetryDate: null,
        } as any,
      });

      const now = new Date();
      const nextRunDate = this.scheduleService.calculateNextRunDate(
        schedule.nextRunDate,
        schedule.frequency,
        schedule.interval,
      );

      await prisma.retirementSchedule.update({
        where: { id: schedule.id },
        data: {
          lastRunDate: now,
          lastRunStatus: completedStatus,
          runCount: { increment: 1 },
          nextRunDate,
          isActive: schedule.frequency === 'one-time' ? false : schedule.isActive,
        } as any,
      });

      if (schedule.notifyAfter) {
        this.logger.log(
          JSON.stringify({
            type: 'retirement-execution',
            channel: ['email', 'in-app'],
            companyId: schedule.companyId,
            createdBy: schedule.createdBy,
            scheduleId: schedule.id,
            status: completedStatus,
            amountRetired: result.amountRetired,
            retirementIds: result.retirementIds,
          }),
        );
      }

      return {
        scheduleId,
        executionId: execution.id,
        status: completedStatus,
        isManual,
        amountRetired: result.amountRetired,
        retirementIds: result.retirementIds,
      };
    } catch (error) {
      const err = error as Error;
      const category = classifyExecutionError(error);
      this.logger.error(
        `Execution failed for schedule ${scheduleId} [${category}]: ${err.message}`,
      );

      return this.handleFailure(
        schedule,
        execution,
        err.message,
        category,
        isManual,
      );
    }
  }

  private async handleFailure(
    schedule: any,
    execution: any,
    message: string,
    category: ExecutionErrorCategory,
    isManual: boolean,
  ): Promise<any> {
    const prisma = this.prisma as any;
    const attempt = (execution.retryCount ?? 0) + 1;
    const isPermanent = category === 'permanent';
    const canRetry = !isPermanent && attempt < this.retryConfig.maxAttempts;
    const isDead = !canRetry;

    const nextRetryDate = canRetry
      ? new Date(Date.now() + computeRetryDelay(attempt, this.retryConfig))
      : null;

    await prisma.scheduleExecution.update({
      where: { id: execution.id },
      data: {
        status: canRetry ? 'failed' : 'dead',
        errorMessage: message,
        errorCategory: category,
        retryCount: { increment: 1 },
        nextRetryDate,
      } as any,
    });

    const now = new Date();
    const pausedReason = isDead
      ? isPermanent
        ? `Paused due to permanent execution error: ${message}`
        : `Paused after ${this.retryConfig.maxAttempts} failed attempts: ${message}`
      : null;

    await prisma.retirementSchedule.update({
      where: { id: schedule.id },
      data: {
        lastRunDate: now,
        lastRunStatus: 'failed',
        ...(isDead ? { isActive: false, pausedReason } : {}),
      } as any,
    });

    if (isDead) {
      this.sendFailureNotification({
        type: 'retirement-schedule-paused',
        channel: ['email', 'in-app'],
        companyId: schedule.companyId,
        createdBy: schedule.createdBy,
        scheduleId: schedule.id,
        executionId: execution.id,
        scheduleName: schedule.name,
        errorCategory: category,
        retryCount: attempt,
        pausedReason,
        message,
      });
    }

    return {
      scheduleId: schedule.id,
      executionId: execution.id,
      status: canRetry ? 'failed' : 'dead',
      isManual,
      error: message,
      errorCategory: category,
      retryCount: attempt,
      nextRetryDate,
    };
  }

  private sendFailureNotification(payload: Record<string, any>) {
    this.logger.log(JSON.stringify(payload));
  }

  private async performRetirement(schedule: any) {
    let remaining = schedule.amount;
    const retirementIds: string[] = [];
    let amountRetired = 0;

    const credits = await this.selectCreditsForSchedule(schedule);

    for (const credit of credits) {
      if (remaining <= 0) break;

      const retireAmount = Math.min(remaining, credit.availableAmount ?? 0);
      if (retireAmount <= 0) continue;

      const retirement = await (this.prisma as any).$transaction(
        async (tx: any) => {
          await tx.credit.update({
            where: { id: credit.id },
            data: { availableAmount: { decrement: retireAmount } },
          });

          return tx.retirement.create({
            data: {
              companyId: schedule.companyId,
              userId: schedule.createdBy,
              creditId: credit.id,
              amount: retireAmount,
              purpose: schedule.purpose,
              purposeDetails: `Scheduled retirement: ${schedule.name}`,
              priceAtRetirement: 10,
              transactionHash: `tx_${Math.random().toString(36).slice(2, 10)}`,
              transactionUrl: 'https://stellar.expert/explorer/testnet/tx/...',
              verifiedAt: new Date(),
            },
          });
        },
      );

      retirementIds.push(retirement.id);
      amountRetired += retireAmount;
      remaining -= retireAmount;
    }

    return {
      retirementIds,
      amountRetired,
      remainingAmount: remaining,
    };
  }

  private async selectCreditsForSchedule(schedule: any) {
    if (
      schedule.creditSelection === 'specific' &&
      schedule.creditIds.length > 0
    ) {
      return this.prisma.credit.findMany({
        where: {
          id: { in: schedule.creditIds },
          availableAmount: { gt: 0 },
        },
        orderBy: { availableAmount: 'desc' },
      });
    }

    return this.prisma.credit.findMany({
      where: { availableAmount: { gt: 0 } },
      orderBy: { availableAmount: 'desc' },
      take: 20,
    });
  }
}
