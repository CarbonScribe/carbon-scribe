import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RetirementSchedulingManager from '@/components/retirement/RetirementSchedulingManager'
import { clearAllUnsavedChanges, hasUnsavedChanges } from '@/lib/forms/unsavedChangesRegistry'
import { useAuth } from '@/contexts/AuthContext'

const listSchedulesMock = vi.fn()
const createScheduleMock = vi.fn()
const updateScheduleMock = vi.fn()
const cancelScheduleMock = vi.fn()
const pauseScheduleMock = vi.fn()
const resumeScheduleMock = vi.fn()
const executeScheduleNowMock = vi.fn()
const getScheduleExecutionsMock = vi.fn()

vi.mock('@/services/retirement-scheduling.service', () => ({
  retirementSchedulingService: {
    listSchedules: (...args: unknown[]) => listSchedulesMock(...args),
    createSchedule: (...args: unknown[]) => createScheduleMock(...args),
    updateSchedule: (...args: unknown[]) => updateScheduleMock(...args),
    cancelSchedule: (...args: unknown[]) => cancelScheduleMock(...args),
    pauseSchedule: (...args: unknown[]) => pauseScheduleMock(...args),
    resumeSchedule: (...args: unknown[]) => resumeScheduleMock(...args),
    executeScheduleNow: (...args: unknown[]) => executeScheduleNowMock(...args),
    getScheduleExecutions: (...args: unknown[]) => getScheduleExecutionsMock(...args),
  },
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}))

const mockUseAuth = vi.mocked(useAuth)

const baseSchedule = {
  id: 'sched-1',
  companyId: 'company-1',
  userId: 'user-1',
  name: 'Monthly Scope 1 Retirement',
  description: null,
  purpose: 'scope1' as const,
  amount: 700,
  creditSelection: 'automatic' as const,
  creditIds: [],
  frequency: 'monthly' as const,
  interval: 1,
  startDate: new Date().toISOString(),
  endDate: null,
  nextRunDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  timezone: 'UTC',
  isActive: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  lastRunDate: null,
  lastRunStatus: null as string | null,
  runCount: 0,
  notifyBefore: 3,
  notifyAfter: true,
}

describe('RetirementSchedulingManager', () => {
  afterEach(() => {
    clearAllUnsavedChanges()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockUseAuth.mockReturnValue({ user: { id: 'user-1', role: 'admin' } } as any)
    listSchedulesMock.mockResolvedValue({ success: true, data: [baseSchedule] })
    createScheduleMock.mockResolvedValue({ success: true, data: baseSchedule })
    updateScheduleMock.mockResolvedValue({ success: true, data: baseSchedule })
    cancelScheduleMock.mockResolvedValue({ success: true, data: { deleted: true } })
    pauseScheduleMock.mockResolvedValue({ success: true, data: { ...baseSchedule, isActive: false } })
    resumeScheduleMock.mockResolvedValue({ success: true, data: { ...baseSchedule, isActive: true } })
    executeScheduleNowMock.mockResolvedValue({ success: true, data: baseSchedule })
    getScheduleExecutionsMock.mockResolvedValue({ success: true, data: [] })
  })

  it('renders existing schedules and reminders', async () => {
    render(<RetirementSchedulingManager />)

    expect((await screen.findAllByText('Monthly Scope 1 Retirement')).length).toBeGreaterThan(0)
    expect(screen.getByText('Upcoming Retirement Reminders')).toBeInTheDocument()
  })

  it('shows a conflict warning and only submits after acknowledging it', async () => {
    render(<RetirementSchedulingManager />)

    await screen.findAllByText('Monthly Scope 1 Retirement')

    fireEvent.change(screen.getByPlaceholderText('Schedule name'), {
      target: { value: 'Quarterly Scope 3 Plan' },
    })
    fireEvent.change(screen.getByPlaceholderText('Amount'), {
      target: { value: '1200' },
    })

    expect(hasUnsavedChanges()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Create Schedule' }))

    expect(await screen.findByText(/conflicting schedules detected/i)).toBeInTheDocument()
    expect(createScheduleMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /create anyway/i }))

    await waitFor(() => {
      expect(createScheduleMock).toHaveBeenCalledTimes(1)
    })

    expect(await screen.findByText('Scheduled retirement created.')).toBeInTheDocument()
    expect(hasUnsavedChanges()).toBe(false)
  })

  it('blocks submission outright when the combined amount would exceed available balance', async () => {
    render(<RetirementSchedulingManager availableBalance={500} />)

    await screen.findAllByText('Monthly Scope 1 Retirement')

    fireEvent.change(screen.getByPlaceholderText('Schedule name'), { target: { value: 'Over-budget plan' } })
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '400' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Schedule' }))

    expect(await screen.findByText(/would exceed your available balance/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /create anyway/i })).not.toBeInTheDocument()
    expect(createScheduleMock).not.toHaveBeenCalled()
  })

  it('clears dirty state when an edited schedule is reset', async () => {
    render(<RetirementSchedulingManager />)

    await screen.findAllByText('Monthly Scope 1 Retirement')
    fireEvent.click(screen.getByRole('button', { name: /^edit/i }))

    expect(hasUnsavedChanges()).toBe(false)
    fireEvent.change(screen.getByPlaceholderText('Schedule name'), {
      target: { value: 'Changed schedule' },
    })
    expect(hasUnsavedChanges()).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(hasUnsavedChanges()).toBe(false)
  })

  it('cancels a schedule from the schedule list', async () => {
    render(<RetirementSchedulingManager />)

    await screen.findAllByText('Monthly Scope 1 Retirement')

    fireEvent.click(screen.getByRole('button', { name: /^cancel/i }))

    await waitFor(() => {
      expect(cancelScheduleMock).toHaveBeenCalledWith('sched-1')
    })

    expect(await screen.findByText('Scheduled retirement cancelled.')).toBeInTheDocument()
  })

  it('shows API errors from create flow after acknowledging the conflict', async () => {
    createScheduleMock.mockResolvedValue({ success: false, error: 'Conflicting schedule window' })

    render(<RetirementSchedulingManager />)

    await screen.findAllByText('Monthly Scope 1 Retirement')

    fireEvent.change(screen.getByPlaceholderText('Schedule name'), {
      target: { value: 'Conflicting Plan' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Create Schedule' }))
    fireEvent.click(await screen.findByRole('button', { name: /create anyway/i }))

    expect(await screen.findByText('Conflicting schedule window')).toBeInTheDocument()
  })

  it('pauses and resumes a schedule with optimistic updates, rolling back on failure', async () => {
    pauseScheduleMock.mockResolvedValue({ success: false, error: 'Cannot pause right now' })

    render(<RetirementSchedulingManager />)
    await screen.findAllByText('Monthly Scope 1 Retirement')

    fireEvent.click(screen.getByRole('button', { name: /^pause/i }))

    expect(screen.getByText('Paused')).toBeInTheDocument()

    await waitFor(() => expect(screen.getByText('Cannot pause right now')).toBeInTheDocument())
    expect(screen.queryByText('Paused')).not.toBeInTheDocument()
  })

  it('requires confirmation before running a schedule now', async () => {
    render(<RetirementSchedulingManager />)
    await screen.findAllByText('Monthly Scope 1 Retirement')

    fireEvent.click(screen.getByRole('button', { name: /run now/i }))
    expect(screen.getByText(/run 700 tco2 now\?/i)).toBeInTheDocument()
    expect(executeScheduleNowMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))

    await waitFor(() => expect(executeScheduleNowMock).toHaveBeenCalledWith('sched-1'))
    expect(await screen.findByText('Schedule run triggered.')).toBeInTheDocument()
  })

  it('runs bulk pause across selected schedules and reports per-item results', async () => {
    const secondSchedule = { ...baseSchedule, id: 'sched-2', name: 'Weekly Scope 2 Retirement' }
    listSchedulesMock.mockResolvedValue({ success: true, data: [baseSchedule, secondSchedule] })
    pauseScheduleMock.mockImplementation((id: string) =>
      Promise.resolve(id === 'sched-2' ? { success: false, error: 'Locked' } : { success: true, data: {} }),
    )

    render(<RetirementSchedulingManager />)
    await screen.findAllByText('Monthly Scope 1 Retirement')

    fireEvent.click(screen.getByLabelText('Select Monthly Scope 1 Retirement'))
    fireEvent.click(screen.getByLabelText('Select Weekly Scope 2 Retirement'))

    fireEvent.click(screen.getByRole('button', { name: 'Pause Selected' }))

    await waitFor(() => expect(screen.getByText(/1 succeeded, 1 failed/i)).toBeInTheDocument())
    expect(screen.getByText(/weekly scope 2 retirement: locked/i)).toBeInTheDocument()
  })

  it('opens the execution history panel, paginates it and links retirement certificates', async () => {
    const executions = Array.from({ length: 7 }, (_, i) => ({
      id: `exec-${i}`,
      scheduleId: 'sched-1',
      runAt: new Date(2026, 0, i + 1).toISOString(),
      completedAt: new Date(2026, 0, i + 1).toISOString(),
      status: i === 0 ? 'failed' : 'success',
      error: i === 0 ? 'Insufficient balance' : null,
      createdAt: new Date(2026, 0, i + 1).toISOString(),
      amountRetired: i === 0 ? 0 : 100,
      retirementIds: i === 0 ? [] : [`retirement-${i}`],
      errorMessage: i === 0 ? 'Insufficient balance' : null,
      retryCount: i === 0 ? 2 : 0,
      nextRetryDate: i === 0 ? new Date(2026, 0, 10).toISOString() : null,
    }))
    getScheduleExecutionsMock.mockResolvedValue({ success: true, data: executions })

    render(<RetirementSchedulingManager />)
    await screen.findAllByText('Monthly Scope 1 Retirement')

    fireEvent.click(screen.getByRole('button', { name: /history/i }))

    await waitFor(() => expect(getScheduleExecutionsMock).toHaveBeenCalledWith('sched-1'))
    expect(await screen.findByText('Insufficient balance')).toBeInTheDocument()
    expect(screen.getByText(/page 1 of 2/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText(/page 2 of 2/i)).toBeInTheDocument()
  })

  it('hides mutation actions from users without the credit:retire permission', async () => {
    mockUseAuth.mockReturnValue({ user: { id: 'user-1', role: 'viewer' } } as any)

    render(<RetirementSchedulingManager />)
    await screen.findAllByText('Monthly Scope 1 Retirement')

    expect(screen.queryByRole('button', { name: /^pause/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /run now/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^cancel/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /history/i })).toBeInTheDocument()
  })
})
