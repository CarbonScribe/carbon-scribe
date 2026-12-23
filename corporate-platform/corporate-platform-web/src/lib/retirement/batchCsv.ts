import type { BatchItemRow, BatchRetirementItem } from '@/types/retirement-batch'
import type { RetirementPurpose } from '@/types/retirement-scheduling'

const VALID_PURPOSES: RetirementPurpose[] = [
  'scope1',
  'scope2',
  'scope3',
  'corporate',
  'events',
  'product',
]

export interface ParsedBatchRow {
  line: number
  creditId: string
  amount: number
  purpose: string
  purposeDetails?: string
  error?: string
}

export interface ParsedBatchCsv {
  rows: ParsedBatchRow[]
  validItems: BatchRetirementItem[]
  hasErrors: boolean
}

/** Client-side CSV preview/validation, mirroring the backend's `BatchService.parseCsv` header contract. */
export function parseBatchCsv(csvContent: string): ParsedBatchCsv {
  const lines = csvContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  if (!lines.length) {
    return { rows: [], validItems: [], hasErrors: true }
  }

  const header = lines[0].split(',').map((c) => c.trim().toLowerCase())
  const creditIdIndex = header.indexOf('creditid')
  const amountIndex = header.indexOf('amount')
  const purposeIndex = header.indexOf('purpose')
  const purposeDetailsIndex = header.indexOf('purposedetails')

  if (creditIdIndex < 0 || amountIndex < 0 || purposeIndex < 0) {
    return { rows: [], validItems: [], hasErrors: true }
  }

  const rows: ParsedBatchRow[] = []
  const validItems: BatchRetirementItem[] = []

  lines.slice(1).forEach((line, idx) => {
    const cells = line.split(',').map((c) => c.trim())
    const creditId = cells[creditIdIndex] ?? ''
    const amount = Number(cells[amountIndex])
    const purpose = cells[purposeIndex] ?? ''
    const purposeDetails = purposeDetailsIndex >= 0 ? cells[purposeDetailsIndex] : undefined

    let error: string | undefined
    if (!creditId) {
      error = 'Missing creditId'
    } else if (!Number.isInteger(amount) || amount < 1) {
      error = 'Amount must be a whole number of at least 1'
    } else if (!VALID_PURPOSES.includes(purpose as RetirementPurpose)) {
      error = `Purpose must be one of: ${VALID_PURPOSES.join(', ')}`
    }

    rows.push({ line: idx + 2, creditId, amount, purpose, purposeDetails, error })

    if (!error) {
      validItems.push({
        creditId,
        amount,
        purpose: purpose as RetirementPurpose,
        ...(purposeDetails ? { purposeDetails } : {}),
      })
    }
  })

  return { rows, validItems, hasErrors: rows.some((r) => r.error) }
}

export function buildBatchCsvTemplate(): string {
  return [
    'creditId,amount,purpose,purposeDetails',
    'CREDIT_ID_HERE,100,scope1,',
  ].join('\n')
}

function escapeCsvCell(value: string): string {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

/** Builds a downloadable CSV of only the failed rows, ready to correct and resubmit. */
export function buildFailedItemsCsv(items: BatchItemRow[]): string {
  const header = 'creditId,amount,purpose,purposeDetails,error'
  const lines = items
    .filter((item) => item.status === 'failed')
    .map((item) =>
      [
        escapeCsvCell(item.creditId),
        String(item.amount),
        escapeCsvCell(item.purpose),
        escapeCsvCell(item.purposeDetails ?? ''),
        escapeCsvCell(item.error ?? ''),
      ].join(','),
    )
  return [header, ...lines].join('\n')
}

/** Reconstructs a per-item outcome table by zipping submitted items against error/retirement outcomes. */
export function buildBatchItemRows(
  items: BatchRetirementItem[],
  errorLog: { index: number; error: string }[] | null | undefined,
  retirementIds: string[],
): BatchItemRow[] {
  const failuresByIndex = new Map((errorLog ?? []).map((e) => [e.index, e]))
  let successIdx = 0

  return items.map((item, index) => {
    const failure = failuresByIndex.get(index)
    if (failure) {
      return { ...item, index, status: 'failed', error: failure.error }
    }
    const retirementId = retirementIds[successIdx]
    successIdx += 1
    return { ...item, index, status: 'success', retirementId }
  })
}
