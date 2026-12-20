import { describe, it, expect } from 'vitest'
import {
  MAX_BATCH_SIZE,
  parseBatchTransferCsv,
  parseJsonWithFriendlyError,
  validateBatchTransferItems,
  validateBatchTransferJson,
} from './batchTransferValidation'
import { encodeStellarAddress } from './address'

const account1 = encodeStellarAddress('account', new Uint8Array(32).fill(1))
const account2 = encodeStellarAddress('account', new Uint8Array(32).fill(2))
const contract1 = encodeStellarAddress('contract', new Uint8Array(32).fill(3))

function validItem(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    purchaseId: 'order-1',
    companyId: 'corp_1',
    projectId: 'proj_1',
    amount: 10,
    contractId: contract1,
    fromAddress: account1,
    toAddress: account2,
    ...overrides,
  }
}

describe('parseJsonWithFriendlyError', () => {
  it('parses valid JSON', () => {
    const result = parseJsonWithFriendlyError('[1,2,3]')
    expect(result.success).toBe(true)
    expect(result.value).toEqual([1, 2, 3])
  });

  it('turns a SyntaxError into a message with line and column', () => {
    const result = parseJsonWithFriendlyError('[\n  {"a": 1,}\n]')
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/line \d+, column \d+/i)
  });
});

describe('validateBatchTransferItems', () => {
  it('accepts a batch of valid items', () => {
    const result = validateBatchTransferItems([validItem(), validItem({ purchaseId: 'order-2' })])
    expect(result.success).toBe(true)
    expect(result.items).toHaveLength(2)
    expect(result.rowErrors).toHaveLength(0)
  });

  it('flags an invalid item (bad address) without rejecting valid rows by index', () => {
    const result = validateBatchTransferItems([validItem(), validItem({ fromAddress: 'not-a-real-address' })])
    expect(result.success).toBe(false)
    expect(result.rowErrors).toEqual([{ index: 1, message: expect.stringContaining('Invalid Stellar address') }])
  });

  it('rejects a batch over the size limit with guidance, before per-item validation', () => {
    const items = Array.from({ length: MAX_BATCH_SIZE + 1 }, (_, i) => validItem({ purchaseId: `order-${i}` }))
    const result = validateBatchTransferItems(items)
    expect(result.success).toBe(false)
    expect(result.sizeError).toMatch(new RegExp(`exceeds the limit of ${MAX_BATCH_SIZE}`))
  });

  it('rejects non-array input', () => {
    const result = validateBatchTransferItems({ not: 'an array' })
    expect(result.success).toBe(false)
    expect(result.rowErrors[0].message).toMatch(/must be a json array/i)
  });

  it('rejects a non-positive amount', () => {
    const result = validateBatchTransferItems([validItem({ amount: 0 })])
    expect(result.rowErrors[0].message).toMatch(/greater than zero/i)
  });
});

describe('validateBatchTransferJson', () => {
  it('submits a valid batch end to end', () => {
    const result = validateBatchTransferJson(JSON.stringify([validItem()]))
    expect(result.success).toBe(true)
    expect(result.items).toHaveLength(1)
  });

  it('surfaces a friendly error for invalid JSON instead of a raw SyntaxError', () => {
    const result = validateBatchTransferJson('[{bad json}]')
    expect(result.success).toBe(false)
    expect(result.rowErrors[0].message).not.toMatch(/^Unexpected token/)
  });
});

describe('parseBatchTransferCsv', () => {
  it('parses a valid CSV batch', () => {
    const csv = [
      'purchaseId,companyId,projectId,amount,contractId,fromAddress,toAddress',
      `order-1,corp_1,proj_1,10,${contract1},${account1},${account2}`,
    ].join('\n')
    const result = parseBatchTransferCsv(csv)
    expect(result.success).toBe(true)
    expect(result.items).toEqual([validItem()])
  });

  it('rejects a CSV missing required columns', () => {
    const result = parseBatchTransferCsv('purchaseId,amount\norder-1,10')
    expect(result.success).toBe(false)
    expect(result.rowErrors[0].message).toMatch(/missing required columns/i)
  });
});
