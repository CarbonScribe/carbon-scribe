import { z } from 'zod'
import { isValidStellarAddress } from './address'
import type { InitiateTransferRequest } from '@/types/stellar'

export const MAX_BATCH_SIZE = 100

export const transferItemSchema = z.object({
  purchaseId: z.string().min(1, 'Purchase ID is required'),
  companyId: z.string().min(1, 'Company ID is required'),
  projectId: z.string().min(1, 'Project ID is required'),
  amount: z
    .number({ error: 'Amount must be a number' })
    .positive('Amount must be greater than zero'),
  contractId: z
    .string()
    .min(1, 'Contract ID is required')
    .refine((v) => isValidStellarAddress(v, ['contract']), 'Invalid Stellar contract ID'),
  fromAddress: z
    .string()
    .min(1, 'From address is required')
    .refine((v) => isValidStellarAddress(v, ['account']), 'Invalid Stellar address'),
  toAddress: z
    .string()
    .min(1, 'To address is required')
    .refine((v) => isValidStellarAddress(v, ['account']), 'Invalid Stellar address'),
}) satisfies z.ZodType<InitiateTransferRequest>

export interface RowError {
  index: number
  message: string
}

export interface BatchValidationResult {
  success: boolean
  items: InitiateTransferRequest[]
  rowErrors: RowError[]
  sizeError?: string
}

/** Converts a raw string offset into a 1-indexed line/column pair for a friendly parse error. */
function offsetToLineColumn(text: string, offset: number): { line: number; column: number } {
  const upToOffset = text.slice(0, offset)
  const lines = upToOffset.split('\n')
  return { line: lines.length, column: lines[lines.length - 1].length + 1 }
}

export interface JsonParseResult {
  success: boolean
  value?: unknown
  error?: string
}

/** Parses JSON, turning a raw `SyntaxError` into a message with line/column context. */
export function parseJsonWithFriendlyError(text: string): JsonParseResult {
  try {
    return { success: true, value: JSON.parse(text) }
  } catch (err) {
    if (err instanceof SyntaxError) {
      const positionMatch = /position (\d+)/.exec(err.message)
      if (positionMatch) {
        const { line, column } = offsetToLineColumn(text, Number(positionMatch[1]))
        return { success: false, error: `Invalid JSON at line ${line}, column ${column}: ${err.message}` }
      }
      return { success: false, error: `Invalid JSON: ${err.message}` }
    }
    return { success: false, error: err instanceof Error ? err.message : 'Invalid JSON' }
  }
}

/** Validates a parsed batch transfer array item-by-item, enforcing the max batch size. */
export function validateBatchTransferItems(value: unknown): BatchValidationResult {
  if (!Array.isArray(value)) {
    return { success: false, items: [], rowErrors: [{ index: -1, message: 'Batch input must be a JSON array of transfers' }] }
  }

  if (value.length === 0) {
    return { success: false, items: [], rowErrors: [{ index: -1, message: 'Batch must contain at least one transfer' }] }
  }

  if (value.length > MAX_BATCH_SIZE) {
    return {
      success: false,
      items: [],
      rowErrors: [],
      sizeError: `This batch has ${value.length} transfers, which exceeds the limit of ${MAX_BATCH_SIZE}. Split it into smaller batches.`,
    }
  }

  const items: InitiateTransferRequest[] = []
  const rowErrors: RowError[] = []

  value.forEach((raw, index) => {
    const result = transferItemSchema.safeParse(raw)
    if (result.success) {
      items.push(result.data)
    } else {
      const message = result.error.issues.map((issue) => issue.message).join('; ')
      rowErrors.push({ index, message })
    }
  })

  return { success: rowErrors.length === 0, items, rowErrors }
}

/** Parses + validates a raw batch transfer JSON string in one step. */
export function validateBatchTransferJson(text: string): BatchValidationResult {
  const parsed = parseJsonWithFriendlyError(text)
  if (!parsed.success) {
    return { success: false, items: [], rowErrors: [{ index: -1, message: parsed.error ?? 'Invalid JSON' }] }
  }
  return validateBatchTransferItems(parsed.value)
}

/** Parses a simple CSV (header: purchaseId,companyId,projectId,amount,contractId,fromAddress,toAddress). */
export function parseBatchTransferCsv(csvContent: string): BatchValidationResult {
  const lines = csvContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  if (!lines.length) {
    return { success: false, items: [], rowErrors: [{ index: -1, message: 'CSV file is empty' }] }
  }

  const header = lines[0].split(',').map((c) => c.trim())
  const required = ['purchaseId', 'companyId', 'projectId', 'amount', 'contractId', 'fromAddress', 'toAddress']
  const missing = required.filter((col) => !header.includes(col))
  if (missing.length) {
    return {
      success: false,
      items: [],
      rowErrors: [{ index: -1, message: `CSV header is missing required columns: ${missing.join(', ')}` }],
    }
  }

  const rows = lines.slice(1).map((line) => {
    const cells = line.split(',').map((c) => c.trim())
    const row: Record<string, string> = {}
    header.forEach((col, i) => {
      row[col] = cells[i] ?? ''
    })
    return { ...row, amount: Number(row.amount) }
  })

  return validateBatchTransferItems(rows)
}
