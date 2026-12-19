import { Test, TestingModule } from '@nestjs/testing';
import { CertificateService } from './certificate.service';
import { RetirementTrackerService } from '../../stellar/soroban/contracts/retirement-tracker.service';
import { StellarExplorerService } from '../../stellar/explorer/stellar-explorer.service';
import { CertificateData } from '../interfaces/certificate.interface';

const textCalls: string[] = [];

// Mock PDFDocument so no actual PDF is streamed in tests (mirrors
// order/services/invoice.service.spec.ts's existing pattern).
jest.mock('pdfkit', () => {
  return jest.fn().mockImplementation(() => ({
    pipe: jest.fn(),
    end: jest.fn(),
    fillColor: jest.fn().mockReturnThis(),
    fontSize: jest.fn().mockReturnThis(),
    font: jest.fn().mockReturnThis(),
    text: jest.fn().mockImplementation(function (this: unknown, value: string) {
      textCalls.push(value);
      return this;
    }),
    moveDown: jest.fn().mockReturnThis(),
    moveTo: jest.fn().mockReturnThis(),
    lineTo: jest.fn().mockReturnThis(),
    strokeColor: jest.fn().mockReturnThis(),
    lineWidth: jest.fn().mockReturnThis(),
    stroke: jest.fn().mockReturnThis(),
    y: 100,
  }));
});

describe('CertificateService', () => {
  let service: CertificateService;

  const mockRetirementTrackerService = {
    getRetirementRecord: jest.fn().mockResolvedValue(null),
    getContractId: jest.fn().mockReturnValue('CABC'),
  };

  const mockExplorerService = {
    txUrl: jest.fn(),
  };

  const mockRes = {
    setHeader: jest.fn(),
  } as any;

  const baseData: CertificateData = {
    certificateNumber: 'RET-2026-000001',
    companyName: 'Acme Corp',
    retirementDate: new Date('2026-01-15'),
    creditProject: 'Solar Farm Kenya',
    creditAmount: 100,
    creditPurpose: 'scope1',
    pdfUrl: '/api/v1/retirements/1/certificate',
  };

  beforeEach(async () => {
    textCalls.length = 0;
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CertificateService,
        {
          provide: RetirementTrackerService,
          useValue: mockRetirementTrackerService,
        },
        { provide: StellarExplorerService, useValue: mockExplorerService },
      ],
    }).compile();

    service = module.get(CertificateService);
  });

  it('derives the explorer link from StellarExplorerService rather than a hardcoded base', async () => {
    mockExplorerService.txUrl.mockReturnValue(
      'https://stellar.expert/explorer/testnet/tx/realhash123',
    );

    await service.generateCertificate(
      { ...baseData, transactionHash: 'realhash123' },
      mockRes,
    );

    expect(mockExplorerService.txUrl).toHaveBeenCalledWith('realhash123');
    expect(textCalls.some((t) => t.includes('realhash123'))).toBe(true);
    expect(
      textCalls.some((t) =>
        t.includes('https://stellar.expert/explorer/testnet/tx/realhash123'),
      ),
    ).toBe(true);
  });

  it('omits the explorer link line when there is no real transaction hash', async () => {
    mockExplorerService.txUrl.mockReturnValue(null);

    await service.generateCertificate(
      { ...baseData, transactionHash: undefined },
      mockRes,
    );

    expect(textCalls.some((t) => t.includes('Stellar Explorer'))).toBe(false);
  });

  it('watermarks a simulated retirement', async () => {
    mockExplorerService.txUrl.mockReturnValue(null);

    await service.generateCertificate(
      { ...baseData, isSimulated: true },
      mockRes,
    );

    expect(
      textCalls.some((t) => t.includes('SIMULATED RETIREMENT')),
    ).toBe(true);
  });

  it('does not watermark a confirmed retirement', async () => {
    mockExplorerService.txUrl.mockReturnValue(
      'https://stellar.expert/explorer/public/tx/abc',
    );

    await service.generateCertificate(
      { ...baseData, transactionHash: 'abc', isSimulated: false },
      mockRes,
    );

    expect(
      textCalls.some((t) => t.includes('SIMULATED RETIREMENT')),
    ).toBe(false);
  });
});
