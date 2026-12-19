import { Injectable, Logger } from '@nestjs/common';
import { ValidationService } from './validation.service';
import { RetireCreditsDto } from '../dto/retire-credits.dto';
import { AvailabilityService } from '../../credit/services/availability.service';
import {
  AvailabilityChangeType,
  PrismaTxClient,
} from '../../credit/interfaces/availability.interface';
import { RetirementChainRecorderService } from './retirement-chain-recorder.service';
import { PrismaService } from '../../shared/database/prisma.service';

@Injectable()
export class InstantRetirementService {
  private readonly logger = new Logger(InstantRetirementService.name);

  constructor(
    private validationService: ValidationService,
    private readonly availability: AvailabilityService,
    private readonly chainRecorder: RetirementChainRecorderService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Retire credits immediately.
   *
   * Inventory handling (#516):
   *  - The advisory pre-check gives fast user-facing feedback, but the binding
   *    check happens *inside* the transaction below, while the credit row is
   *    locked, so the check and the decrement are no longer separated by a
   *    TOCTOU window.
   *  - The decrement goes through the shared {@link AvailabilityService}
   *    path — the same one used by cart reservation and order checkout — which
   *    previously was bypassed here by a hand-rolled
   *    `{ available: { decrement } }` update. `available` is not a field on the
   *    Prisma `Credit` model (the field is `availableAmount`), so that update
   *    threw at runtime and retired credits were never actually decremented.
   *  - Retirement deliberately does not take a CreditReservation of its own —
   *    it is a single atomic act with no user "hold" phase — but it *does*
   *    respect existing cart reservations, so a concurrent checkout and a
   *    direct retirement cannot both consume the same units.
   */
  async retire(companyId: string, userId: string, dto: RetireCreditsDto) {
    // 0. Production refuses a simulated retirement unless explicitly
    //    allowed (#915) — fail before touching inventory at all.
    this.chainRecorder.assertSimulationAllowed();

    // 1. Advisory pre-check — fails fast with a friendly message before we
    //    open a transaction. Not the authoritative guard.
    await this.validationService.validateRetirement(
      companyId,
      dto.creditId,
      dto.amount,
    );

    const updatedRetirement = await this.availability.runSerializable(
      async (txClient: unknown) => {
        const tx = txClient as any;

        // 2. Authoritative check, taking the credit's row lock for the rest
        //    of this transaction.
        await this.validationService.validateRetirementWithin(
          tx as PrismaTxClient,
          companyId,
          dto.creditId,
          dto.amount,
        );

        // 3. Decrement through the shared path, still under the same lock.
        const result = await this.availability.decrementWithin(
          tx as PrismaTxClient,
          {
            creditId: dto.creditId,
            amount: dto.amount,
            changedBy: userId,
            changeType: AvailabilityChangeType.RETIRE,
            reason: `retirement:${dto.purpose}`,
            respectReservations: true,
          },
        );

        this.logger.log(
          `Retiring ${dto.amount} units of credit ${dto.creditId} for company ${companyId} ` +
            `(availableAmount ${result.availableAmount} -> ${result.newAmount})`,
        );

        const credit = await tx.credit.findUnique({
          where: { id: dto.creditId },
          select: { pricePerTon: true },
        });

        // 4. Create retirement record. Chain fields are provisional — never
        //    fabricated — and only ever upgraded by chainRecorder.recordOutcome
        //    below once a real on-chain result exists (#915).
        const retirement = await tx.retirement.create({
          data: {
            companyId,
            userId,
            creditId: dto.creditId,
            amount: dto.amount,
            purpose: dto.purpose,
            purposeDetails: dto.purposeDetails,
            priceAtRetirement: credit?.pricePerTon ?? 0,
            ...this.chainRecorder.initialChainFields(),
          },
          include: {
            company: true,
            credit: true,
          },
        });

        // 5. Update retirement with serial number/certificate placeholder
        const serialNumber = `RET-${new Date().getFullYear()}-${retirement.id
          .slice(-6)
          .toUpperCase()}`;

        return tx.retirement.update({
          where: { id: retirement.id },
          data: {
            certificateId: serialNumber,
          },
          include: {
            company: true,
            credit: true,
          },
        });
      },
    );

    // 6. Attempt the real on-chain call outside the transaction — inventory
    //    is already committed by this point, so a slow or failed chain call
    //    never holds the row lock open or blocks the retirement itself.
    await this.chainRecorder.recordOutcome({
      retirementId: updatedRetirement.id,
      companyId,
      userId,
      creditId: dto.creditId,
      amount: dto.amount,
      purpose: dto.purpose,
    });

    // recordOutcome may have just patched the row (live mode only) — re-read
    // so the caller doesn't see the stale pre-chain-call snapshot.
    if (!updatedRetirement.isSimulated) {
      return this.prisma.retirement.findUniqueOrThrow({
        where: { id: updatedRetirement.id },
        include: { company: true, credit: true },
      });
    }

    return updatedRetirement;
  }
}
