import { SettlementService } from './settlement.service';

describe('SettlementService', () => {
  it('settles an ended auction with unsold credits', async () => {
    const tx = {
      auction: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'a1',
          status: 'ended',
          creditId: 'c1',
          quantity: 10,
          remaining: 4,
          bids: [{ userId: 'u1', bidPrice: 100 }],
        }),
        update: jest.fn().mockResolvedValue({ id: 'a1', status: 'settled' }),
      },
      credit: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'c1',
          availableAmount: 20,
        }),
        update: jest.fn().mockResolvedValue(undefined),
      },
    };
    const prisma = {
      $transaction: jest.fn((callback) => callback(tx)),
    };
    const service = new SettlementService(prisma as any);

    await expect(service.settleAuction('a1')).resolves.toEqual({
      id: 'a1',
      status: 'settled',
    });

    expect(tx.credit.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { availableAmount: 14 },
    });
  });
});
