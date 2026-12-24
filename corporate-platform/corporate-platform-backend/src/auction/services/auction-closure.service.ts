import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../shared/database/prisma.service';
import { RedisService } from '../../cache/redis.service';
import { ProducerService } from '../../event-bus/producer.service';
import { Event } from '../../event-bus/interfaces/event.interface';

export const AUCTION_CLOSURE_LOCK_KEY = 'auction:closure';
export const DEFAULT_AUCTION_CLOSURE_INTERVAL_MS = 30_000;
export const DEFAULT_AUCTION_CLOSURE_LOCK_TTL_MS = 60_000;
const AUCTION_EVENTS_TOPIC = 'auction.events';

@Injectable()
export class AuctionClosureService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuctionClosureService.name);
  private intervalRef?: NodeJS.Timeout;
  private isRunning = false;

  private readonly intervalMs = this.getPositiveEnvNumber(
    'AUCTION_CLOSURE_INTERVAL_MS',
    DEFAULT_AUCTION_CLOSURE_INTERVAL_MS,
  );
  private readonly lockTtlMs = this.getPositiveEnvNumber(
    'AUCTION_CLOSURE_LOCK_TTL_MS',
    DEFAULT_AUCTION_CLOSURE_LOCK_TTL_MS,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly producerService: ProducerService,
  ) {}

  onModuleInit() {
    this.intervalRef = setInterval(() => {
      this.runOnce().catch((error: Error) => {
        this.logger.error(`Auction closure sweep failed: ${error.message}`);
      });
    }, this.intervalMs);
  }

  onModuleDestroy() {
    if (this.intervalRef) {
      clearInterval(this.intervalRef);
    }
  }

  async runOnce(now?: Date) {
    if (this.isRunning) {
      return { skipped: 'already-running' as const };
    }
    this.isRunning = true;

    let token: string | null = null;
    let renewRef: NodeJS.Timeout | undefined;
    try {
      token = await this.redisService.acquireLock(
        AUCTION_CLOSURE_LOCK_KEY,
        this.lockTtlMs,
      );
      if (token === null) {
        return { skipped: 'lock-held' as const };
      }
      renewRef = this.startLockRenewal(token);
      const sweepTime = now ?? new Date();

      const closed = await this.prisma.$transaction(async (tx) => {
        const expiredAuctions = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "Auction"
          WHERE "status" = 'active' AND "endTime" <= ${sweepTime}
          ORDER BY "endTime"
          LIMIT 100
          FOR UPDATE SKIP LOCKED
        `;

        if (expiredAuctions.length === 0) {
          return 0;
        }

        const ids = expiredAuctions.map(({ id }) => id);
        const result = await tx.auction.updateMany({
          where: {
            id: { in: ids },
            status: 'active',
            endTime: { lte: sweepTime },
          },
          data: { status: 'ended' },
        });

        if (result.count !== ids.length) {
          throw new Error(
            `Expected to close ${ids.length} expired auctions, but closed ${result.count}`,
          );
        }

        for (const { id } of expiredAuctions) {
          const eventId = randomUUID();
          const event: Event<{ auctionId: string; status: 'ended' }> = {
            id: eventId,
            type: 'auction.ended',
            source: 'corporate-platform-backend',
            timestamp: sweepTime.toISOString(),
            correlationId: eventId,
            data: { auctionId: id, status: 'ended' },
            version: '1.0.0',
          };

          await this.producerService.publishInternal(
            AUCTION_EVENTS_TOPIC,
            event,
            undefined,
            { tx },
          );
        }

        return ids.length;
      });

      return { closed };
    } finally {
      if (renewRef) {
        clearInterval(renewRef);
      }
      if (token) {
        await this.redisService
          .releaseLock(AUCTION_CLOSURE_LOCK_KEY, token)
          .catch((error: Error) => {
            this.logger.warn(
              `Failed to release auction closure lock: ${error.message}`,
            );
          });
      }
      this.isRunning = false;
    }
  }

  private getPositiveEnvNumber(name: string, fallback: number): number {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  private startLockRenewal(token: string): NodeJS.Timeout {
    const ref = setInterval(
      () => {
        this.redisService
          .extendLock(AUCTION_CLOSURE_LOCK_KEY, token, this.lockTtlMs)
          .then((extended) => {
            if (!extended) {
              this.logger.warn('Lost auction closure lock during sweep');
            }
          })
          .catch((error: Error) => {
            this.logger.warn(
              `Failed to renew auction closure lock: ${error.message}`,
            );
          });
      },
      Math.max(1000, Math.floor(this.lockTtlMs / 3)),
    );
    ref.unref?.();
    return ref;
  }
}
