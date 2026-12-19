import { describe, it, expect } from 'vitest'
import {
  parseBatchCsv,
  buildBatchCsvTemplate,
  buildFailedItemsCsv,
  buildBatchItemRows,
} from './batchCsv'
import type { BatchRetirementItem, BatchItemRow } from '@/types/retirement-batch'

describe('parseBatchCsv', () => {
  it('parses valid rows into items', () => {
    const csv = 'creditId,amount,purpose,purposeDetails\ncredit-1,100,scope1,office\ncredit-2,50,corporate,';
    const result = parseBatchCsv(csv)

    expect(result.hasErrors).toBe(false)
    expect(result.validItems).toEqual<BatchRetirementItem[]>([
      { creditId: 'credit-1', amount: 100, purpose: 'scope1', purposeDetails: 'office' },
      { creditId: 'credit-2', amount: 50, purpose: 'corporate' },
    ])
  });

  it('flags a missing creditId', () => {
    const csv = 'creditId,amount,purpose\n,100,scope1';
    const result = parseBatchCsv(csv)

    expect(result.hasErrors).toBe(true)
    expect(result.rows[0].error).toMatch(/creditId/i)
    expect(result.validItems).toHaveLength(0)
  });

  it('flags a non-integer or sub-1 amount', () => {
    const csv = 'creditId,amount,purpose\ncredit-1,0,scope1\ncredit-2,3.5,scope1';
    const result = parseBatchCsv(csv)

    expect(result.rows[0].error).toMatch(/amount/i)
    expect(result.rows[1].error).toMatch(/amount/i)
  });

  it('flags an invalid purpose', () => {
    const csv = 'creditId,amount,purpose\ncredit-1,100,not-a-purpose';
    const result = parseBatchCsv(csv)

    expect(result.rows[0].error).toMatch(/purpose/i)
  });

  it('flags a malformed header', () => {
    const csv = 'foo,bar\n1,2';
    const result = parseBatchCsv(csv)

    expect(result.hasErrors).toBe(true)
    expect(result.rows).toHaveLength(0)
  });

  it('flags an empty file', () => {
    expect(parseBatchCsv('').hasErrors).toBe(true)
  });
});

describe('buildBatchCsvTemplate', () => {
  it('produces a header with the expected columns', () => {
    expect(buildBatchCsvTemplate()).toMatch(/^creditId,amount,purpose,purposeDetails/)
  });
});

describe('buildBatchItemRows', () => {
  const items: BatchRetirementItem[] = [
    { creditId: 'c1', amount: 10, purpose: 'scope1' },
    { creditId: 'c2', amount: 20, purpose: 'scope2' },
    { creditId: 'c3', amount: 30, purpose: 'scope3' },
  ]

  it('zips items against errorLog and retirementIds by position, not index parity', () => {
    const rows = buildBatchItemRows(
      items,
      [{ index: 1, error: 'insufficient balance' }],
      ['ret-1', 'ret-3'],
    )

    expect(rows[0]).toMatchObject({ index: 0, status: 'success', retirementId: 'ret-1' })
    expect(rows[1]).toMatchObject({ index: 1, status: 'failed', error: 'insufficient balance' })
    expect(rows[2]).toMatchObject({ index: 2, status: 'success', retirementId: 'ret-3' })
  });

  it('marks every item successful when there is no errorLog', () => {
    const rows = buildBatchItemRows(items, null, ['ret-1', 'ret-2', 'ret-3'])
    expect(rows.every((r) => r.status === 'success')).toBe(true)
  });
});

describe('buildFailedItemsCsv', () => {
  it('includes only failed rows with their error message', () => {
    const rows: BatchItemRow[] = [
      { creditId: 'c1', amount: 10, purpose: 'scope1', index: 0, status: 'success', retirementId: 'ret-1' },
      { creditId: 'c2', amount: 20, purpose: 'scope2', index: 1, status: 'failed', error: 'insufficient balance' },
    ]

    const csv = buildFailedItemsCsv(rows)
    expect(csv).toContain('creditId,amount,purpose,purposeDetails,error')
    expect(csv).toContain('c2,20,scope2,,insufficient balance')
    expect(csv).not.toContain('c1,10')
  });
});
