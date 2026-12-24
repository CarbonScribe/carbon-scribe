import { Module } from '@nestjs/common';
import { AuctionController } from './auction.controller';
import { AuctionService } from './auction.service';
import { DutchAuctionService } from './services/dutch-auction.service';
import { BidProcessorService } from './services/bid-processor.service';
import { SettlementService } from './services/settlement.service';
import { AuctionClosureService } from './services/auction-closure.service';
import { PrismaService } from '../shared/database/prisma.service';
import { SecurityModule } from '../security/security.module';
import { CacheModule } from '../cache/cache.module';
import { EventBusModule } from '../event-bus/event-bus.module';

@Module({
  imports: [SecurityModule, CacheModule, EventBusModule],
  controllers: [AuctionController],
  providers: [
    AuctionService,
    DutchAuctionService,
    BidProcessorService,
    SettlementService,
    AuctionClosureService,
    PrismaService, // Should ideally be exported by a SharedModule
  ],
  exports: [AuctionService],
})
export class AuctionModule {}
