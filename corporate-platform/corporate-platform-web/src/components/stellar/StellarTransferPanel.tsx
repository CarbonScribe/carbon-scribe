'use client'

import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCcw,
  Send,
  Wallet,
} from 'lucide-react'
import { ApiError } from '@/lib/api/http'
import { StellarApiClient, stellarApiClient } from '@/lib/api/stellar'
import type { InitiateTransferRequest, TransferRecord } from '@/types/stellar'
import { isTerminalTransferState } from '@/types/stellar'
import {
  ELAPSED_TICK_MS,
  POLL_INTERVAL_MS,
  buildStatusView,
  normalizeStatus,
} from '@/lib/stellar/transfer-status'
import { getStellarExplorerUrl } from '@/lib/stellar/explorer'
import {
  type RowError,
  parseBatchTransferCsv,
  validateBatchTransferJson,
} from '@/lib/stellar/batchTransferValidation'
import { readFileAsText } from '@/lib/utils/readFileAsText'

interface StellarTransferPanelProps {
  client?: StellarApiClient
  defaultCompanyId: string
}

const STATUS_ORDER: Record<string, number> = {
  FAILED: 0,
  SUBMITTED: 1,
  PENDING: 2,
  CONFIRMED: 3,
}

const HISTORY_PAGE_SIZE = 10

export default function StellarTransferPanel({
  client = stellarApiClient,
  defaultCompanyId,
}: StellarTransferPanelProps) {
  const [singleTransfer, setSingleTransfer] = useState<InitiateTransferRequest>({
    purchaseId: '',
    companyId: defaultCompanyId,
    projectId: '',
    amount: 1,
    contractId: '',
    fromAddress: '',
    toAddress: '',
  })
  const [batchText, setBatchText] = useState('')
  const [batchFile, setBatchFile] = useState<File | null>(null)
  const [showAdvancedJson, setShowAdvancedJson] = useState(false)
  const [batchRowErrors, setBatchRowErrors] = useState<RowError[]>([])
  const [batchSizeError, setBatchSizeError] = useState<string | null>(null)
  const [batchReview, setBatchReview] = useState<InitiateTransferRequest[] | null>(null)
  const batchFileInputRef = useRef<HTMLInputElement>(null)
  const [statusPurchaseId, setStatusPurchaseId] = useState('')
  const [historySearch, setHistorySearch] = useState('')
  const [historyStatus, setHistoryStatus] = useState('')
  const [historyWalletAddress, setHistoryWalletAddress] = useState('')
  const [historyFromDate, setHistoryFromDate] = useState('')
  const [historyToDate, setHistoryToDate] = useState('')
  const [historyPage, setHistoryPage] = useState(1)
  const [historyRecords, setHistoryRecords] = useState<TransferRecord[]>([])
  const [historyTotal, setHistoryTotal] = useState(0)
  const [historyTotalPages, setHistoryTotalPages] = useState(0)
  const [isLoadingHistory, setIsLoadingHistory] = useState(true)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [records, setRecords] = useState<TransferRecord[]>([])
  const [error, setError] = useState<string | null>(null)
  const [isSubmittingSingle, setIsSubmittingSingle] = useState(false)
  const [isSubmittingBatch, setIsSubmittingBatch] = useState(false)
  const [isFetchingStatus, setIsFetchingStatus] = useState(false)
  /**
   * Purchase IDs this session has initiated that have not yet reached a terminal
   * state. Drives the "submitted, awaiting confirmation" indicator so the submit
   * controls never fall back to a neutral idle state while a transfer they
   * started is still in flight on-chain (FE-069).
   */
  const [awaitingSingle, setAwaitingSingle] = useState<string | null>(null)
  const [awaitingBatch, setAwaitingBatch] = useState<string[]>([])
  /**
   * Purchase IDs whose status has been observed by at least one poll. Until a
   * poll returns, a record we just created is reported as SUBMITTED rather than
   * borrowing the backend's generic PENDING.
   */
  const observedRef = useRef<Set<string>>(new Set())
  /** Ticks once a second so elapsed-time labels stay live. */
  const [now, setNow] = useState(() => Date.now())

  const inFlightRecords = useMemo(
    () => records.filter((record) => !isTerminalTransferState(record.status)),
    [records],
  )

  useEffect(() => {
    let active = true
    const timeout = setTimeout(async () => {
      setIsLoadingHistory(true)
      setHistoryError(null)
      try {
        const result = await client.getTransferHistory({
          page: historyPage,
          limit: HISTORY_PAGE_SIZE,
          search: historySearch.trim() || undefined,
          status: (historyStatus || undefined) as TransferRecord['status'] | undefined,
          walletAddress: historyWalletAddress.trim() || undefined,
          fromDate: historyFromDate || undefined,
          toDate: historyToDate || undefined,
        })
        if (!active) return
        setHistoryRecords(result.data)
        setHistoryTotal(result.total)
        setHistoryTotalPages(result.totalPages)
      } catch (reason) {
        if (active) {
          setHistoryError(toErrorMessage(reason))
          setHistoryRecords([])
          setHistoryTotal(0)
          setHistoryTotalPages(0)
        }
      } finally {
        if (active) setIsLoadingHistory(false)
      }
    }, 250)

    return () => {
      active = false
      clearTimeout(timeout)
    }
  }, [
    client,
    historyFromDate,
    historyPage,
    historySearch,
    historyStatus,
    historyToDate,
    historyWalletAddress,
  ])

  const inFlightPurchaseIds = useMemo(
    () => inFlightRecords.map((record) => record.purchaseId),
    [inFlightRecords],
  )

  const inFlightKey = inFlightPurchaseIds.join('|')

  // Re-render elapsed labels while anything is unconfirmed. Stops entirely once
  // every transfer is terminal, so an idle panel does not tick forever.
  useEffect(() => {
    if (!inFlightKey) return

    const interval = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS)
    return () => clearInterval(interval)
  }, [inFlightKey])

  useEffect(() => {
    if (!inFlightKey) {
      return
    }

    const purchaseIds = inFlightKey.split('|')

    const interval = setInterval(async () => {
      for (const purchaseId of purchaseIds) {
        try {
          const status = await client.getTransferStatus(purchaseId)
          // The first poll is what promotes a record out of the local
          // SUBMITTED state into whatever the chain actually reports.
          observedRef.current.add(purchaseId)
          mergeRecord(status)
        } catch {
          // Polling errors should not interrupt user interactions.
        }
      }
    }, POLL_INTERVAL_MS)

    return () => clearInterval(interval)
  }, [client, inFlightKey])

  /**
   * Present a record's status, substituting SUBMITTED for the backend's generic
   * non-terminal status until the first poll has observed it.
   */
  const withLocalState = useCallback((record: TransferRecord): TransferRecord => {
    const status = normalizeStatus(record.status)

    if (isTerminalTransferState(status)) return { ...record, status }
    if (observedRef.current.has(record.purchaseId)) return { ...record, status }

    return { ...record, status: 'SUBMITTED' }
  }, [])

  const mergeRecord = (record: TransferRecord) => {
    setRecords((previous) => {
      const index = previous.findIndex((entry) => entry.purchaseId === record.purchaseId)
      if (index === -1) {
        return sortRecords([record, ...previous])
      }
      const next = [...previous]
      next[index] = { ...next[index], ...record }
      return sortRecords(next)
    })
  }

  const mergeRecords = (items: TransferRecord[]) => {
    setRecords((previous) => {
      const map = new Map(previous.map((entry) => [entry.purchaseId, entry]))
      for (const item of items) {
        const current = map.get(item.purchaseId)
        map.set(item.purchaseId, { ...current, ...item })
      }
      return sortRecords(Array.from(map.values()))
    })
  }

  const sortRecords = (items: TransferRecord[]): TransferRecord[] => {
    return [...items].sort((a, b) => {
      const statusCompare = (STATUS_ORDER[a.status] ?? 99) - (STATUS_ORDER[b.status] ?? 99)
      if (statusCompare !== 0) {
        return statusCompare
      }
      return a.purchaseId.localeCompare(b.purchaseId)
    })
  }

  const toErrorMessage = (reason: unknown): string => {
    if (reason instanceof ApiError) {
      return reason.message
    }
    if (reason instanceof Error) {
      return reason.message
    }
    return 'An unexpected error occurred while processing transfer data.'
  }

  /**
   * Stamp a broadcast time on a freshly-initiated record so elapsed-time and
   * staleness indicators work even if the backend has not yet populated
   * `submittedAt` (see the backend dependency noted on `TransferRecord`).
   */
  const stampSubmission = (record: TransferRecord): TransferRecord => ({
    ...record,
    submittedAt: record.submittedAt ?? record.initiatedAt ?? new Date().toISOString(),
  })

  const submitSingle = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setIsSubmittingSingle(true)
    setError(null)
    try {
      const record = stampSubmission(await client.initiateTransfer(singleTransfer))
      mergeRecord(record)
      setStatusPurchaseId(record.purchaseId)
      // The POST has resolved but the transfer is still unconfirmed on-chain —
      // hold the "awaiting confirmation" indicator rather than reverting to idle.
      setAwaitingSingle(
        isTerminalTransferState(record.status) ? null : record.purchaseId,
      )
    } catch (reason) {
      setError(toErrorMessage(reason))
    } finally {
      setIsSubmittingSingle(false)
    }
  }

  const resetBatchValidation = () => {
    setBatchRowErrors([])
    setBatchSizeError(null)
    setBatchReview(null)
  }

  const applyBatchValidation = (result: {
    success: boolean
    items: InitiateTransferRequest[]
    rowErrors: RowError[]
    sizeError?: string
  }) => {
    if (result.sizeError) {
      setBatchSizeError(result.sizeError)
      setBatchRowErrors([])
      setBatchReview(null)
      return
    }
    if (!result.success) {
      setBatchRowErrors(result.rowErrors)
      setBatchSizeError(null)
      setBatchReview(null)
      return
    }
    setBatchRowErrors([])
    setBatchSizeError(null)
    setBatchReview(result.items)
  }

  const onBatchFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null
    setBatchFile(file)
    resetBatchValidation()
    if (!file) return
    const text = await readFileAsText(file)
    applyBatchValidation(parseBatchTransferCsv(text))
  }

  const onBatchTextChange = (value: string) => {
    setBatchText(value)
    resetBatchValidation()
  }

  const onPreviewBatchJson = () => {
    applyBatchValidation(validateBatchTransferJson(batchText))
  }

  const onConfirmSubmitBatch = async () => {
    if (!batchReview) return
    setIsSubmittingBatch(true)
    setError(null)
    try {
      const submitted = (await client.batchTransfer({ transfers: batchReview })).map(
        stampSubmission,
      )
      mergeRecords(submitted)
      setAwaitingBatch(
        submitted
          .filter((record) => !isTerminalTransferState(record.status))
          .map((record) => record.purchaseId),
      )
      resetBatchValidation()
      setBatchText('')
      setBatchFile(null)
      if (batchFileInputRef.current) batchFileInputRef.current.value = ''
    } catch (reason) {
      setError(toErrorMessage(reason))
    } finally {
      setIsSubmittingBatch(false)
    }
  }

  const batchSummary = useMemo(() => {
    if (!batchReview) return null
    const totalAmount = batchReview.reduce((sum, item) => sum + item.amount, 0)
    const destinations = Array.from(new Set(batchReview.map((item) => item.toAddress)))
    return { count: batchReview.length, totalAmount, destinations }
  }, [batchReview])

  const fetchStatus = async () => {
    if (!statusPurchaseId.trim()) {
      setError('Enter a purchase ID to fetch transfer status.')
      return
    }

    setIsFetchingStatus(true)
    setError(null)
    try {
      const purchaseId = statusPurchaseId.trim()
      const record = await client.getTransferStatus(purchaseId)
      observedRef.current.add(purchaseId)
      mergeRecord(record)
    } catch (reason) {
      setError(toErrorMessage(reason))
    } finally {
      setIsFetchingStatus(false)
    }
  }

  const terminalIds = useMemo(
    () =>
      new Set(
        records
          .filter((record) => isTerminalTransferState(record.status))
          .map((record) => record.purchaseId),
      ),
    [records],
  )

  // Clear the "awaiting confirmation" indicators once the underlying transfers
  // reach a terminal state.
  useEffect(() => {
    if (awaitingSingle && terminalIds.has(awaitingSingle)) {
      setAwaitingSingle(null)
    }
    if (awaitingBatch.some((id) => terminalIds.has(id))) {
      setAwaitingBatch((previous) => previous.filter((id) => !terminalIds.has(id)))
    }
  }, [awaitingSingle, awaitingBatch, terminalIds])

  const singleAwaitingRecord = awaitingSingle
    ? records.find((record) => record.purchaseId === awaitingSingle)
    : undefined

  const stuckCount = useMemo(
    () =>
      inFlightRecords.filter(
        (record) =>
          buildStatusView(withLocalState(record), now).staleness !== 'fresh',
      ).length,
    [inFlightRecords, now, withLocalState],
  )

  return (
    <div className="corporate-card p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Stellar Transfer Center</h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Initiate blockchain transfers, track status, and monitor on-chain confirmation history.
          </p>
        </div>
        <div className="rounded-full bg-blue-100 dark:bg-blue-900/40 p-3">
          <Wallet className="text-corporate-blue" size={20} />
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-900/20 dark:border-red-800 p-3 text-sm text-red-700 dark:text-red-300 flex items-start gap-2">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <section className="space-y-4 rounded-xl border border-gray-200 p-4 dark:border-gray-800" aria-labelledby="transfer-history-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 id="transfer-history-title" className="font-semibold text-gray-900 dark:text-white">Transfer History</h3>
            <p className="text-xs text-gray-500 dark:text-gray-400">Browse transfers for your company.</p>
          </div>
          <span className="text-xs text-gray-500 dark:text-gray-400">{historyTotal} total</span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
          <label className="text-sm text-gray-700 dark:text-gray-300">
            <span className="mb-1 block">Search</span>
            <input
              value={historySearch}
              onChange={(event) => { setHistorySearch(event.target.value); setHistoryPage(1) }}
              placeholder="Purchase ID, transaction hash, wallet"
              className="w-full rounded-lg border border-gray-200 bg-gray-50 p-2 dark:border-gray-700 dark:bg-gray-900"
            />
          </label>
          <label className="text-sm text-gray-700 dark:text-gray-300">
            <span className="mb-1 block">Status</span>
            <select
              value={historyStatus}
              onChange={(event) => { setHistoryStatus(event.target.value); setHistoryPage(1) }}
              className="w-full rounded-lg border border-gray-200 bg-gray-50 p-2 dark:border-gray-700 dark:bg-gray-900"
            >
              <option value="">All statuses</option>
              {['FAILED', 'SUBMITTED', 'PENDING', 'CONFIRMED'].map((status) => (
                <option key={status} value={status}>{status}</option>
              ))}
            </select>
          </label>
          <label className="text-sm text-gray-700 dark:text-gray-300">
            <span className="mb-1 block">Wallet address</span>
            <input
              value={historyWalletAddress}
              onChange={(event) => { setHistoryWalletAddress(event.target.value); setHistoryPage(1) }}
              placeholder="From or to address"
              className="w-full rounded-lg border border-gray-200 bg-gray-50 p-2 dark:border-gray-700 dark:bg-gray-900"
            />
          </label>
          <label className="text-sm text-gray-700 dark:text-gray-300">
            <span className="mb-1 block">From date</span>
            <input
              type="date"
              value={historyFromDate}
              onChange={(event) => { setHistoryFromDate(event.target.value); setHistoryPage(1) }}
              className="w-full rounded-lg border border-gray-200 bg-gray-50 p-2 dark:border-gray-700 dark:bg-gray-900"
            />
          </label>
          <label className="text-sm text-gray-700 dark:text-gray-300">
            <span className="mb-1 block">To date</span>
            <input
              type="date"
              value={historyToDate}
              onChange={(event) => { setHistoryToDate(event.target.value); setHistoryPage(1) }}
              className="w-full rounded-lg border border-gray-200 bg-gray-50 p-2 dark:border-gray-700 dark:bg-gray-900"
            />
          </label>
        </div>

        {historyError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{historyError}</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">
                <th className="py-2 pr-3">Purchase ID</th>
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Amount</th>
                <th className="py-2 pr-3">From / To</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Transaction</th>
              </tr>
            </thead>
            <tbody>
              {isLoadingHistory ? (
                <tr><td colSpan={6} className="py-5 text-center text-gray-500">Loading transfer history…</td></tr>
              ) : historyRecords.length === 0 ? (
                <tr><td colSpan={6} className="py-5 text-center text-gray-500">No matching transfers.</td></tr>
              ) : historyRecords.map((record) => (
                <tr key={record.id} className="border-b border-gray-100 dark:border-gray-800">
                  <td className="py-3 pr-3 font-medium text-gray-900 dark:text-white">{record.purchaseId}</td>
                  <td className="py-3 pr-3">{record.initiatedAt ? new Date(record.initiatedAt).toLocaleDateString() : '—'}</td>
                  <td className="py-3 pr-3">{record.amount.toLocaleString()} tCO₂</td>
                  <td className="max-w-56 py-3 pr-3 text-xs">
                    <div className="truncate" title={record.fromAddress || undefined}>From: {record.fromAddress || '—'}</div>
                    <div className="truncate" title={record.toAddress || undefined}>To: {record.toAddress || '—'}</div>
                  </td>
                  <td className="py-3 pr-3"><StatusPill record={record} now={now} /></td>
                  <td className="py-3">
                    {record.transactionHash ? (
                      <a href={getStellarExplorerUrl(record.transactionHash)} target="_blank" rel="noopener noreferrer" className="text-corporate-blue hover:underline">
                        {record.transactionHash.slice(0, 12)}…
                      </a>
                    ) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-gray-500 dark:text-gray-400">Page {historyPage} of {Math.max(historyTotalPages, 1)}</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => setHistoryPage((page) => Math.max(1, page - 1))} disabled={historyPage <= 1 || isLoadingHistory} className="corporate-btn-secondary px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">Previous</button>
            <button type="button" onClick={() => setHistoryPage((page) => Math.min(historyTotalPages, page + 1))} disabled={historyPage >= historyTotalPages || isLoadingHistory} className="corporate-btn-secondary px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">Next</button>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <form onSubmit={submitSingle} className="space-y-3 rounded-xl border border-gray-200 dark:border-gray-800 p-4">
          <div className="font-semibold text-gray-900 dark:text-white">Single Transfer</div>
          <LabeledInput
            label="Purchase ID"
            value={singleTransfer.purchaseId}
            onChange={(value) => setSingleTransfer((previous) => ({ ...previous, purchaseId: value }))}
            required
          />
          <LabeledInput
            label="Company ID"
            value={singleTransfer.companyId}
            onChange={(value) => setSingleTransfer((previous) => ({ ...previous, companyId: value }))}
            required
          />
          <LabeledInput
            label="Project ID"
            value={singleTransfer.projectId}
            onChange={(value) => setSingleTransfer((previous) => ({ ...previous, projectId: value }))}
            required
          />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <LabeledInput
              label="Amount"
              type="number"
              min={1}
              value={String(singleTransfer.amount)}
              onChange={(value) =>
                setSingleTransfer((previous) => ({ ...previous, amount: Math.max(1, Number(value) || 1) }))
              }
              required
            />
            <LabeledInput
              label="Contract ID"
              value={singleTransfer.contractId}
              onChange={(value) => setSingleTransfer((previous) => ({ ...previous, contractId: value }))}
              required
            />
          </div>
          <LabeledInput
            label="From Address"
            value={singleTransfer.fromAddress}
            onChange={(value) => setSingleTransfer((previous) => ({ ...previous, fromAddress: value }))}
            required
          />
          <LabeledInput
            label="To Address"
            value={singleTransfer.toAddress}
            onChange={(value) => setSingleTransfer((previous) => ({ ...previous, toAddress: value }))}
            required
          />
          <button disabled={isSubmittingSingle} type="submit" className="corporate-btn-primary w-full py-2.5">
            <Send size={16} className="mr-2" />
            {isSubmittingSingle ? 'Submitting...' : 'Initiate Transfer'}
          </button>
          {awaitingSingle && (
            <AwaitingConfirmationNotice
              purchaseIds={[awaitingSingle]}
              record={singleAwaitingRecord}
              now={now}
              withLocalState={withLocalState}
            />
          )}
        </form>

        <div className="space-y-3 rounded-xl border border-gray-200 dark:border-gray-800 p-4">
          <div className="font-semibold text-gray-900 dark:text-white">Batch Transfers</div>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Upload a CSV of transfers (up to 100 per batch), or use raw JSON as an advanced option.
          </p>

          <input
            ref={batchFileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => void onBatchFileSelected(event)}
            className="text-sm"
            aria-label="Batch transfer CSV file"
          />

          <button
            type="button"
            className="text-xs text-corporate-blue hover:underline"
            onClick={() => setShowAdvancedJson((prev) => !prev)}
          >
            {showAdvancedJson ? 'Hide advanced JSON input' : 'Advanced: paste raw JSON instead'}
          </button>

          {showAdvancedJson && (
            <div className="space-y-2">
              <textarea
                value={batchText}
                onChange={(event) => onBatchTextChange(event.target.value)}
                placeholder="[{&quot;purchaseId&quot;:&quot;order-101&quot;,&quot;companyId&quot;:&quot;corp_001&quot;,...}]"
                className="w-full min-h-52 p-3 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg text-sm font-mono"
              />
              <button type="button" className="corporate-btn-secondary w-full py-2 text-sm" onClick={onPreviewBatchJson}>
                Preview Batch
              </button>
            </div>
          )}

          {batchSizeError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              {batchSizeError}
            </div>
          )}

          {batchRowErrors.length > 0 && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300 space-y-1">
              {batchRowErrors.map((rowError) => (
                <div key={rowError.index}>
                  {rowError.index >= 0 ? `Row ${rowError.index + 1}: ` : ''}
                  {rowError.message}
                </div>
              ))}
            </div>
          )}

          {batchSummary && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-200 space-y-1">
              <div className="font-medium">Review before submitting</div>
              <div>{batchSummary.count} transfer(s) · total amount {batchSummary.totalAmount.toLocaleString()}</div>
              <div className="text-xs">
                Destinations: {batchSummary.destinations.map((d) => `${d.slice(0, 6)}…${d.slice(-4)}`).join(', ')}
              </div>
              <button
                type="button"
                disabled={isSubmittingBatch}
                onClick={() => void onConfirmSubmitBatch()}
                className="corporate-btn-primary w-full py-2.5 mt-2"
              >
                <Send size={16} className="mr-2" />
                {isSubmittingBatch ? 'Sending Batch...' : 'Confirm & Submit Batch'}
              </button>
            </div>
          )}

          {awaitingBatch.length > 0 && (
            <AwaitingConfirmationNotice
              purchaseIds={awaitingBatch}
              record={records.find((record) => record.purchaseId === awaitingBatch[0])}
              now={now}
              withLocalState={withLocalState}
            />
          )}
        </div>
      </div>

      <div className="rounded-xl border border-gray-200 dark:border-gray-800 p-4 space-y-3">
        <div className="font-semibold text-gray-900 dark:text-white">Transfer Status Lookup</div>
        <div className="flex flex-col md:flex-row gap-3">
          <input
            value={statusPurchaseId}
            onChange={(event) => setStatusPurchaseId(event.target.value)}
            placeholder="Enter purchase ID"
            className="flex-1 p-2.5 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg"
          />
          <button
            type="button"
            disabled={isFetchingStatus}
            onClick={fetchStatus}
            className="corporate-btn-secondary py-2.5 px-4"
          >
            <RefreshCcw size={16} className="mr-2" />
            {isFetchingStatus ? 'Checking...' : 'Check Status'}
          </button>
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="font-semibold text-gray-900 dark:text-white">On-Chain Activity</div>
          <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-gray-400">
            <span className="flex items-center gap-1">
              <Activity size={14} />
              {inFlightPurchaseIds.length} unconfirmed transfer(s)
            </span>
            {stuckCount > 0 && (
              <span className="flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
                <AlertTriangle size={14} />
                {stuckCount} possibly stuck
              </span>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-700">
                <th className="pb-2 pr-2">Purchase ID</th>
                <th className="pb-2 pr-2">Amount</th>
                <th className="pb-2 pr-2">Status</th>
                <th className="pb-2 pr-2">Transaction</th>
                <th className="pb-2 pr-2">Error</th>
              </tr>
            </thead>
            <tbody>
              {records.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-4 text-gray-500 dark:text-gray-400">
                    No transfer activity yet.
                  </td>
                </tr>
              )}
              {records.map((record) => (
                <tr key={record.purchaseId} className="border-b border-gray-100 dark:border-gray-800">
                  <td className="py-3 pr-2 font-medium text-gray-900 dark:text-white">{record.purchaseId}</td>
                  <td className="py-3 pr-2">{record.amount.toLocaleString()} tCO2</td>
                  <td className="py-3 pr-2">
                    <StatusPill record={withLocalState(record)} now={now} />
                  </td>
                  <td className="py-3 pr-2">
                    {record.transactionHash ? (
                      <a
                        href={getStellarExplorerUrl(record.transactionHash)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-corporate-blue hover:underline"
                      >
                        {record.transactionHash.slice(0, 12)}...
                      </a>
                    ) : (
                      <span className="text-gray-500">N/A</span>
                    )}
                  </td>
                  <td className="py-3 pr-2 text-red-600 dark:text-red-400">{record.errorMessage ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

/**
 * Inline indicator that keeps a just-submitted transfer visible on the form
 * that started it, so the submit control never reverts to a neutral idle state
 * while the transfer is still unconfirmed on-chain (FE-069).
 */
function AwaitingConfirmationNotice({
  purchaseIds,
  record,
  now,
  withLocalState,
}: {
  purchaseIds: string[]
  record?: TransferRecord
  now: number
  withLocalState: (record: TransferRecord) => TransferRecord
}) {
  const view = record ? buildStatusView(withLocalState(record), now) : null
  const stuck = view?.staleness !== 'fresh' && view != null

  const tone = stuck
    ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300'
    : 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-300'

  const subject =
    purchaseIds.length === 1
      ? purchaseIds[0]
      : `${purchaseIds.length} transfers`

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${tone}`}
    >
      {stuck ? (
        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
      ) : (
        <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin" />
      )}
      <span>
        <span className="font-medium">
          {stuck
            ? 'Submitted — still unconfirmed'
            : 'Submitted — awaiting on-chain confirmation'}
        </span>
        {': '}
        {subject}
        {view?.elapsedLabel ? ` · ${view.elapsedLabel} elapsed` : ''}
      </span>
    </div>
  )
}

/**
 * Status pill with a visually distinct treatment per confirmation state, an
 * elapsed-time readout for non-terminal transfers, and an amber → red
 * escalation once a transfer has been unconfirmed past the stuck threshold
 * (FE-069).
 */
function StatusPill({ record, now }: { record: TransferRecord; now?: number }) {
  const view = buildStatusView(record, now ?? Date.now())

  if (view.status === 'CONFIRMED') {
    return (
      <span
        title={view.description}
        aria-label={view.description}
        className="inline-flex items-center gap-1 rounded-full bg-green-100 dark:bg-green-900/20 text-green-700 dark:text-green-300 px-2 py-1 text-xs font-medium"
      >
        <CheckCircle2 size={12} />
        Confirmed
      </span>
    )
  }

  if (view.status === 'FAILED') {
    return (
      <span
        title={view.description}
        aria-label={view.description}
        className="inline-flex items-center gap-1 rounded-full bg-red-100 dark:bg-red-900/20 text-red-700 dark:text-red-300 px-2 py-1 text-xs font-medium"
      >
        <AlertTriangle size={12} />
        Failed
      </span>
    )
  }

  // Non-terminal. SUBMITTED reads as calm/blue and in-motion; PENDING is amber;
  // either escalates to red once it crosses the stuck threshold.
  const isStuck = view.staleness !== 'fresh'

  const tone = isStuck
    ? 'bg-red-100 dark:bg-red-900/20 text-red-700 dark:text-red-300 ring-1 ring-red-400/60'
    : view.status === 'SUBMITTED'
      ? 'bg-blue-100 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
      : 'bg-yellow-100 dark:bg-yellow-900/20 text-yellow-800 dark:text-yellow-300'

  const Icon = isStuck ? AlertTriangle : view.status === 'SUBMITTED' ? Loader2 : Clock

  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <span
        title={view.description}
        aria-label={view.description}
        className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ${tone}`}
      >
        <Icon
          size={12}
          className={!isStuck && view.status === 'SUBMITTED' ? 'animate-spin' : undefined}
        />
        {view.elapsedLabel ? `${view.label} — ${view.elapsedLabel}` : view.label}
      </span>
      {isStuck && (
        <span className="text-[10px] font-medium text-red-600 dark:text-red-400">
          {view.staleness === 'severely-stuck'
            ? 'Likely stuck — investigate'
            : 'Taking longer than expected'}
        </span>
      )}
    </span>
  )
}

interface LabeledInputProps {
  label: string
  value: string
  onChange: (value: string) => void
  required?: boolean
  type?: string
  min?: number
}

function LabeledInput({
  label,
  value,
  onChange,
  required = false,
  type = 'text',
  min,
}: LabeledInputProps) {
  return (
    <label className="block text-sm text-gray-700 dark:text-gray-300">
      <span className="mb-1 block">{label}</span>
      <input
        required={required}
        type={type}
        min={min}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full p-2.5 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg"
      />
    </label>
  )
}
