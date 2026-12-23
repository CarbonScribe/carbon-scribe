'use client'

import { FormEvent, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Download,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCcw,
  Trash2,
} from 'lucide-react'
import { retirementSchedulingService } from '@/services/retirement-scheduling.service'
import { retirementService } from '@/services/retirement.service'
import { authorizedFetch } from '@/lib/api/authorizedFetch'
import { useUnsavedChangesGuard } from '@/lib/forms/unsavedChangesRegistry'
import { useAuth } from '@/contexts/AuthContext'
import { hasPermission } from '@/lib/auth/rbac'
import { combinedCreditOverlapAmount, findScheduleConflicts, type ScheduleConflict } from '@/lib/retirement/scheduleConflicts'
import type {
  CreateScheduledRetirementPayload,
  RetirementPurpose,
  ScheduledRetirement,
  ScheduleExecution,
  ScheduleFrequency,
} from '@/types/retirement-scheduling'

interface ScheduleFormState {
  name: string
  purpose: RetirementPurpose
  amount: number
  frequency: ScheduleFrequency
  startDate: string
  notifyBefore: number
}

interface BulkActionOutcome {
  id: string
  name: string
  success: boolean
  error?: string
}

const defaultForm: ScheduleFormState = {
  name: '',
  purpose: 'scope1',
  amount: 100,
  frequency: 'monthly',
  startDate: new Date().toISOString().slice(0, 10),
  notifyBefore: 3,
}

const purposeLabels: Record<RetirementPurpose, string> = {
  scope1: 'Scope 1 Emissions',
  scope2: 'Scope 2 Emissions',
  scope3: 'Scope 3 Emissions',
  corporate: 'Corporate Travel',
  events: 'Events & Conferences',
  product: 'Product Carbon',
}

const frequencyLabels: Record<ScheduleFrequency, string> = {
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  annual: 'Annual',
  'one-time': 'One-time',
}

const EXECUTIONS_PAGE_SIZE = 5

function daysUntil(dateIso: string): number {
  const now = new Date()
  const target = new Date(dateIso)
  const diffMs = target.getTime() - now.getTime()
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24))
}

interface RetirementSchedulingManagerProps {
  /** Available balance to check combined schedule amounts against. Omit to skip the over-commitment check. */
  availableBalance?: number
}

export default function RetirementSchedulingManager({ availableBalance }: RetirementSchedulingManagerProps = {}) {
  const { user } = useAuth()
  const canManage = hasPermission(user?.role, 'credit:retire')

  const [schedules, setSchedules] = useState<ScheduledRetirement[]>([])
  const [loading, setLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const [formState, setFormState] = useState<ScheduleFormState>(defaultForm)
  const [initialFormState, setInitialFormState] = useState<ScheduleFormState>(defaultForm)
  useUnsavedChangesGuard(
    'retirement-schedule',
    JSON.stringify(formState) !== JSON.stringify(initialFormState),
  )

  const [pendingConflicts, setPendingConflicts] = useState<ScheduleConflict[] | null>(null)
  const [pendingPayload, setPendingPayload] = useState<CreateScheduledRetirementPayload | null>(null)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkRunning, setBulkRunning] = useState(false)
  const [bulkResult, setBulkResult] = useState<BulkActionOutcome[] | null>(null)
  const [confirmRunId, setConfirmRunId] = useState<string | null>(null)
  const [runningId, setRunningId] = useState<string | null>(null)

  const [openHistoryId, setOpenHistoryId] = useState<string | null>(null)
  const [executions, setExecutions] = useState<ScheduleExecution[]>([])
  const [executionsLoading, setExecutionsLoading] = useState(false)
  const [executionsError, setExecutionsError] = useState<string | null>(null)
  const [historyPage, setHistoryPage] = useState(1)

  const upcomingAlerts = useMemo(() => {
    return schedules
      .filter((schedule) => schedule.isActive)
      .map((schedule) => ({
        ...schedule,
        daysLeft: daysUntil(schedule.nextRunDate),
      }))
      .filter((schedule) => {
        const threshold = schedule.notifyBefore ?? 0
        return schedule.daysLeft >= 0 && schedule.daysLeft <= threshold
      })
      .sort((a, b) => a.daysLeft - b.daysLeft)
  }, [schedules])

  const resetForm = () => {
    setFormState(defaultForm)
    setInitialFormState(defaultForm)
    setEditingId(null)
    setPendingConflicts(null)
    setPendingPayload(null)
  }

  const loadSchedules = async () => {
    setLoading(true)
    setError(null)

    const response = await retirementSchedulingService.listSchedules()
    if (!response.success) {
      setError(response.error || 'Unable to load scheduled retirements.')
      setSchedules([])
      setLoading(false)
      return
    }

    setSchedules(response.data || [])
    setLoading(false)
  }

  useEffect(() => {
    void loadSchedules()
  }, [])

  const buildPayload = (): CreateScheduledRetirementPayload | null => {
    const payload: CreateScheduledRetirementPayload = {
      name: formState.name.trim(),
      purpose: formState.purpose,
      amount: Number(formState.amount),
      creditSelection: 'automatic',
      frequency: formState.frequency,
      startDate: new Date(formState.startDate).toISOString(),
      notifyBefore: Number(formState.notifyBefore),
      notifyAfter: true,
    }

    if (!payload.name || payload.amount <= 0) {
      setError('Provide a schedule name and a retirement amount greater than zero.')
      return null
    }

    return payload
  }

  const submitPayload = async (payload: CreateScheduledRetirementPayload) => {
    setIsSubmitting(true)
    setError(null)
    setSuccessMessage(null)

    const response = editingId
      ? await retirementSchedulingService.updateSchedule(editingId, payload)
      : await retirementSchedulingService.createSchedule(payload)

    if (!response.success) {
      setError(response.error || 'Failed to save scheduled retirement.')
      setIsSubmitting(false)
      return
    }

    setSuccessMessage(editingId ? 'Scheduled retirement updated.' : 'Scheduled retirement created.')
    setPendingConflicts(null)
    setPendingPayload(null)
    resetForm()
    await loadSchedules()
    setIsSubmitting(false)
  }

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    setSuccessMessage(null)

    const payload = buildPayload()
    if (!payload) return

    const conflicts = findScheduleConflicts(
      {
        purpose: payload.purpose,
        amount: payload.amount,
        creditSelection: payload.creditSelection,
        creditIds: payload.creditIds,
        startDate: payload.startDate,
        endDate: payload.endDate,
      },
      schedules.filter((s) => s.id !== editingId),
    )

    if (conflicts.length > 0) {
      setPendingConflicts(conflicts)
      setPendingPayload(payload)
      return
    }

    await submitPayload(payload)
  }

  const onConfirmCreateAnyway = async () => {
    if (!pendingPayload) return
    await submitPayload(pendingPayload)
  }

  const onDismissConflicts = () => {
    setPendingConflicts(null)
    setPendingPayload(null)
  }

  const onEdit = (schedule: ScheduledRetirement) => {
    setEditingId(schedule.id)
    const editedForm = {
      name: schedule.name,
      purpose: schedule.purpose,
      amount: schedule.amount,
      frequency: schedule.frequency,
      startDate: new Date(schedule.startDate).toISOString().slice(0, 10),
      notifyBefore: schedule.notifyBefore ?? 0,
    }
    setFormState(editedForm)
    setInitialFormState(editedForm)
    setSuccessMessage(null)
    setError(null)
    setPendingConflicts(null)
    setPendingPayload(null)
  }

  const onCancelSchedule = async (id: string) => {
    setError(null)
    setSuccessMessage(null)

    const response = await retirementSchedulingService.cancelSchedule(id)
    if (!response.success) {
      setError(response.error || 'Failed to cancel scheduled retirement.')
      return
    }

    setSuccessMessage('Scheduled retirement cancelled.')
    await loadSchedules()
  }

  const onPause = async (id: string) => {
    setError(null)
    const previous = schedules
    setSchedules((cur) => cur.map((s) => (s.id === id ? { ...s, isActive: false } : s)))
    const response = await retirementSchedulingService.pauseSchedule(id)
    if (!response.success) {
      setSchedules(previous)
      setError(response.error || 'Failed to pause schedule.')
    }
  }

  const onResume = async (id: string) => {
    setError(null)
    const previous = schedules
    setSchedules((cur) => cur.map((s) => (s.id === id ? { ...s, isActive: true } : s)))
    const response = await retirementSchedulingService.resumeSchedule(id)
    if (!response.success) {
      setSchedules(previous)
      setError(response.error || 'Failed to resume schedule.')
    }
  }

  const onRunNow = async (id: string) => {
    setConfirmRunId(null)
    setError(null)
    setSuccessMessage(null)
    setRunningId(id)
    const response = await retirementSchedulingService.executeScheduleNow(id)
    setRunningId(null)
    if (!response.success) {
      setError(response.error || 'Failed to run schedule now.')
      return
    }
    setSuccessMessage('Schedule run triggered.')
    await loadSchedules()
  }

  const toggleSelected = (id: string) => {
    setSelectedIds((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const onBulkAction = async (action: 'pause' | 'resume' | 'cancel') => {
    const ids = Array.from(selectedIds)
    if (!ids.length) return

    setBulkRunning(true)
    setBulkResult(null)
    const previous = schedules

    if (action !== 'cancel') {
      setSchedules((cur) =>
        cur.map((s) => (ids.includes(s.id) ? { ...s, isActive: action === 'resume' } : s)),
      )
    }

    const outcomes: BulkActionOutcome[] = await Promise.all(
      ids.map(async (id) => {
        const schedule = previous.find((s) => s.id === id)
        const response =
          action === 'pause'
            ? await retirementSchedulingService.pauseSchedule(id)
            : action === 'resume'
              ? await retirementSchedulingService.resumeSchedule(id)
              : await retirementSchedulingService.cancelSchedule(id)
        return {
          id,
          name: schedule?.name ?? id,
          success: response.success,
          error: response.success ? undefined : response.error,
        }
      }),
    )

    setSchedules((cur) =>
      cur.map((s) => {
        const outcome = outcomes.find((o) => o.id === s.id)
        if (outcome && !outcome.success) {
          return previous.find((p) => p.id === s.id) ?? s
        }
        return s
      }),
    )

    setBulkResult(outcomes)
    setSelectedIds(new Set())
    setBulkRunning(false)
    await loadSchedules()
  }

  const toggleHistory = async (id: string) => {
    if (openHistoryId === id) {
      setOpenHistoryId(null)
      return
    }

    setOpenHistoryId(id)
    setHistoryPage(1)
    setExecutionsLoading(true)
    setExecutionsError(null)

    const response = await retirementSchedulingService.getScheduleExecutions(id)
    if (!response.success) {
      setExecutionsError(response.error || 'Failed to load execution history.')
      setExecutions([])
    } else {
      setExecutions(response.data || [])
    }
    setExecutionsLoading(false)
  }

  const downloadCertificate = async (retirementId: string) => {
    const res = await authorizedFetch(retirementService.getCertificateDownloadUrl(retirementId))
    if (!res.ok) return
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `certificate-${retirementId}.pdf`
    a.click()
    URL.revokeObjectURL(url)
  }

  const combinedOverlapAmount = pendingConflicts && pendingPayload
    ? combinedCreditOverlapAmount(pendingPayload.amount, pendingConflicts)
    : 0
  const overCommitted =
    typeof availableBalance === 'number' && combinedOverlapAmount > availableBalance

  return (
    <div className="space-y-6">
      <div className="corporate-card p-6">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">Retirement Scheduling</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Schedule retirements ahead of time and manage upcoming execution windows.
            </p>
          </div>
          <button onClick={() => void loadSchedules()} className="corporate-btn-secondary text-sm px-4 py-2" type="button">
            <RefreshCcw size={14} className="mr-2" />
            Refresh
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
            {error}
          </div>
        )}

        {successMessage && (
          <div className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700 dark:border-green-800 dark:bg-green-900/20 dark:text-green-300">
            {successMessage}
          </div>
        )}

        <form className="grid grid-cols-1 md:grid-cols-6 gap-3 mb-3" onSubmit={onSubmit}>
          <input
            value={formState.name}
            onChange={(event) => setFormState((prev) => ({ ...prev, name: event.target.value }))}
            placeholder="Schedule name"
            className="md:col-span-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm"
            required
          />

          <select
            value={formState.purpose}
            onChange={(event) =>
              setFormState((prev) => ({ ...prev, purpose: event.target.value as RetirementPurpose }))
            }
            className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm"
          >
            {Object.entries(purposeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>

          <input
            type="number"
            min={1}
            value={formState.amount}
            onChange={(event) =>
              setFormState((prev) => ({ ...prev, amount: Number(event.target.value) || 0 }))
            }
            placeholder="Amount"
            className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm"
            required
          />

          <select
            value={formState.frequency}
            onChange={(event) =>
              setFormState((prev) => ({ ...prev, frequency: event.target.value as ScheduleFrequency }))
            }
            className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm"
          >
            {Object.entries(frequencyLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>

          <input
            type="date"
            value={formState.startDate}
            onChange={(event) => setFormState((prev) => ({ ...prev, startDate: event.target.value }))}
            className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm"
            required
          />

          <input
            type="number"
            min={0}
            value={formState.notifyBefore}
            onChange={(event) =>
              setFormState((prev) => ({ ...prev, notifyBefore: Number(event.target.value) || 0 }))
            }
            placeholder="Notify before (days)"
            className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm"
          />

          <div className="md:col-span-6 flex items-center gap-2">
            <button className="corporate-btn-primary px-4 py-2 text-sm" type="submit" disabled={isSubmitting}>
              {editingId ? <Pencil size={14} className="mr-2" /> : <Plus size={14} className="mr-2" />}
              {editingId ? 'Update Schedule' : 'Create Schedule'}
            </button>
            {editingId && (
              <button
                className="corporate-btn-secondary px-4 py-2 text-sm"
                type="button"
                onClick={resetForm}
              >
                Clear
              </button>
            )}
          </div>
        </form>

        {pendingConflicts && pendingConflicts.length > 0 && (
          <div className="mb-6 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-900/20">
            <div className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200 mb-2">
              <AlertTriangle size={16} />
              Conflicting schedules detected
            </div>
            <ul className="space-y-1 mb-3">
              {pendingConflicts.map((conflict) => (
                <li key={conflict.schedule.id} className="text-sm text-amber-800 dark:text-amber-300">
                  <button
                    type="button"
                    className="underline hover:no-underline"
                    onClick={() =>
                      document.getElementById(`schedule-row-${conflict.schedule.id}`)?.scrollIntoView({ behavior: 'smooth' })
                    }
                  >
                    {conflict.schedule.name}
                  </button>
                  {' — '}
                  {[
                    conflict.reasons.includes('credit-overlap') ? 'shares the same credit pool' : null,
                    conflict.reasons.includes('purpose-overlap') ? 'same reporting purpose' : null,
                  ]
                    .filter(Boolean)
                    .join(' and ')}
                  {' during an overlapping window'}
                </li>
              ))}
            </ul>

            {overCommitted ? (
              <div className="text-sm font-medium text-red-700 dark:text-red-400">
                Combined amount ({combinedOverlapAmount.toLocaleString()} tCO2) would exceed your available balance
                {typeof availableBalance === 'number' ? ` (${availableBalance.toLocaleString()} tCO2)` : ''}. Reduce
                the amount or adjust the schedule window before continuing.
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="corporate-btn-primary text-sm px-3 py-2"
                  onClick={() => void onConfirmCreateAnyway()}
                  disabled={isSubmitting}
                >
                  Create Anyway
                </button>
                <button type="button" className="corporate-btn-secondary text-sm px-3 py-2" onClick={onDismissConflicts}>
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}

        {canManage && selectedIds.size > 0 && (
          <div className="flex items-center gap-2 mb-3 text-sm">
            <span className="text-gray-600 dark:text-gray-400">{selectedIds.size} selected</span>
            <button type="button" className="corporate-btn-secondary px-3 py-2 text-xs" disabled={bulkRunning} onClick={() => void onBulkAction('pause')}>
              Pause Selected
            </button>
            <button type="button" className="corporate-btn-secondary px-3 py-2 text-xs" disabled={bulkRunning} onClick={() => void onBulkAction('resume')}>
              Resume Selected
            </button>
            <button
              type="button"
              className="px-3 py-2 text-xs rounded-lg border border-red-200 text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-900/20"
              disabled={bulkRunning}
              onClick={() => void onBulkAction('cancel')}
            >
              Cancel Selected
            </button>
          </div>
        )}

        {bulkResult && (
          <div className="mb-4 rounded-lg border border-gray-200 dark:border-gray-800 p-3 text-sm">
            <div className="font-medium text-gray-900 dark:text-white mb-1">
              {bulkResult.filter((r) => r.success).length} succeeded, {bulkResult.filter((r) => !r.success).length} failed
            </div>
            {bulkResult
              .filter((r) => !r.success)
              .map((r) => (
                <div key={r.id} className="text-xs text-red-600 dark:text-red-400">
                  {r.name}: {r.error}
                </div>
              ))}
          </div>
        )}

        <div className="space-y-3">
          {loading ? (
            <div className="text-sm text-gray-600 dark:text-gray-400">Loading scheduled retirements...</div>
          ) : schedules.length === 0 ? (
            <div className="text-sm text-gray-600 dark:text-gray-400">No scheduled retirements yet.</div>
          ) : (
            schedules.map((schedule) => {
              const daysLeft = daysUntil(schedule.nextRunDate)
              const needsAttention = schedule.lastRunStatus === 'failed'
              const historyOpen = openHistoryId === schedule.id
              const pagedExecutions = historyOpen
                ? executions.slice((historyPage - 1) * EXECUTIONS_PAGE_SIZE, historyPage * EXECUTIONS_PAGE_SIZE)
                : []
              const totalPages = Math.max(1, Math.ceil(executions.length / EXECUTIONS_PAGE_SIZE))

              return (
                <div
                  key={schedule.id}
                  id={`schedule-row-${schedule.id}`}
                  className="rounded-xl border border-gray-200 dark:border-gray-800 p-4 bg-white/50 dark:bg-gray-900/40"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                    <div className="flex items-start gap-2">
                      {canManage && (
                        <input
                          type="checkbox"
                          aria-label={`Select ${schedule.name}`}
                          checked={selectedIds.has(schedule.id)}
                          onChange={() => toggleSelected(schedule.id)}
                          className="mt-1.5"
                        />
                      )}
                      <div>
                        <div className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                          {schedule.name}
                          {!schedule.isActive && (
                            <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400">
                              Paused
                            </span>
                          )}
                          {needsAttention && (
                            <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300">
                              Needs attention
                            </span>
                          )}
                        </div>
                        <div className="text-sm text-gray-600 dark:text-gray-400">
                          {purposeLabels[schedule.purpose]} • {schedule.amount.toLocaleString()} tCO2 • {frequencyLabels[schedule.frequency]}
                        </div>
                        <div className="text-xs text-gray-500 dark:text-gray-500 mt-1">
                          Next run: {new Date(schedule.nextRunDate).toLocaleString()} ({daysLeft} day{Math.abs(daysLeft) === 1 ? '' : 's'})
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {canManage && (
                        <>
                          {schedule.isActive ? (
                            <button type="button" className="corporate-btn-secondary px-3 py-2 text-xs" onClick={() => void onPause(schedule.id)}>
                              <Pause size={12} className="mr-1" /> Pause
                            </button>
                          ) : (
                            <button type="button" className="corporate-btn-secondary px-3 py-2 text-xs" onClick={() => void onResume(schedule.id)}>
                              <Play size={12} className="mr-1" /> Resume
                            </button>
                          )}

                          {confirmRunId === schedule.id ? (
                            <span className="flex items-center gap-2 text-xs">
                              Run {schedule.amount.toLocaleString()} tCO2 now?
                              <button type="button" className="corporate-btn-primary px-2 py-1 text-xs" onClick={() => void onRunNow(schedule.id)} disabled={runningId === schedule.id}>
                                Confirm
                              </button>
                              <button type="button" className="corporate-btn-secondary px-2 py-1 text-xs" onClick={() => setConfirmRunId(null)}>
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button type="button" className="corporate-btn-secondary px-3 py-2 text-xs" onClick={() => setConfirmRunId(schedule.id)}>
                              Run now
                            </button>
                          )}

                          <button type="button" className="corporate-btn-secondary px-3 py-2 text-xs" onClick={() => onEdit(schedule)}>
                            <Pencil size={12} className="mr-1" /> Edit
                          </button>
                          <button
                            type="button"
                            className="px-3 py-2 text-xs rounded-lg border border-red-200 text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-900/20"
                            onClick={() => void onCancelSchedule(schedule.id)}
                          >
                            <Trash2 size={12} className="mr-1" /> Cancel
                          </button>
                        </>
                      )}
                      <button type="button" className="corporate-btn-secondary px-3 py-2 text-xs" onClick={() => void toggleHistory(schedule.id)}>
                        {historyOpen ? <ChevronUp size={12} className="mr-1" /> : <ChevronDown size={12} className="mr-1" />}
                        History
                      </button>
                    </div>
                  </div>

                  {historyOpen && (
                    <div className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-800">
                      {executionsLoading ? (
                        <div className="text-xs text-gray-500 dark:text-gray-400">Loading execution history...</div>
                      ) : executionsError ? (
                        <div className="text-xs text-red-600 dark:text-red-400">{executionsError}</div>
                      ) : executions.length === 0 ? (
                        <div className="text-xs text-gray-500 dark:text-gray-400">No runs recorded yet.</div>
                      ) : (
                        <>
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs">
                              <thead>
                                <tr className="text-left text-gray-500 dark:text-gray-400">
                                  <th className="py-1 pr-3">Date</th>
                                  <th className="py-1 pr-3">Status</th>
                                  <th className="py-1 pr-3">Amount</th>
                                  <th className="py-1 pr-3">Retirements</th>
                                  <th className="py-1 pr-3">Detail</th>
                                </tr>
                              </thead>
                              <tbody>
                                {pagedExecutions.map((execution) => (
                                  <tr key={execution.id} className="border-t border-gray-100 dark:border-gray-800/60">
                                    <td className="py-1 pr-3">{new Date(execution.runAt).toLocaleString()}</td>
                                    <td className="py-1 pr-3 capitalize">{execution.status}</td>
                                    <td className="py-1 pr-3">{execution.amountRetired?.toLocaleString() ?? '—'}</td>
                                    <td className="py-1 pr-3">
                                      {execution.retirementIds.length === 0
                                        ? '—'
                                        : execution.retirementIds.map((rid) => (
                                            <button
                                              key={rid}
                                              type="button"
                                              className="text-corporate-blue hover:underline mr-2"
                                              onClick={() => void downloadCertificate(rid)}
                                            >
                                              <Download size={10} className="inline mr-0.5" />
                                              {rid.slice(-6)}
                                            </button>
                                          ))}
                                    </td>
                                    <td className="py-1 pr-3 text-red-600 dark:text-red-400">
                                      {execution.errorMessage ?? ''}
                                      {execution.retryCount > 0 && (
                                        <span className="block text-gray-500 dark:text-gray-400">
                                          Retry {execution.retryCount}
                                          {execution.nextRetryDate ? ` · next ${new Date(execution.nextRetryDate).toLocaleString()}` : ''}
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          {totalPages > 1 && (
                            <div className="flex items-center justify-end gap-2 mt-2 text-xs">
                              <button
                                type="button"
                                className="corporate-btn-secondary px-2 py-1"
                                disabled={historyPage <= 1}
                                onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                              >
                                Prev
                              </button>
                              <span className="text-gray-500 dark:text-gray-400">
                                Page {historyPage} of {totalPages}
                              </span>
                              <button
                                type="button"
                                className="corporate-btn-secondary px-2 py-1"
                                disabled={historyPage >= totalPages}
                                onClick={() => setHistoryPage((p) => Math.min(totalPages, p + 1))}
                              >
                                Next
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>

      <div className="corporate-card p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center">
            <Bell size={18} className="mr-2 text-corporate-blue" />
            Upcoming Retirement Reminders
          </h3>
          <CalendarClock size={18} className="text-corporate-blue" />
        </div>

        {upcomingAlerts.length === 0 ? (
          <div className="text-sm text-gray-600 dark:text-gray-400">
            No upcoming reminders in the current notification windows.
          </div>
        ) : (
          <div className="space-y-3">
            {upcomingAlerts.map((schedule) => (
              <div
                key={schedule.id}
                className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800 dark:bg-amber-900/20"
              >
                <div>
                  <div className="font-medium text-amber-900 dark:text-amber-200">{schedule.name}</div>
                  <div className="text-xs text-amber-800 dark:text-amber-300">
                    {schedule.amount.toLocaleString()} tCO2 scheduled for {new Date(schedule.nextRunDate).toLocaleDateString()}
                  </div>
                </div>
                <div className="text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center">
                  <AlertTriangle size={14} className="mr-1" />
                  {schedule.daysLeft === 0 ? 'Today' : `${schedule.daysLeft} days`}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
