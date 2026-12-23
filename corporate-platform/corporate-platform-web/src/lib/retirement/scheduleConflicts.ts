import type { CreditSelectionMode, RetirementPurpose, ScheduledRetirement } from '@/types/retirement-scheduling'

export interface ScheduleConflictCandidate {
  purpose: RetirementPurpose
  amount: number
  creditSelection: CreditSelectionMode
  creditIds?: string[]
  startDate: string
  endDate?: string | null
}

export type ConflictReason = 'credit-overlap' | 'purpose-overlap'

export interface ScheduleConflict {
  schedule: ScheduledRetirement
  reasons: ConflictReason[]
}

const FAR_FUTURE = new Date('9999-12-31').getTime()

function rangeOverlaps(aStart: string, aEnd: string | null | undefined, bStart: string, bEnd: string | null | undefined): boolean {
  const aStartMs = new Date(aStart).getTime()
  const aEndMs = aEnd ? new Date(aEnd).getTime() : FAR_FUTURE
  const bStartMs = new Date(bStart).getTime()
  const bEndMs = bEnd ? new Date(bEnd).getTime() : FAR_FUTURE
  return aStartMs <= bEndMs && bStartMs <= aEndMs
}

/** A schedule that selects credits automatically or from the whole portfolio draws from a shared pool, so it can overlap with anything. */
function drawsFromSharedPool(selection: CreditSelectionMode): boolean {
  return selection !== 'specific'
}

function sharesCredit(candidate: ScheduleConflictCandidate, existing: ScheduledRetirement): boolean {
  if (drawsFromSharedPool(candidate.creditSelection) || drawsFromSharedPool(existing.creditSelection)) {
    return true
  }
  const candidateIds = candidate.creditIds ?? []
  return candidateIds.some((id) => existing.creditIds.includes(id))
}

/**
 * Flags active schedules that overlap a candidate schedule's run window and either
 * share a credit pool or report under the same purpose — both can retire the same
 * credits twice or double-count a reporting period.
 */
export function findScheduleConflicts(
  candidate: ScheduleConflictCandidate,
  existing: ScheduledRetirement[],
): ScheduleConflict[] {
  return existing
    .filter((schedule) => schedule.isActive)
    .map((schedule): ScheduleConflict | null => {
      if (!rangeOverlaps(candidate.startDate, candidate.endDate, schedule.startDate, schedule.endDate)) {
        return null
      }

      const reasons: ConflictReason[] = []
      if (sharesCredit(candidate, schedule)) reasons.push('credit-overlap')
      if (schedule.purpose === candidate.purpose) reasons.push('purpose-overlap')

      return reasons.length > 0 ? { schedule, reasons } : null
    })
    .filter((conflict): conflict is ScheduleConflict => conflict !== null)
}

/** Sum of amounts for conflicts that draw from the same credit pool, for a balance over-commitment check. */
export function combinedCreditOverlapAmount(candidateAmount: number, conflicts: ScheduleConflict[]): number {
  const creditOverlapAmount = conflicts
    .filter((c) => c.reasons.includes('credit-overlap'))
    .reduce((sum, c) => sum + c.schedule.amount, 0)
  return candidateAmount + creditOverlapAmount
}
