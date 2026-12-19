import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import BatchRetirementManager from './BatchRetirementManager';
import { retirementBatchService } from '@/services/retirement-batch.service';
import type { BatchRetirement } from '@/types/retirement-batch';

vi.mock('@/services/retirement-batch.service', () => ({
  retirementBatchService: {
    listBatches: vi.fn(),
    getBatch: vi.fn(),
    createBatch: vi.fn(),
    uploadBatchCsv: vi.fn(),
  },
}));

const mockService = vi.mocked(retirementBatchService);

function buildBatch(overrides: Partial<BatchRetirement> = {}): BatchRetirement {
  return {
    id: 'batch-1',
    companyId: 'c1',
    createdBy: 'user-1',
    name: 'Q1 Offsets',
    items: [
      { creditId: 'credit-1', amount: 100, purpose: 'scope1' },
      { creditId: 'credit-2', amount: 50, purpose: 'corporate' },
    ],
    status: 'completed',
    totalItems: 2,
    completedItems: 2,
    failedItems: 0,
    retirementIds: ['ret-1', 'ret-2'],
    errorLog: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('BatchRetirementManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders a status badge per batch in the list', async () => {
    mockService.listBatches.mockResolvedValue({
      success: true,
      data: [
        buildBatch({ id: 'b1', name: 'Completed Batch', status: 'completed' }),
        buildBatch({
          id: 'b2',
          name: 'Partial Batch',
          status: 'partially_failed',
          completedItems: 1,
          failedItems: 1,
        }),
        buildBatch({ id: 'b3', name: 'Failed Batch', status: 'failed', completedItems: 0, failedItems: 2 }),
      ],
    });

    render(<BatchRetirementManager />);

    expect(await screen.findByText('Completed Batch')).toBeInTheDocument();
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Partially Failed')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('shows the per-item table with failures when a partially-failed batch is opened, and filters to failed-only', async () => {
    const batch = buildBatch({
      id: 'b2',
      name: 'Partial Batch',
      status: 'partially_failed',
      completedItems: 1,
      failedItems: 1,
      retirementIds: ['ret-1'],
      errorLog: [{ index: 1, creditId: 'credit-2', error: 'Insufficient balance' }],
    });

    mockService.listBatches.mockResolvedValue({ success: true, data: [batch] });
    mockService.getBatch.mockResolvedValue({ success: true, data: batch });

    render(<BatchRetirementManager />);

    fireEvent.click(await screen.findByText('Partial Batch'));

    await waitFor(() => expect(screen.getByText('Insufficient balance')).toBeInTheDocument());
    expect(screen.getByText('credit-1')).toBeInTheDocument();
    expect(screen.getByText('credit-2')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/show failed items only/i));

    expect(screen.queryByText('credit-1')).not.toBeInTheDocument();
    expect(screen.getByText('credit-2')).toBeInTheDocument();
  });

  it('previews a selected CSV file and flags invalid rows before allowing submission', async () => {
    mockService.listBatches.mockResolvedValue({ success: true, data: [] });

    render(<BatchRetirementManager />);
    await screen.findByText(/no batch retirements submitted yet/i);

    const csvContent = 'creditId,amount,purpose\ncredit-1,100,scope1\n,5,not-a-purpose';
    const file = new File([csvContent], 'batch.csv', { type: 'text/csv' });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(screen.getByText(/1 of 2 rows are valid/i)).toBeInTheDocument());

    const submitButton = screen.getByRole('button', { name: /submit batch/i });
    expect(submitButton).toBeDisabled();
    expect(mockService.uploadBatchCsv).not.toHaveBeenCalled();
  });
});
