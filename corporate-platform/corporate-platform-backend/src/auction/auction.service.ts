import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../shared/database/prisma.service';
import { CreateAuctionDto } from './dto/create-auction.dto';
import { PlaceBidDto } from './dto/place-bid.dto';
import { DutchAuctionService } from './services/dutch-auction.service';
import { BidProcessorService } from './services/bid-processor.service';
import { SettlementService } from './services/settlement.service';

@Injectable()
export class AuctionService {
  private readonly logger = new Logger(AuctionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dutchAuctionService: DutchAuctionService,
    private readonly bidProcessorService: BidProcessorService,
    private readonly settlementService: SettlementService,
  ) {}

  async createAuction(dto: CreateAuctionDto) {
    const auction = await this.prisma.auction.create({
      data: {
        creditId: dto.creditId,
        quantity: dto.quantity,
        remaining: dto.quantity,
        startPrice: dto.startPrice,
        currentPrice: dto.startPrice,
        floorPrice: dto.floorPrice,
        priceDecrement: dto.priceDecrement,
        decrementInterval: dto.decrementInterval,
        startTime: new Date(dto.startTime),
        endTime: new Date(dto.endTime),
        lastPriceUpdate: new Date(),
        status: 'pending',
      },
    });

    this.logger.log(`Auction ${auction.id} created successfully`);
    return auction;
  }

  async getAuctions() {
    const now = new Date();
    const auctions = await this.prisma.auction.findMany({
      include: { credit: true },
      orderBy: { createdAt: 'desc' },
    });
    return auctions.map((auction) => this.withEffectiveStatus(auction, now));
  }

  async getAuctionById(id: string) {
    const auction = await this.prisma.auction.findUnique({
      where: { id },
      include: {
        credit: true,
        bids: { omit: { paymentId: true, settlementError: true } },
      },
    });

    if (!auction) {
      throw new NotFoundException(`Auction ${id} not found`);
    }

    const effectiveAuction = this.withEffectiveStatus(auction, new Date());
    // update current price for response dynamically without hitting DB to save writes
    const currentPrice =
      this.dutchAuctionService.calculateCurrentPrice(effectiveAuction);
    return { ...effectiveAuction, currentPrice };
  }

  async startAuction(id: string) {
    try {
      // Only a pending auction may start; never reopen one being settled.
      return await this.prisma.auction.update({
        where: { id, status: 'pending' },
        data: { status: 'active', startTime: new Date() },
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2025') {
        throw new BadRequestException('Only a pending auction can be started');
      }
      throw error;
    }
  }

  /**
   * Place a bid on an auction
   * Rate limiting is applied at the controller level via @RateLimit decorator
   */
  async placeBid(
    auctionId: string,
    userId: string,
    companyId: string,
    dto: PlaceBidDto,
  ) {
    return this.bidProcessorService.processBid(
      auctionId,
      userId,
      companyId,
      dto,
    );
  }

  async getAuctionBids(auctionId: string) {
    return this.prisma.bid.findMany({
      where: { auctionId },
      orderBy: { createdAt: 'desc' },
      include: { user: true },
      omit: { paymentId: true, settlementError: true },
    });
  }

  async settleAuction(auctionId: string, companyId: string) {
    return this.settlementService.settleAuction(auctionId, companyId);
  }

  private withEffectiveStatus<T extends { status: string; endTime: Date }>(
    auction: T,
    now: Date,
  ): T {
    if (auction.status === 'active' && auction.endTime <= now) {
      return { ...auction, status: 'ended' };
    }
    return auction;
  }
}
