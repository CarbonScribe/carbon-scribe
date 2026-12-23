import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BatchTransferDto, MAX_BATCH_TRANSFER_SIZE } from './transfer.dto';

function buildTransfer(overrides: Record<string, unknown> = {}) {
  return {
    purchaseId: 'order-1',
    companyId: 'corp_1',
    projectId: 'proj_1',
    amount: 10,
    contractId: 'contract_1',
    fromAddress: 'GFROM',
    toAddress: 'GTO',
    ...overrides,
  };
}

describe('BatchTransferDto', () => {
  it('passes validation for a well-formed batch', async () => {
    const dto = plainToInstance(BatchTransferDto, { transfers: [buildTransfer()] });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('rejects an empty batch', async () => {
    const dto = plainToInstance(BatchTransferDto, { transfers: [] });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'transfers')).toBe(true);
  });

  it('rejects a batch over the max size', async () => {
    const transfers = Array.from({ length: MAX_BATCH_TRANSFER_SIZE + 1 }, (_, i) =>
      buildTransfer({ purchaseId: `order-${i}` }),
    );
    const dto = plainToInstance(BatchTransferDto, { transfers });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'transfers')).toBe(true);
  });

  it('rejects a batch containing a malformed item', async () => {
    const dto = plainToInstance(BatchTransferDto, {
      transfers: [buildTransfer(), buildTransfer({ amount: -5 })],
    });
    const errors = await validate(dto, { whitelist: true });
    expect(errors.some((e) => e.property === 'transfers')).toBe(true);

    const nested = errors.find((e) => e.property === 'transfers');
    expect(nested?.children?.some((child) => child.property === '1')).toBe(true);
  });
});
