import { AuctionClosureService } from './auction-closure.service';
import { PrismaService } from '../../shared/database/prisma.service';
import { RedisService } from '../../cache/redis.service';
import { ProducerService } from '../../event-bus/producer.service';

describe('AuctionClosureService', () => {
  let service: AuctionClosureService;
  let prisma: any;
  let redis: any;
  let producer: any;

  beforeEach(() => {
    prisma = {
      $transaction: jest.fn((callback) => callback(prisma)),
      $queryRaw: jest.fn(),
      auction: { updateMany: jest.fn() },
    };
    redis = {
      acquireLock: jest.fn().mockResolvedValue('lock-token'),
      releaseLock: jest.fn().mockResolvedValue(true),
      extendLock: jest.fn().mockResolvedValue(true),
    };
    producer = { publishInternal: jest.fn().mockResolvedValue(undefined) };
    service = new AuctionClosureService(
      prisma as PrismaService,
      redis as RedisService,
      producer as ProducerService,
    );
  });

  it('closes expired auctions and queues one ended event per auction', async () => {
    const now = new Date('2026-12-22T13:00:00.000Z');
    prisma.$queryRaw.mockResolvedValue([
      { id: 'expired-1' },
      { id: 'expired-2' },
    ]);
    prisma.auction.updateMany.mockResolvedValue({ count: 2 });

    await expect(service.runOnce(now)).resolves.toEqual({ closed: 2 });

    expect(prisma.auction.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['expired-1', 'expired-2'] },
        status: 'active',
        endTime: { lte: now },
      },
      data: { status: 'ended' },
    });
    expect(producer.publishInternal).toHaveBeenCalledTimes(2);
    expect(producer.publishInternal).toHaveBeenCalledWith(
      'auction.events',
      expect.objectContaining({
        type: 'auction.ended',
        timestamp: now.toISOString(),
        data: { auctionId: 'expired-1', status: 'ended' },
      }),
      undefined,
      { tx: prisma },
    );
  });

  it('leaves auctions that are not expired untouched', async () => {
    prisma.$queryRaw.mockResolvedValue([]);

    await expect(service.runOnce(new Date())).resolves.toEqual({ closed: 0 });

    expect(prisma.auction.updateMany).not.toHaveBeenCalled();
    expect(producer.publishInternal).not.toHaveBeenCalled();
  });

  it('skips the sweep when another instance holds the distributed lock', async () => {
    redis.acquireLock.mockResolvedValue(null);

    await expect(service.runOnce()).resolves.toEqual({ skipped: 'lock-held' });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
