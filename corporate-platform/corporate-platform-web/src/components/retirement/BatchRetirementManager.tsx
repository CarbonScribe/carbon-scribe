'use client'

import { ChangeEvent, useEffect, useRef, useState } from 'react'
import {
  CheckCircle,
  Download,
  FileSpreadsheet,
  Layers,
  RefreshCcw,
  Upload,
  XCircle,
} from 'lucide-react'
import { authorizedFetch } from '@/lib/api/authorizedFetch'
import { retirementBatchService } from '@/services/retirement-batch.service'
import { retirementService } from '@/services/retirement.service'
import { buildBatchCsvTemplate, buildBatchItemRows, buildFailedItemsCsv, parseBatchCsv } from '@/lib/retirement/batchCsv'
import type { BatchItemRow, BatchRetirement, BatchStatus } from '@/types/retirement-batch'

const STATUS_LABELS: Record<BatchStatus, string> = {
  pending: 'Pending',
  processing: 'Processing',
  completed: 'Completed',
  partially_failed: 'Partially Failed',
  failed: 'Failed',
}

const STATUS_CLASSES: Record<BatchStatus, string> = {
  pending: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  processing: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  completed: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
  partially_failed: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  failed: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(file)
  })
}

function downloadTextFile(filename: string, content: string, mime = 'text/csv') {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export default function BatchRetirementManager() {
  const [batches, setBatches] = useState<BatchRetirement[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  const [batchName, setBatchName] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ReturnType<typeof parseBatchCsv> | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [selectedBatch, setSelectedBatch] = useState<BatchRetirement | null>(null)
  const [onlyFailed, setOnlyFailed] = useState(false)

  const loadBatches = async () => {
    setLoading(true)
    setError(null)
    const response = await retirementBatchService.listBatches()
    if (!response.success) {
      setError(response.error || 'Unable to load batch retirements.')
      setBatches([])
      setLoading(false)
      return
    }
    setBatches(response.data || [])
    setLoading(false)
  }

  useEffect(() => {
    void loadBatches()
  }, [])

  const onFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0] ?? null
    setFile(selected)
    setError(null)
    setPreview(null)
    if (!selected) return

    const text = await readFileAsText(selected)
    setPreview(parseBatchCsv(text))
  }

  const resetUploadForm = () => {
    setBatchName('')
    setFile(null)
    setPreview(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const onSubmitBatch = async () => {
    if (!file || !preview) return
    if (!batchName.trim()) {
      setError('Provide a name for this batch.')
      return
    }
    if (preview.hasErrors) {
      setError('Fix the highlighted rows before submitting this batch.')
      return
    }

    setSubmitting(true)
    setError(null)
    setSuccessMessage(null)

    const response = await retirementBatchService.uploadBatchCsv(file, batchName.trim())
    if (!response.success) {
      setError(response.error || 'Failed to submit batch retirement.')
      setSubmitting(false)
      return
    }

    setSuccessMessage(`Batch "${batchName.trim()}" submitted.`)
    resetUploadForm()
    await loadBatches()
    setSubmitting(false)
  }

  const openBatch = async (id: string) => {
    setError(null)
    const response = await retirementBatchService.getBatch(id)
    if (!response.success || !response.data) {
      setError(response.error || 'Unable to load batch details.')
      return
    }
    setSelectedBatch(response.data)
    setOnlyFailed(false)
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

  if (selectedBatch) {
    const itemRows: BatchItemRow[] = buildBatchItemRows(
      selectedBatch.items,
      selectedBatch.errorLog,
      selectedBatch.retirementIds,
    )
    const visibleRows = onlyFailed ? itemRows.filter((r) => r.status === 'failed') : itemRows

    return (
      <div className="corporate-card p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">{selectedBatch.name}</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {selectedBatch.completedItems} of {selectedBatch.totalItems} succeeded
              {selectedBatch.failedItems > 0 ? ` · ${selectedBatch.failedItems} failed` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${STATUS_CLASSES[selectedBatch.status]}`}>
              {STATUS_LABELS[selectedBatch.status]}
            </span>
            <button type="button" className="corporate-btn-secondary text-sm px-3 py-2" onClick={() => setSelectedBatch(null)}>
              Back to Batches
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between mb-3">
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            <input type="checkbox" checked={onlyFailed} onChange={(e) => setOnlyFailed(e.target.checked)} />
            Show failed items only
          </label>
          {selectedBatch.failedItems > 0 && (
            <button
              type="button"
              className="corporate-btn-secondary text-sm px-3 py-2 flex items-center gap-1.5"
              onClick={() => downloadTextFile(`${selectedBatch.name}-failed-items.csv`, buildFailedItemsCsv(itemRows))}
            >
              <Download size={14} />
              Export Failed Items
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-800">
                <th className="py-2 pr-4">Credit</th>
                <th className="py-2 pr-4">Amount</th>
                <th className="py-2 pr-4">Purpose</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Detail</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.index} className="border-b border-gray-100 dark:border-gray-800/60">
                  <td className="py-2 pr-4 font-mono text-xs">{row.creditId}</td>
                  <td className="py-2 pr-4">{row.amount.toLocaleString()} tCO₂</td>
                  <td className="py-2 pr-4">{row.purpose}</td>
                  <td className="py-2 pr-4">
                    {row.status === 'success' ? (
                      <span className="flex items-center gap-1 text-green-700 dark:text-green-400">
                        <CheckCircle size={14} /> Success
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 text-red-700 dark:text-red-400">
                        <XCircle size={14} /> Failed
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-4">
                    {row.status === 'success' && row.retirementId ? (
                      <button
                        type="button"
                        className="text-corporate-blue hover:underline text-xs"
                        onClick={() => void downloadCertificate(row.retirementId as string)}
                      >
                        Download certificate
                      </button>
                    ) : (
                      <span className="text-xs text-red-600 dark:text-red-400">{row.error}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {visibleRows.length === 0 && (
            <div className="text-sm text-gray-500 dark:text-gray-400 py-6 text-center">No items to show.</div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="corporate-card p-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Batch Retirement</h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Retire many credits at once by uploading a CSV file.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="corporate-btn-secondary text-sm px-3 py-2 flex items-center gap-1.5"
            onClick={() => downloadTextFile('batch-retirement-template.csv', buildBatchCsvTemplate())}
          >
            <FileSpreadsheet size={14} />
            Download Template
          </button>
          <button type="button" className="corporate-btn-secondary text-sm px-3 py-2" onClick={() => void loadBatches()}>
            <RefreshCcw size={14} className="mr-2" />
            Refresh
          </button>
        </div>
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

      <div className="rounded-xl border border-gray-200 dark:border-gray-800 p-4 mb-6 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <input
            value={batchName}
            onChange={(e) => setBatchName(e.target.value)}
            placeholder="Batch name"
            className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm"
          />
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => void onFileSelected(e)}
            className="text-sm"
          />
        </div>

        {preview && (
          <div>
            <div className="text-sm text-gray-700 dark:text-gray-300 mb-2">
              {preview.validItems.length} of {preview.rows.length} rows are valid
              {preview.hasErrors && ' — fix the highlighted rows below before submitting'}
            </div>
            <div className="overflow-x-auto max-h-56 overflow-y-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-gray-500 dark:text-gray-400">
                    <th className="py-1 pr-3">Line</th>
                    <th className="py-1 pr-3">Credit</th>
                    <th className="py-1 pr-3">Amount</th>
                    <th className="py-1 pr-3">Purpose</th>
                    <th className="py-1 pr-3">Issue</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.line} className={row.error ? 'bg-red-50 dark:bg-red-900/10' : ''}>
                      <td className="py-1 pr-3">{row.line}</td>
                      <td className="py-1 pr-3 font-mono">{row.creditId || '—'}</td>
                      <td className="py-1 pr-3">{Number.isFinite(row.amount) ? row.amount : '—'}</td>
                      <td className="py-1 pr-3">{row.purpose || '—'}</td>
                      <td className="py-1 pr-3 text-red-600 dark:text-red-400">{row.error ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <button
          type="button"
          className="corporate-btn-primary px-4 py-2 text-sm flex items-center gap-1.5"
          onClick={() => void onSubmitBatch()}
          disabled={!file || !preview || preview.hasErrors || submitting}
        >
          <Upload size={14} />
          {submitting ? 'Submitting...' : 'Submit Batch'}
        </button>
      </div>

      <div className="space-y-3">
        {loading ? (
          <div className="text-sm text-gray-600 dark:text-gray-400">Loading batches...</div>
        ) : batches.length === 0 ? (
          <div className="text-sm text-gray-600 dark:text-gray-400">No batch retirements submitted yet.</div>
        ) : (
          batches.map((batch) => (
            <button
              key={batch.id}
              type="button"
              onClick={() => void openBatch(batch.id)}
              className="w-full text-left rounded-xl border border-gray-200 dark:border-gray-800 p-4 bg-white/50 dark:bg-gray-900/40 hover:border-corporate-blue transition-colors"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Layers size={14} className="text-corporate-blue" />
                    {batch.name}
                  </div>
                  <div className="text-xs text-gray-500 dark:text-gray-500 mt-1">
                    {batch.completedItems}/{batch.totalItems} succeeded
                    {batch.failedItems > 0 ? ` · ${batch.failedItems} failed` : ''} ·{' '}
                    {new Date(batch.createdAt).toLocaleString()}
                  </div>
                </div>
                <span className={`px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 ${STATUS_CLASSES[batch.status]}`}>
                  {STATUS_LABELS[batch.status]}
                </span>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
