import { Module } from '@nestjs/common';
import { AuctionController } from './auction.controller';
import { AuctionService } from './auction.service';
import { DutchAuctionService } from './services/dutch-auction.service';
import { BidProcessorService } from './services/bid-processor.service';
import { SettlementService } from './services/settlement.service';
import { CartCoreModule } from '../cart/cart-core.module';
import { PortfolioModule } from '../portfolio/portfolio.module';
import { EventBusModule } from '../event-bus/event-bus.module';
import { CreditModule } from '../credit/credit.module';
import { MailModule } from '../mail/mail.module';
import { TenantModule } from '../multi-tenant/tenant.module';
import { SecurityModule } from '../security/security.module';

@Module({
  imports: [
    SecurityModule,
    CartCoreModule,
    PortfolioModule,
    EventBusModule,
    CreditModule,
    MailModule,
    TenantModule,
  ],
  controllers: [AuctionController],
  providers: [
    AuctionService,
    DutchAuctionService,
    BidProcessorService,
    SettlementService,
  ],
  exports: [AuctionService],
})
export class AuctionModule {}
