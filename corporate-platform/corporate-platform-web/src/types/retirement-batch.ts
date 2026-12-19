import type { RetirementPurpose } from './retirement-scheduling'

export type BatchStatus = 'pending' | 'processing' | 'completed' | 'partially_failed' | 'failed'

export interface BatchRetirementItem {
  creditId: string
  amount: number
  purpose: RetirementPurpose
  purposeDetails?: string
}

export interface BatchErrorItem {
  index: number
  creditId?: string
  error: string
}

export interface BatchRetirement {
  id: string
  companyId: string
  createdBy: string
  name: string
  description?: string | null
  items: BatchRetirementItem[]
  status: BatchStatus
  totalItems: number
  completedItems: number
  failedItems: number
  retirementIds: string[]
  errorLog?: BatchErrorItem[] | null
  createdAt: string
  completedAt?: string | null
}

export interface CreateBatchRetirementPayload {
  name: string
  description?: string
  items: BatchRetirementItem[]
}

/** A reconstructed view of one batch item, zipping the submitted item against the outcome. */
export interface BatchItemRow extends BatchRetirementItem {
  index: number
  status: 'success' | 'failed'
  error?: string
  retirementId?: string
}
