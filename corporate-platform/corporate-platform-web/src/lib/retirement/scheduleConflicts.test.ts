import { describe, it, expect } from 'vitest'
import { combinedCreditOverlapAmount, findScheduleConflicts, type ScheduleConflictCandidate } from './scheduleConflicts'
import type { ScheduledRetirement } from '@/types/retirement-scheduling'

function buildSchedule(overrides: Partial<ScheduledRetirement> = {}): ScheduledRetirement {
  return {
    id: 's1',
    companyId: 'c1',
    userId: 'u1',
    name: 'Existing schedule',
    purpose: 'scope1',
    amount: 100,
    creditSelection: 'automatic',
    creditIds: [],
    frequency: 'monthly',
    startDate: '2026-01-01T00:00:00.000Z',
    nextRunDate: '2026-02-01T00:00:00.000Z',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    runCount: 0,
    notifyAfter: false,
    ...overrides,
  }
}

const baseCandidate: ScheduleConflictCandidate = {
  purpose: 'scope1',
  amount: 50,
  creditSelection: 'automatic',
  startDate: '2026-01-15T00:00:00.000Z',
}

describe('findScheduleConflicts', () => {
  it('flags an overlapping automatic-selection schedule as a credit-pool conflict', () => {
    const conflicts = findScheduleConflicts(baseCandidate, [buildSchedule()])
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].reasons).toContain('credit-overlap')
    expect(conflicts[0].reasons).toContain('purpose-overlap')
  });

  it('ignores schedules with disjoint date windows', () => {
    const candidate: ScheduleConflictCandidate = {
      ...baseCandidate,
      startDate: '2027-01-01T00:00:00.000Z',
    }
    const existing = buildSchedule({ startDate: '2026-01-01T00:00:00.000Z', endDate: '2026-06-01T00:00:00.000Z' })
    expect(findScheduleConflicts(candidate, [existing])).toHaveLength(0)
  });

  it('ignores paused (inactive) schedules', () => {
    const existing = buildSchedule({ isActive: false })
    expect(findScheduleConflicts(baseCandidate, [existing])).toHaveLength(0)
  });

  it('flags specific-credit schedules only when they share a credit id', () => {
    const candidate: ScheduleConflictCandidate = {
      ...baseCandidate,
      purpose: 'scope2',
      creditSelection: 'specific',
      creditIds: ['credit-a'],
    }
    const noOverlap = buildSchedule({ purpose: 'corporate', creditSelection: 'specific', creditIds: ['credit-b'] })
    const overlap = buildSchedule({ purpose: 'corporate', creditSelection: 'specific', creditIds: ['credit-a', 'credit-c'] })

    expect(findScheduleConflicts(candidate, [noOverlap])).toHaveLength(0)
    const conflicts = findScheduleConflicts(candidate, [overlap])
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].reasons).toEqual(['credit-overlap'])
  });

  it('flags a same-purpose overlap even without a shared credit pool', () => {
    const candidate: ScheduleConflictCandidate = {
      ...baseCandidate,
      creditSelection: 'specific',
      creditIds: ['credit-a'],
    }
    const existing = buildSchedule({ creditSelection: 'specific', creditIds: ['credit-z'], purpose: 'scope1' })
    const conflicts = findScheduleConflicts(candidate, [existing])
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].reasons).toEqual(['purpose-overlap'])
  });
});

describe('combinedCreditOverlapAmount', () => {
  it('sums the candidate amount with every credit-overlap conflict amount', () => {
    const conflicts = [
      { schedule: buildSchedule({ amount: 30 }), reasons: ['credit-overlap' as const] },
      { schedule: buildSchedule({ amount: 20 }), reasons: ['purpose-overlap' as const] },
    ]
    expect(combinedCreditOverlapAmount(50, conflicts)).toBe(80)
  });
});
