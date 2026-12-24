import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { StellarController } from '../src/stellar/stellar.controller';
import { TransferService } from '../src/stellar/transfer.service';
import { MAX_BATCH_TRANSFER_SIZE as MAX_BATCH_TRANSFERS } from '../src/stellar/dto/transfer.dto';
import { SorobanService } from '../src/stellar/soroban/soroban.service';
import { CarbonAssetService } from '../src/stellar/soroban/contracts/carbon-asset.service';
import { RetirementTrackerService } from '../src/stellar/soroban/contracts/retirement-tracker.service';
import { RetirementVerificationService } from '../src/stellar/soroban/verification/retirement-verification.service';
import { TransactionHistoryService } from '../src/stellar/soroban/history/transaction-history.service';
import { EventListenerService } from '../src/stellar/soroban/history/event-listener.service';

const validTransfer = {
  purchaseId: 'purchase-1',
  companyId: 'company-1',
  projectId: 'project-1',
  amount: 10,
  contractId: 'contract-1',
  fromAddress: 'GB_FROM',
  toAddress: 'GB_TO',
};

describe('Stellar batch transfers (e2e)', () => {
  let app: INestApplication;
  const transferService = {
    batchTransfer: jest.fn(),
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [StellarController],
      providers: [
        { provide: TransferService, useValue: transferService },
        { provide: SorobanService, useValue: {} },
        { provide: CarbonAssetService, useValue: {} },
        { provide: RetirementTrackerService, useValue: {} },
        { provide: RetirementVerificationService, useValue: {} },
        { provide: TransactionHistoryService, useValue: {} },
        { provide: EventListenerService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    transferService.batchTransfer.mockReset();
    transferService.batchTransfer.mockResolvedValue([{ id: 'transfer-1' }]);
  });

  const postBatch = (transfers: unknown[]) =>
    request(app.getHttpServer())
      .post('/api/v1/stellar/transfers/batch')
      .send({ transfers });

  it('rejects an invalid nested transfer', async () => {
    await postBatch([{ ...validTransfer, amount: 0 }]).expect(400);
    expect(transferService.batchTransfer).not.toHaveBeenCalled();
  });

  it('rejects an empty batch', async () => {
    await postBatch([]).expect(400);
    expect(transferService.batchTransfer).not.toHaveBeenCalled();
  });

  it('rejects non-whitelisted fields on transfer items', async () => {
    await postBatch([{ ...validTransfer, unexpected: true }]).expect(400);
    expect(transferService.batchTransfer).not.toHaveBeenCalled();
  });

  it('rejects a batch larger than the configured maximum', async () => {
    const transfers = Array.from(
      { length: MAX_BATCH_TRANSFERS + 1 },
      (_, index) => ({ ...validTransfer, purchaseId: `purchase-${index}` }),
    );

    await postBatch(transfers).expect(400);
    expect(transferService.batchTransfer).not.toHaveBeenCalled();
  });

  it('accepts a valid batch and passes its items to the service', async () => {
    await postBatch([validTransfer])
      .expect(201)
      .expect([{ id: 'transfer-1' }]);

    expect(transferService.batchTransfer).toHaveBeenCalledWith([validTransfer]);
  });
});
