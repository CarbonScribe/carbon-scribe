import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AuctionModule } from '../src/auction/auction.module';
import { ConfigModule } from '../src/config/config.module';
import { DatabaseModule } from '../src/shared/database/database.module';
import { PrismaService } from '../src/shared/database/prisma.service';
import { TenantContextStore } from '../src/multi-tenant/tenant-context.store';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../src/rbac/guards/permissions.guard';
import { IpWhitelistGuard } from '../src/security/guards/ip-whitelist.guard';
import { MailService } from '../src/mail/mail.service';
import { CartService } from '../src/cart/cart.service';
import { PortfolioService } from '../src/portfolio/portfolio.service';

// Point TEST_DATABASE_URL at a dedicated database with migrations applied.
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const describeWithDatabase = url ? describe : describe.skip;

describeWithDatabase('Auction settlement (e2e, PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: any;
  let seller: string;
  let sellerUser: string;
  const mail = { sendAuctionSettledEmail: jest.fn() };
  const run = `${Date.now()}`;

  beforeAll(async () => {
    const allow = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, DatabaseModule, AuctionModule],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(allow)
      .overrideGuard(PermissionsGuard)
      .useValue(allow)
      .overrideGuard(IpWhitelistGuard)
      .useValue(allow)
      .overrideProvider(MailService)
      .useValue(mail)
      .compile();

    app = moduleRef.createNestApplication();
    const tenants = app.get(TenantContextStore);
    // Same tenant scoping a real authenticated request gets.
    app.use((req: any, _res: any, next: () => void) => {
      const companyId = req.headers['x-company'];
      req.user = { sub: sellerUser, companyId };
      req.tenant = { companyId, userId: sellerUser };
      tenants.runWithContext(req.tenant, next);
    });
    await app.init();
    prisma = app.get(PrismaService);
    seller = (await prisma.company.create({ data: { name: `seller-${run}` } }))
      .id;
    sellerUser = (
      await prisma.user.create({
        data: {
          email: `seller-${run}@test.invalid`,
          password: 'x',
          firstName: 'S',
          lastName: 'U',
          companyId: seller,
        },
      })
    ).id;
  });

  afterAll(async () => {
    await app?.close();
  });

  async function seed(label: string) {
    const project = await prisma.project.create({
      data: { name: label, startDate: new Date(), companyId: seller },
    });
    const credit = await prisma.credit.create({
      data: {
        projectId: project.id,
        projectName: label,
        companyId: seller,
        availableAmount: 100,
        totalAmount: 100,
      },
    });
    const auction = await prisma.auction.create({
      data: {
        creditId: credit.id,
        quantity: 6,
        remaining: 0,
        startPrice: 20,
        currentPrice: 8,
        floorPrice: 5,
        priceDecrement: 1,
        decrementInterval: 1,
        startTime: new Date(Date.now() - 60_000),
        endTime: new Date(Date.now() + 60_000),
        lastPriceUpdate: new Date(),
        status: 'ended',
      },
    });
    const bidders: string[] = [];
    for (const i of [0, 1, 2]) {
      const company = await prisma.company.create({
        data: { name: `${label}-${i}-${run}` },
      });
      const user = await prisma.user.create({
        data: {
          email: `${label}-${i}-${run}@test.invalid`,
          password: 'x',
          firstName: 'T',
          lastName: 'U',
          companyId: company.id,
        },
      });
      await prisma.bid.create({
        data: {
          auctionId: auction.id,
          userId: user.id,
          companyId: company.id,
          quantity: i + 1,
          bidPrice: 10 - i,
          status: 'accepted',
        },
      });
      bidders.push(company.id);
    }
    return { auction, credit, bidders };
  }

  const settle = (id: string, company = seller) =>
    request(app.getHttpServer())
      .post(`/api/v1/auctions/${id}/settle`)
      .set('x-company', company);

  async function expectFullySettled(s: Awaited<ReturnType<typeof seed>>) {
    const orders = await prisma.order.findMany({
      where: { bid: { auctionId: s.auction.id } },
    });
    expect(orders).toHaveLength(3);
    expect(orders.every((o) => o.status === 'completed')).toBe(true);
    const holdings = await prisma.portfolioHolding.findMany({
      where: { creditId: s.credit.id },
    });
    expect(holdings.map((h) => h.quantity).sort()).toEqual([1, 2, 3]);
    const credit = await prisma.credit.findFirst({
      where: { id: s.credit.id },
    });
    expect(credit.availableAmount).toBe(94);
    const events = await prisma.outboxEvent.findMany();
    const mine = events.filter((e) => e.payload.correlationId === s.auction.id);
    expect(mine.map((e) => e.payload.type).sort()).toEqual([
      'auction.bid.settled',
      'auction.bid.settled',
      'auction.bid.settled',
      'auction.settled',
      'notification.sent',
      'notification.sent',
      'notification.sent',
    ]);
  }

  it('settles every bid across companies, then rejects a second run', async () => {
    const s = await seed('happy');
    const response = await settle(s.auction.id).expect(201);
    expect(response.body).toMatchObject({
      status: 'settled',
      totalSold: 6,
      clearingPrice: 8,
      notificationsPending: 0,
    });
    await expectFullySettled(s);
    await settle(s.auction.id).expect(400);
  });

  it('resumes after a partial failure without duplicating orders', async () => {
    const s = await seed('retry');
    const portfolio = app.get(PortfolioService, { strict: false });
    jest
      .spyOn(portfolio, 'addHolding')
      .mockRejectedValueOnce(new Error('portfolio down'));

    await settle(s.auction.id).expect(409);
    const stuck = await prisma.bid.findMany({
      where: { auctionId: s.auction.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(stuck.map((b) => b.settlementStatus)).toEqual([
      'paid',
      'transferred',
      'transferred',
    ]);

    await settle(s.auction.id).expect(201);
    await expectFullySettled(s);
  });

  it('does not double-settle under concurrent requests', async () => {
    const s = await seed('race');
    const cart = app.get(CartService, { strict: false });
    const charge = jest.spyOn(cart, 'chargeOrder');
    const responses = await Promise.all([
      settle(s.auction.id),
      settle(s.auction.id),
    ]);
    expect(responses.some((r) => r.status === 201)).toBe(true);
    const orders = await prisma.order.count({
      where: { bid: { auctionId: s.auction.id } },
    });
    expect(orders).toBe(3);
    expect(charge).toHaveBeenCalledTimes(3);
    const credit = await prisma.credit.findFirst({
      where: { id: s.credit.id },
    });
    expect(credit.availableAmount).toBe(94);
  });

  it('does not expose the cart routes', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/cart')
      .set('x-company', seller)
      .expect(404);
  });

  it('forbids a company that does not own the credit', async () => {
    const s = await seed('forbidden');
    await settle(s.auction.id, s.bidders[0]).expect(403);
    expect(
      await prisma.order.count({
        where: { bid: { auctionId: s.auction.id } },
      }),
    ).toBe(0);
  });
});
