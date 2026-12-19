import { BatchService } from './batch.service';

describe('BatchService', () => {
  let service: BatchService;
  let prisma: any;
  let validationService: any;
  let chainRecorder: any;

  beforeEach(() => {
    prisma = {
      batchRetirement: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      $transaction: jest.fn(),
      credit: { update: jest.fn() },
      retirement: { create: jest.fn() },
    };

    validationService = {
      validateRetirement: jest.fn(),
    };

    chainRecorder = {
      assertSimulationAllowed: jest.fn(),
      initialChainFields: jest
        .fn()
        .mockReturnValue({ chainStatus: 'simulated', isSimulated: true }),
      recordOutcome: jest.fn().mockResolvedValue(undefined),
    };

    service = new BatchService(prisma, validationService, chainRecorder);
  });

  it('handles partial failure during batch processing', async () => {
    prisma.batchRetirement.findUnique.mockResolvedValue({
      id: 'b1',
      name: 'Batch 1',
      companyId: 'c1',
      createdBy: 'u1',
      items: [
        { creditId: 'cr1', amount: 10, purpose: 'scope1' },
        { creditId: 'cr2', amount: 20, purpose: 'scope2' },
      ],
    });

    validationService.validateRetirement
      .mockResolvedValueOnce({ valid: true })
      .mockRejectedValueOnce(new Error('Insufficient credits'));

    prisma.$transaction.mockImplementation(async (fn: any) =>
      fn({
        credit: { update: jest.fn() },
        retirement: { create: jest.fn().mockResolvedValue({ id: 'ret-1' }) },
      }),
    );

    const result = await service.processBatch('b1');

    expect(result.totalItems).toBe(2);
    expect(result.completedItems).toBe(1);
    expect(result.failedItems).toBe(1);
    expect(result.retirementIds).toEqual(['ret-1']);
    expect(result.errors[0].error).toContain('Insufficient credits');
  });

  // #915
  it('refuses to process a batch when the chain recorder blocks simulated retirements', async () => {
    chainRecorder.assertSimulationAllowed.mockImplementation(() => {
      throw new Error('simulated retirements are not permitted');
    });

    await expect(service.processBatch('b1')).rejects.toThrow(
      'simulated retirements are not permitted',
    );
    expect(prisma.batchRetirement.findUnique).not.toHaveBeenCalled();
  });

  it('writes the chain recorder-provided fields onto each item, never a fabricated hash', async () => {
    prisma.batchRetirement.findUnique.mockResolvedValue({
      id: 'b1',
      name: 'Batch 1',
      companyId: 'c1',
      createdBy: 'u1',
      items: [{ creditId: 'cr1', amount: 10, purpose: 'scope1' }],
    });
    validationService.validateRetirement.mockResolvedValue({ valid: true });

    const createRetirement = jest.fn().mockResolvedValue({ id: 'ret-1' });
    prisma.$transaction.mockImplementation(async (fn: any) =>
      fn({
        credit: { update: jest.fn().mockResolvedValue({ pricePerTon: 8.5 }) },
        retirement: { create: createRetirement },
      }),
    );

    await service.processBatch('b1');

    expect(createRetirement).toHaveBeenCalledWith({
      data: expect.objectContaining({
        priceAtRetirement: 8.5,
        chainStatus: 'simulated',
        isSimulated: true,
      }),
    });
    expect(createRetirement.mock.calls[0][0].data.transactionHash).toBeUndefined();
    expect(chainRecorder.recordOutcome).toHaveBeenCalledWith({
      retirementId: 'ret-1',
      companyId: 'c1',
      userId: 'u1',
      creditId: 'cr1',
      amount: 10,
      purpose: 'scope1',
    });
  });

  it('marks the batch partially_failed (not completed) when some items fail', async () => {
    prisma.batchRetirement.findUnique.mockResolvedValue({
      id: 'b1',
      name: 'Batch 1',
      companyId: 'c1',
      createdBy: 'u1',
      items: [
        { creditId: 'cr1', amount: 10, purpose: 'scope1' },
        { creditId: 'cr2', amount: 20, purpose: 'scope2' },
      ],
    });

    validationService.validateRetirement
      .mockResolvedValueOnce({ valid: true })
      .mockRejectedValueOnce(new Error('Insufficient credits'));

    prisma.$transaction.mockImplementation(async (fn: any) =>
      fn({
        credit: { update: jest.fn() },
        retirement: { create: jest.fn().mockResolvedValue({ id: 'ret-1' }) },
      }),
    );

    await service.processBatch('b1');

    const finalUpdate = prisma.batchRetirement.update.mock.calls.at(-1)[0];
    expect(finalUpdate.data.status).toBe('partially_failed');
  });
});
