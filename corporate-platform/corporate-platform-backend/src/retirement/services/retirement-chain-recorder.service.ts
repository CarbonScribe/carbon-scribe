import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';
import { RetirementService } from '../retirement.service';
import {
  SIGNING_PROVIDER_CONTRACT,
  SigningProvider,
} from '../../stellar/signing/signing-provider.interface';

export interface RetirementChainFields {
  chainStatus: 'simulated' | 'pending';
  isSimulated: boolean;
}

/**
 * Decides whether a retirement can be backed by a real on-chain call, and — if
 * so — reconciles the Retirement row with the outcome of that call (#915).
 *
 * Replaces the previous behaviour across the instant, batch and scheduled
 * retirement paths, which fabricated a random transaction hash, a placeholder
 * explorer URL and an immediate `verifiedAt` regardless of whether anything
 * was actually submitted on-chain.
 */
@Injectable()
export class RetirementChainRecorderService {
  private readonly logger = new Logger(RetirementChainRecorderService.name);

  constructor(
    @Inject(SIGNING_PROVIDER_CONTRACT)
    private readonly signingProvider: SigningProvider,
    private readonly retirementService: RetirementService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Call before creating a retirement. Throws when the signing provider can't
   * produce a real on-chain retirement and production hasn't explicitly opted
   * in to allowing simulated ones.
   */
  assertSimulationAllowed(): void {
    if (this.signingProvider.isLive()) return;

    const isProduction = process.env.NODE_ENV === 'production';
    const allowed = process.env.ALLOW_SIMULATED_RETIREMENTS === 'true';
    if (isProduction && !allowed) {
      throw new ServiceUnavailableException(
        'Simulated retirements are not permitted in production. Configure ' +
          'STELLAR_SIGNING_MODE=live, or set ALLOW_SIMULATED_RETIREMENTS=true ' +
          'to explicitly opt in.',
      );
    }
  }

  /**
   * Fields to write on the Retirement row at creation time, before any
   * on-chain call is attempted. `transactionHash`/`transactionUrl`/
   * `verifiedAt` are deliberately left null here — they are only ever set
   * (for a live call) by {@link recordOutcome} once there is a real result.
   */
  initialChainFields(): RetirementChainFields {
    const live = this.signingProvider.isLive();
    return {
      chainStatus: live ? 'pending' : 'simulated',
      isSimulated: !live,
    };
  }

  /**
   * Attempt the real on-chain retirement for an already-created Retirement
   * row and patch it with the outcome. No-op when the signing provider isn't
   * live (the row is already correctly marked `simulated` by
   * {@link initialChainFields}).
   *
   * Never throws: the inventory decrement for this retirement has already
   * committed by the time this runs, so a chain failure must not undo it —
   * it's recorded as `chainStatus: 'failed'` instead, and left eligible for
   * manual retry/investigation.
   */
  async recordOutcome(params: {
    retirementId: string;
    companyId: string;
    userId: string;
    creditId: string;
    amount: number;
    purpose: string;
  }): Promise<void> {
    if (!this.signingProvider.isLive()) return;

    try {
      const result = await this.retirementService.retireCredits(
        params.companyId,
        params.userId,
        params.creditId,
        params.amount,
        params.purpose,
        params.retirementId,
      );

      const status = await this.retirementService.getRetirementStatus(
        params.companyId,
        result.workflowId,
      );

      const chainStatus =
        status.status === 'CONFIRMED'
          ? 'confirmed'
          : status.status === 'FAILED'
            ? 'failed'
            : 'pending';

      await this.prisma.retirement.update({
        where: { id: params.retirementId },
        data: {
          transactionHash: result.transactionHash || undefined,
          chainStatus,
          verifiedAt:
            chainStatus === 'confirmed'
              ? (status.confirmedAt ?? new Date())
              : null,
        },
      });
    } catch (error) {
      this.logger.error(
        `On-chain retirement failed for retirement ${params.retirementId}: ${(error as Error).message}`,
      );
      await this.prisma.retirement
        .update({
          where: { id: params.retirementId },
          data: { chainStatus: 'failed' },
        })
        .catch(() => undefined);
    }
  }
}
