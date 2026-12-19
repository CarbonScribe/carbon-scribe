import { authorizedFetch } from '@/lib/api/authorizedFetch'
import { apiUrl } from '@/lib/api/api-url'
import { ApiResponse, apiClient } from './api-client'
import type { BatchRetirement, CreateBatchRetirementPayload } from '@/types/retirement-batch'

class RetirementBatchService {
  private normalizeResponse<T>(response: ApiResponse<T> | T): ApiResponse<T> {
    if (response && typeof response === 'object' && 'success' in response) {
      return response as ApiResponse<T>
    }
    return {
      success: true,
      data: response as T,
      timestamp: new Date().toISOString(),
    }
  }

  async createBatch(payload: CreateBatchRetirementPayload): Promise<ApiResponse<BatchRetirement>> {
    const response = await apiClient.post<BatchRetirement>('/retirement-batches', payload)
    return this.normalizeResponse(response)
  }

  async uploadBatchCsv(
    file: File,
    name: string,
    description?: string,
  ): Promise<ApiResponse<BatchRetirement>> {
    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('name', name)
      if (description) formData.append('description', description)

      const response = await authorizedFetch(apiUrl('/retirement-batches/csv'), {
        method: 'POST',
        body: formData,
      })

      const data = await response.json()
      if (!response.ok) {
        return {
          success: false,
          error: data?.message || data?.error || `Upload failed (${response.status})`,
        }
      }

      return this.normalizeResponse<BatchRetirement>(data)
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to upload batch CSV',
      }
    }
  }

  async listBatches(): Promise<ApiResponse<BatchRetirement[]>> {
    const response = await apiClient.get<BatchRetirement[]>('/retirement-batches')
    return this.normalizeResponse(response)
  }

  async getBatch(id: string): Promise<ApiResponse<BatchRetirement>> {
    const response = await apiClient.get<BatchRetirement>(`/retirement-batches/${encodeURIComponent(id)}`)
    return this.normalizeResponse(response)
  }
}

export const retirementBatchService = new RetirementBatchService()
export default RetirementBatchService
