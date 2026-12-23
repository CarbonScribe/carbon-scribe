import { createHash } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';
import { CartService } from '../../cart/cart.service';
import { PortfolioService } from '../../portfolio/portfolio.service';
import { AvailabilityService } from '../../credit/services/availability.service';
import { AvailabilityChangeType } from '../../credit/interfaces/availability.interface';
import { ProducerService } from '../../event-bus/producer.service';
import { MailService } from '../../mail/mail.service';
import { TenantContextStore } from '../../multi-tenant/tenant-context.store';

export type SettlementStatus = 'pending' | 'ordered' | 'paid' | 'transferred';

// Longer than any gateway or SMTP timeout; frees claims left by a crash.
const CLAIM_TTL_MS = 5 * 60 * 1000;
const AUCTION_TOPIC = 'marketplace.events';
const NOTIFICATION_TOPIC = 'notification.events';

/** Stable UUID per logical event, so a retry can never emit a second one. */
function eventId(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Settles an auction one accepted bid at a time:
 * pending -> ordered -> paid -> transferred.
 *
 * Each arrow is its own transaction that locks the bid row and re-checks its
 * status, so a retry resumes where the last attempt stopped. Events are written
 * to the outbox in the same transaction as the state change they describe.
 */
@Injectable()
export class SettlementService {
  private readonly logger = new Logger(SettlementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cartService: CartService,
    private readonly portfolioService: PortfolioService,
    private readonly availability: AvailabilityService,
    private readonly producer: ProducerService,
    private readonly mail: MailService,
    private readonly tenantContext: TenantContextStore,
  ) {}

  async settleAuction(auctionId: string, callerCompanyId: string) {
    // Settlement spans every bidder's company, so it cannot run tenant-scoped:
    // Bid queries would silently return only the caller's own bids. Access is
    // enforced explicitly in begin().
    return this.tenantContext.runWithContext(null, async () => {
      const resumingNotifications = await this.begin(
        auctionId,
        callerCompanyId,
      );
      const failed = resumingNotifications
        ? []
        : await this.settleBids(auctionId);
      if (!resumingNotifications && failed.length === 0) {
        await this.finalize(auctionId);
      }
      // Winners who did settle are told even if another bid is stuck.
      const notificationsPending = await this.notify(auctionId);
      if (failed.length > 0) {
        throw new ConflictException(
          `Settlement incomplete for bids: ${failed.join(', ')}. Retry to resume.`,
        );
      }
      const auction = await this.prisma.auction.findUnique({
        where: { id: auctionId },
      });
      return { ...auction, notificationsPending };
    });
  }

  /**
   * Validate and move the auction to 'settling'. Returns true when the auction
   * is already settled and only unsent notifications remain.
   */
  private async begin(auctionId: string, callerCompanyId: string) {
    return this.prisma.$transaction(async (tx: any) => {
      // Same lock as bid placement, so no bid can slip in after this point.
      await tx.$queryRaw`SELECT "id" FROM "Auction" WHERE "id" = ${auctionId} FOR UPDATE`;
      const auction = await tx.auction.findUnique({
        where: { id: auctionId },
        include: { credit: true },
      });

      if (!auction) {
        throw new BadRequestException('Auction not found');
      }
      const seller = auction.credit.companyId;
      // Fails closed: a credit with no owner cannot be settled by anyone here.
      if (!seller || seller !== callerCompanyId) {
        throw new ForbiddenException(
          'Only the company that owns the credit can settle this auction',
        );
      }

      if (auction.status === 'settled') {
        const unsent = await tx.bid.count({
          where: {
            auctionId,
            settlementStatus: 'transferred',
            notifiedAt: null,
          },
        });
        if (unsent === 0) {
          throw new BadRequestException('Auction is already settled');
        }
        return true;
      }

      // An auction that did not sell out stays 'active' past its end time.
      const expired =
        auction.status === 'active' && auction.endTime <= new Date();
      if (!['ended', 'settling'].includes(auction.status) && !expired) {
        throw new BadRequestException(
          `Cannot settle an auction that is ${auction.status}`,
        );
      }

      await tx.auction.update({
        where: { id: auctionId },
        data: { status: 'settling' },
      });
      return false;
    });
  }

  private async settleBids(auctionId: string) {
    const bids = await this.prisma.bid.findMany({
      where: { auctionId, status: 'accepted' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const failed: string[] = [];

    // One bidder's failure must not block the others.
    for (const bid of bids) {
      try {
        await this.createOrder(bid.id);
        await this.takePayment(bid.id);
        await this.transfer(bid.id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Settlement of bid ${bid.id} failed: ${message}`);
        await this.prisma.bid.updateMany({
          where: { id: bid.id, settlementStatus: { not: 'transferred' } },
          data: { settlementError: message.slice(0, 500) },
        });
        failed.push(bid.id);
      }
    }

    return failed;
  }

  /**
   * Lease a bid around an external side effect (charge, email), which a row
   * lock cannot cover. Only one concurrent request gets it.
   */
  private async claim(
    bidId: string,
    where: Record<string, unknown>,
  ): Promise<boolean> {
    const { count } = await this.prisma.bid.updateMany({
      where: {
        id: bidId,
        ...where,
        OR: [
          { claimedAt: null },
          { claimedAt: { lt: new Date(Date.now() - CLAIM_TTL_MS) } },
        ],
      },
      data: { claimedAt: new Date() },
    });
    return count === 1;
  }

  private async release(bidId: string) {
    await this.prisma.bid.updateMany({
      where: { id: bidId },
      data: { claimedAt: null },
    });
  }

  /** Run `work` only if the bid is still at `from`, then advance it to `to`. */
  private advance(
    bidId: string,
    from: SettlementStatus,
    to: SettlementStatus,
    work: (tx: any, bid: any) => Promise<Record<string, unknown> | void>,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT "id" FROM "Bid" WHERE "id" = ${bidId} FOR UPDATE`;
      const bid = await tx.bid.findUnique({
        where: { id: bidId },
        include: { auction: true, order: true },
      });
      if (bid.settlementStatus !== from) return false;

      const extra = await work(tx, bid);
      await tx.bid.update({
        where: { id: bidId },
        data: { ...extra, settlementStatus: to, settlementError: null },
      });
      return true;
    });
  }

  /** Claim inventory and create the order together, before any money moves. */
  private async createOrder(bidId: string) {
    let created: { id: string; userId: string } | undefined;
    await this.advance(bidId, 'pending', 'ordered', async (tx, bid) => {
      await this.availability.decrementWithin(tx, {
        creditId: bid.auction.creditId,
        amount: bid.quantity,
        changedBy: bid.userId,
        changeType: AvailabilityChangeType.PURCHASE,
        reason: `auction-bid:${bid.id}`,
        respectReservations: true,
      });
      created = await this.cartService.createDirectOrder(tx, {
        bidId: bid.id,
        companyId: bid.companyId,
        userId: bid.userId,
        creditId: bid.auction.creditId,
        quantity: bid.quantity,
        price: bid.bidPrice,
      });
    });
    if (created) {
      await this.cartService.logOrderCreated(created.id, created.userId);
    }
  }

  private async takePayment(bidId: string) {
    const current: any = await this.prisma.bid.findUnique({
      where: { id: bidId },
    });
    if (current.settlementStatus !== 'ordered') return;
    if (!(await this.claim(bidId, { settlementStatus: 'ordered' }))) {
      throw new ConflictException('Payment is already in progress');
    }

    try {
      const bid: any = await this.prisma.bid.findUnique({
        where: { id: bidId },
        include: { order: true },
      });
      // Outside any transaction: never hold row locks across a gateway call.
      const payment = await this.cartService.chargeOrder(
        bid.order.id,
        bid.order.paymentMethod,
        bid.order.total,
      );
      if (payment.status !== 'approved') {
        throw new Error(`Payment ${payment.status} for order ${bid.order.id}`);
      }

      await this.advance(bidId, 'ordered', 'paid', async (tx) => {
        await tx.order.update({
          where: { id: bid.order.id },
          data: {
            paymentId: payment.paymentId,
            transactionHash: payment.transactionHash,
            paidAt: new Date(),
          },
        });
        return { paymentId: payment.paymentId };
      });
    } finally {
      await this.release(bidId);
    }
  }

  private async transfer(bidId: string) {
    await this.advance(bidId, 'paid', 'transferred', async (tx, bid) => {
      const { creditId } = bid.auction;
      await this.portfolioService.addHolding(tx, {
        companyId: bid.companyId,
        creditId,
        quantity: bid.quantity,
        price: bid.bidPrice,
      });
      await tx.transaction.create({
        data: {
          companyId: bid.companyId,
          userId: bid.userId,
          type: 'transfer',
          orderId: bid.order.id,
          amount: bid.order.total,
          status: 'completed',
          metadata: { bidId: bid.id, creditId, quantity: bid.quantity },
        },
      });
      await tx.order.update({
        where: { id: bid.order.id },
        data: { status: 'completed', completedAt: new Date() },
      });
      await this.producer.publish(
        AUCTION_TOPIC,
        {
          id: eventId(`auction.bid.settled:${bid.id}`),
          type: 'auction.bid.settled',
          source: 'corporate-platform',
          timestamp: new Date().toISOString(),
          correlationId: bid.auctionId,
          userId: bid.userId,
          companyId: bid.companyId,
          data: {
            auctionId: bid.auctionId,
            bidId: bid.id,
            orderId: bid.order.id,
            creditId,
            quantity: bid.quantity,
            bidPrice: bid.bidPrice,
          },
          version: '1.0.0',
        },
        undefined,
        { tx },
      );
    });
  }

  private async finalize(auctionId: string) {
    await this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT "id" FROM "Auction" WHERE "id" = ${auctionId} FOR UPDATE`;
      const auction = await tx.auction.findUnique({ where: { id: auctionId } });
      if (auction.status === 'settled') return;

      const bids = await tx.bid.findMany({
        where: { auctionId, status: 'accepted' },
      });
      const totalSold = bids.reduce((sum, bid) => sum + bid.quantity, 0);
      // Lowest accepted price. Each bidder still pays their own bid price.
      const clearingPrice = bids.length
        ? Math.min(...bids.map((bid) => bid.bidPrice))
        : null;

      await tx.auction.update({
        where: { id: auctionId },
        data: { status: 'settled', totalSold, clearingPrice },
      });
      await this.producer.publish(
        AUCTION_TOPIC,
        {
          id: eventId(`auction.settled:${auctionId}`),
          type: 'auction.settled',
          source: 'corporate-platform',
          timestamp: new Date().toISOString(),
          correlationId: auctionId,
          data: {
            auctionId,
            creditId: auction.creditId,
            clearingPrice,
            totalSold,
            bidCount: bids.length,
          },
          version: '1.0.0',
        },
        undefined,
        { tx },
      );
    });
  }

  /**
   * Email each winner once. Delivery is at-least-once: a mail failure leaves
   * notifiedAt empty, and calling settle again retries it.
   */
  private async notify(auctionId: string): Promise<number> {
    const bids: any[] = await this.prisma.bid.findMany({
      where: {
        auctionId,
        settlementStatus: 'transferred',
        notifiedAt: null,
      },
      include: {
        user: true,
        order: true,
        auction: { include: { credit: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    let pending = 0;

    for (const bid of bids) {
      const unsent = { settlementStatus: 'transferred', notifiedAt: null };
      if (!(await this.claim(bid.id, unsent))) {
        pending += 1;
        continue;
      }
      try {
        await this.mail.sendAuctionSettledEmail(bid.user.email, {
          quantity: bid.quantity,
          projectName: bid.auction.credit.projectName,
          orderNumber: bid.order.orderNumber,
        });
        const sentAt = new Date();
        const id = eventId(`notification.sent:${bid.id}`);
        await this.prisma.$transaction(async (tx: any) => {
          await tx.bid.update({
            where: { id: bid.id },
            data: { notifiedAt: sentAt },
          });
          await this.producer.publish(
            NOTIFICATION_TOPIC,
            {
              id,
              type: 'notification.sent',
              source: 'corporate-platform',
              timestamp: sentAt.toISOString(),
              correlationId: auctionId,
              userId: bid.userId,
              companyId: bid.companyId,
              data: {
                notificationId: id,
                userId: bid.userId,
                companyId: bid.companyId,
                type: 'auction.won',
                channel: 'email',
                subject: 'Your auction win has settled',
                sentAt: sentAt.toISOString(),
              },
              version: '1.0.0',
            },
            undefined,
            { tx },
          );
        });
      } catch (error) {
        pending += 1;
        this.logger.warn(
          `Notification for bid ${bid.id} failed: ${error instanceof Error ? error.message : error}`,
        );
      } finally {
        await this.release(bid.id);
      }
    }
    return pending;
  }
}
