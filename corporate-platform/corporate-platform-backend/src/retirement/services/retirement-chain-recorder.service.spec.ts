import { Test, TestingModule } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { RetirementChainRecorderService } from './retirement-chain-recorder.service';
import { RetirementService } from '../retirement.service';
import { PrismaService } from '../../shared/database/prisma.service';
import { SIGNING_PROVIDER_CONTRACT } from '../../stellar/signing/signing-provider.interface';

describe('RetirementChainRecorderService', () => {
  let service: RetirementChainRecorderService;

  const mockSigningProvider = { isLive: jest.fn() };
  const mockRetirementService = {
    retireCredits: jest.fn(),
    getRetirementStatus: jest.fn(),
  };
  const mockPrisma = {
    retirement: { update: jest.fn() },
  };

  const originalEnv = { ...process.env };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrisma.retirement.update.mockResolvedValue(undefined);
    process.env = { ...originalEnv };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RetirementChainRecorderService,
        { provide: SIGNING_PROVIDER_CONTRACT, useValue: mockSigningProvider },
        { provide: RetirementService, useValue: mockRetirementService },
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get(RetirementChainRecorderService);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('assertSimulationAllowed', () => {
    it('allows a simulated retirement outside production', () => {
      mockSigningProvider.isLive.mockReturnValue(false);
      process.env.NODE_ENV = 'development';
      expect(() => service.assertSimulationAllowed()).not.toThrow();
    });

    it('allows a simulated retirement in production when explicitly opted in', () => {
      mockSigningProvider.isLive.mockReturnValue(false);
      process.env.NODE_ENV = 'production';
      process.env.ALLOW_SIMULATED_RETIREMENTS = 'true';
      expect(() => service.assertSimulationAllowed()).not.toThrow();
    });

    it('refuses a simulated retirement in production by default', () => {
      mockSigningProvider.isLive.mockReturnValue(false);
      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_SIMULATED_RETIREMENTS;
      expect(() => service.assertSimulationAllowed()).toThrow(
        ServiceUnavailableException,
      );
    });

    it('never throws when the signing provider is live', () => {
      mockSigningProvider.isLive.mockReturnValue(true);
      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_SIMULATED_RETIREMENTS;
      expect(() => service.assertSimulationAllowed()).not.toThrow();
    });
  });

  describe('initialChainFields', () => {
    it('marks simulated when the signing provider is not live', () => {
      mockSigningProvider.isLive.mockReturnValue(false);
      expect(service.initialChainFields()).toEqual({
        chainStatus: 'simulated',
        isSimulated: true,
      });
    });

    it('marks pending when the signing provider is live', () => {
      mockSigningProvider.isLive.mockReturnValue(true);
      expect(service.initialChainFields()).toEqual({
        chainStatus: 'pending',
        isSimulated: false,
      });
    });
  });

  describe('recordOutcome', () => {
    const params = {
      retirementId: 'ret-1',
      companyId: 'company-1',
      userId: 'user-1',
      creditId: 'credit-1',
      amount: 10,
      purpose: 'scope1',
    };

    it('does nothing when the signing provider is not live', async () => {
      mockSigningProvider.isLive.mockReturnValue(false);
      await service.recordOutcome(params);
      expect(mockRetirementService.retireCredits).not.toHaveBeenCalled();
      expect(mockPrisma.retirement.update).not.toHaveBeenCalled();
    });

    it('marks confirmed and sets verifiedAt when the chain call confirms', async () => {
      mockSigningProvider.isLive.mockReturnValue(true);
      mockRetirementService.retireCredits.mockResolvedValue({
        transactionHash: 'realhash',
        workflowId: 'retirement-ret-1',
      });
      const confirmedAt = new Date('2026-01-01');
      mockRetirementService.getRetirementStatus.mockResolvedValue({
        found: true,
        status: 'CONFIRMED',
        confirmedAt,
        workflowId: 'retirement-ret-1',
      });

      await service.recordOutcome(params);

      expect(mockRetirementService.retireCredits).toHaveBeenCalledWith(
        'company-1',
        'user-1',
        'credit-1',
        10,
        'scope1',
        'ret-1',
      );
      expect(mockPrisma.retirement.update).toHaveBeenCalledWith({
        where: { id: 'ret-1' },
        data: {
          transactionHash: 'realhash',
          chainStatus: 'confirmed',
          verifiedAt: confirmedAt,
        },
      });
    });

    it('marks pending with a null verifiedAt when the chain call has not confirmed yet', async () => {
      mockSigningProvider.isLive.mockReturnValue(true);
      mockRetirementService.retireCredits.mockResolvedValue({
        transactionHash: 'realhash',
        workflowId: 'retirement-ret-1',
      });
      mockRetirementService.getRetirementStatus.mockResolvedValue({
        found: true,
        status: 'PENDING',
        workflowId: 'retirement-ret-1',
      });

      await service.recordOutcome(params);

      expect(mockPrisma.retirement.update).toHaveBeenCalledWith({
        where: { id: 'ret-1' },
        data: {
          transactionHash: 'realhash',
          chainStatus: 'pending',
          verifiedAt: null,
        },
      });
    });

    it('marks failed without throwing when the chain call itself throws', async () => {
      mockSigningProvider.isLive.mockReturnValue(true);
      mockRetirementService.retireCredits.mockRejectedValue(
        new Error('RPC unavailable'),
      );

      await expect(service.recordOutcome(params)).resolves.toBeUndefined();

      expect(mockPrisma.retirement.update).toHaveBeenCalledWith({
        where: { id: 'ret-1' },
        data: { chainStatus: 'failed' },
      });
    });
  });
});
