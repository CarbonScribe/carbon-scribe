import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { SettlementService } from './settlement.service';
import { TenantContextStore } from '../../multi-tenant/tenant-context.store';

/** Small stateful stand-in: transactions roll back on throw. */
function setup(bidCount = 3) {
  let state = {
    auction: {
      id: 'a1',
      status: 'ended',
      creditId: 'c1',
      endTime: new Date(0),
    } as any,
    bids: Array.from({ length: bidCount }, (_, i) => ({
      id: `b${i}`,
      userId: `u${i}`,
      companyId: `co${i}`,
      quantity: i + 1,
      bidPrice: 10 - i,
      settlementStatus: 'pending',
      notifiedAt: null as Date | null,
      claimedAt: null as Date | null,
    })) as any[],
    orders: [] as any[],
  };
  const joined = (bid: any) => ({
    ...bid,
    auction: { ...state.auction, credit: { projectName: 'P' } },
    order: state.orders.find((o) => o.bidId === bid.id),
    user: { email: `${bid.userId}@test.invalid` },
  });
  const matching = (where: any) =>
    state.bids.filter(
      (b) =>
        (!where.settlementStatus ||
          b.settlementStatus === where.settlementStatus) &&
        (where.notifiedAt !== null || b.notifiedAt === null),
    );

  const prisma: any = {
    $queryRaw: jest.fn(),
    $transaction: async (fn: any) => {
      const before = structuredClone(state);
      try {
        return await fn(prisma);
      } catch (error) {
        state = before;
        throw error;
      }
    },
    auction: {
      findUnique: async () => ({
        ...state.auction,
        credit: { companyId: 'seller' },
      }),
      update: async ({ data }: any) => Object.assign(state.auction, data),
    },
    bid: {
      findMany: async ({ where }: any) => matching(where).map(joined),
      findUnique: async ({ where }: any) =>
        joined(state.bids.find((b) => b.id === where.id)),
      count: async ({ where }: any) => matching(where).length,
      update: async ({ where, data }: any) =>
        Object.assign(state.bids.find((b) => b.id === where.id)!, data),
      updateMany: async ({ where, data }: any) => {
        const bid = state.bids.find((b) => b.id === where.id)!;
        // Claims carry an OR clause and lose to a live lease.
        if (where.OR && bid.claimedAt) return { count: 0 };
        Object.assign(bid, data);
        return { count: 1 };
      },
    },
    order: { update: jest.fn() },
    transaction: { create: jest.fn() },
  };

  const cart = {
    createDirectOrder: jest.fn(async (_tx: any, input: any) => {
      const order = {
        id: `o-${input.bidId}`,
        bidId: input.bidId,
        userId: input.userId,
        orderNumber: `ORD-${input.bidId}`,
        total: input.quantity * input.price,
        paymentMethod: 'credit_card',
      };
      state.orders.push(order);
      return order;
    }),
    chargeOrder: jest.fn(async (orderId: string) => ({
      paymentId: `pay-${orderId}`,
      status: 'approved',
      transactionHash: 'h',
    })),
    logOrderCreated: jest.fn(),
  };
  const portfolio = { addHolding: jest.fn() };
  const availability = { decrementWithin: jest.fn() };
  const producer = { publish: jest.fn() };
  const mail = { sendAuctionSettledEmail: jest.fn() };
  const service = new SettlementService(
    prisma,
    cart as any,
    portfolio as any,
    availability as any,
    producer as any,
    mail as any,
    new TenantContextStore(),
  );
  const eventTypes = () =>
    producer.publish.mock.calls.map((call: any[]) => call[1].type);

  return {
    service,
    cart,
    portfolio,
    availability,
    mail,
    eventTypes,
    state: () => state,
  };
}

describe('SettlementService', () => {
  it('creates one order, holding, event and email per accepted bid', async () => {
    const t = setup();
    const result = await t.service.settleAuction('a1', 'seller');

    expect(t.state().orders).toHaveLength(3);
    expect(t.portfolio.addHolding).toHaveBeenCalledTimes(3);
    expect(t.mail.sendAuctionSettledEmail).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({
      status: 'settled',
      totalSold: 6,
      clearingPrice: 8,
      notificationsPending: 0,
    });
    expect(
      t.eventTypes().filter((e) => e === 'auction.bid.settled'),
    ).toHaveLength(3);
    expect(t.eventTypes().filter((e) => e === 'auction.settled')).toHaveLength(
      1,
    );
  });

  it.each(['order', 'payment', 'portfolio'])(
    'resumes after a %s failure without duplicating work',
    async (stage) => {
      const t = setup();
      const target = {
        order: t.availability.decrementWithin,
        payment: t.cart.chargeOrder,
        portfolio: t.portfolio.addHolding,
      }[stage] as jest.Mock;
      target.mockImplementationOnce(async () => {
        throw new Error('boom');
      });

      await expect(t.service.settleAuction('a1', 'seller')).rejects.toThrow(
        'Settlement incomplete for bids: b0',
      );
      expect(t.state().auction.status).toBe('settling');
      expect(t.state().bids[1].settlementStatus).toBe('transferred');

      await t.service.settleAuction('a1', 'seller');

      expect(t.state().orders).toHaveLength(3);
      expect(t.state().auction.status).toBe('settled');
      // Only the failed step repeats.
      expect(target).toHaveBeenCalledTimes(4);
    },
  );

  it('retries only the notification that failed, then rejects', async () => {
    const t = setup();
    t.mail.sendAuctionSettledEmail.mockRejectedValueOnce(new Error('smtp'));

    const first = await t.service.settleAuction('a1', 'seller');
    expect(first.notificationsPending).toBe(1);

    const second = await t.service.settleAuction('a1', 'seller');
    expect(second.notificationsPending).toBe(0);
    expect(t.mail.sendAuctionSettledEmail).toHaveBeenCalledTimes(4);
    expect(t.cart.chargeOrder).toHaveBeenCalledTimes(3);
    await expect(t.service.settleAuction('a1', 'seller')).rejects.toThrow(
      'already settled',
    );
  });

  it('rejects a running auction', async () => {
    const t = setup();
    t.state().auction.status = 'active';
    t.state().auction.endTime = new Date(Date.now() + 60_000);
    await expect(t.service.settleAuction('a1', 'seller')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('rejects a caller that does not own the credit', async () => {
    const t = setup();
    const prisma = (t.service as any).prisma;
    prisma.auction.findUnique = async () => ({
      ...t.state().auction,
      credit: { companyId: 'owner' },
    });
    await expect(t.service.settleAuction('a1', 'intruder')).rejects.toThrow(
      ForbiddenException,
    );
    expect(t.cart.createDirectOrder).not.toHaveBeenCalled();
  });

  it('charges and emails once per bid under concurrent calls', async () => {
    const t = setup();
    await Promise.allSettled([
      t.service.settleAuction('a1', 'seller'),
      t.service.settleAuction('a1', 'seller'),
    ]);
    expect(t.cart.chargeOrder).toHaveBeenCalledTimes(3);
    expect(t.mail.sendAuctionSettledEmail).toHaveBeenCalledTimes(3);
  });

  it('refuses to settle a credit with no owner', async () => {
    const t = setup();
    (t.service as any).prisma.auction.findUnique = async () => ({
      ...t.state().auction,
      credit: { companyId: null },
    });
    await expect(t.service.settleAuction('a1', 'anyone')).rejects.toThrow(
      ForbiddenException,
    );
  });
});
