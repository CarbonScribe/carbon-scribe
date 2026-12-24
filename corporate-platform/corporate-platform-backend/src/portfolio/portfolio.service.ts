import { Injectable } from '@nestjs/common';
import { PrismaService } from '../shared/database/prisma.service';
import { SummaryService } from './services/summary.service';
import { PerformanceService } from './services/performance.service';
import { CompositionService } from './services/composition.service';
import { TimelineService } from './services/timeline.service';
import { RiskService } from './services/risk.service';

@Injectable()
export class PortfolioService {
  constructor(
    private prisma: PrismaService,
    private summaryService: SummaryService,
    private performanceService: PerformanceService,
    private compositionService: CompositionService,
    private timelineService: TimelineService,
    private riskService: RiskService,
  ) {}

  async getPortfolioSummary(companyId: string) {
    return this.summaryService.getSummaryMetrics(companyId);
  }

  async getPortfolioPerformance(companyId: string) {
    return this.performanceService.getPerformanceMetrics(companyId);
  }

  async getPortfolioComposition(companyId: string) {
    return this.compositionService.getCompositionMetrics(companyId);
  }

  async getPortfolioTimeline(
    companyId: string,
    startDate?: Date,
    endDate?: Date,
  ) {
    return this.timelineService.getTimelineMetrics(
      companyId,
      startDate,
      endDate,
    );
  }

  async getPortfolioRisk(companyId: string) {
    return this.riskService.getRiskMetrics(companyId);
  }

  async getPortfolioHoldings(
    companyId: string,
    page: number = 1,
    pageSize: number = 20,
  ) {
    const portfolio = await this.prisma.portfolio.findUnique({
      where: { companyId },
    });

    if (!portfolio) {
      return {
        data: [],
        total: 0,
        page,
        pageSize,
      };
    }

    const skip = (page - 1) * pageSize;

    const [holdings, total] = await Promise.all([
      this.prisma.portfolioHolding.findMany({
        where: { portfolioId: portfolio.id },
        include: { credit: true },
        skip,
        take: pageSize,
        orderBy: { quantity: 'desc' },
      }),
      this.prisma.portfolioHolding.count({
        where: { portfolioId: portfolio.id },
      }),
    ]);

    return {
      data: holdings,
      total,
      page,
      pageSize,
      pages: Math.ceil(total / pageSize),
    };
  }

  /** Add acquired credits to a company's holdings in the caller's transaction. */
  async addHolding(
    tx: any,
    input: {
      companyId: string;
      creditId: string;
      quantity: number;
      price: number;
    },
  ) {
    const { companyId, creditId, quantity, price } = input;
    const portfolio = await tx.portfolio.upsert({
      where: { companyId },
      create: { companyId },
      update: {},
    });
    // Serialise the read-modify-write of the average purchase price.
    await tx.$queryRaw`SELECT "id" FROM "portfolios" WHERE "id" = ${portfolio.id} FOR UPDATE`;

    const key = {
      portfolioId_creditId: { portfolioId: portfolio.id, creditId },
    };
    const existing = await tx.portfolioHolding.findUnique({ where: key });
    const total = (existing?.quantity ?? 0) + quantity;
    const purchasePrice =
      ((existing?.quantity ?? 0) * (existing?.purchasePrice ?? 0) +
        quantity * price) /
      total;

    return tx.portfolioHolding.upsert({
      where: key,
      create: {
        portfolioId: portfolio.id,
        creditId,
        quantity,
        purchasePrice: price,
        purchaseDate: new Date(),
        currentValue: quantity * price,
      },
      update: {
        quantity: total,
        purchasePrice,
        currentValue: (existing?.currentValue ?? 0) + quantity * price,
      },
    });
  }

  async getPortfolioAnalytics(companyId: string) {
    const [summary, performance, composition, timeline, risk] =
      await Promise.all([
        this.getPortfolioSummary(companyId),
        this.getPortfolioPerformance(companyId),
        this.getPortfolioComposition(companyId),
        this.getPortfolioTimeline(companyId),
        this.getPortfolioRisk(companyId),
      ]);

    return {
      summary,
      performance,
      composition,
      timeline,
      risk,
      generatedAt: new Date(),
    };
  }
}
