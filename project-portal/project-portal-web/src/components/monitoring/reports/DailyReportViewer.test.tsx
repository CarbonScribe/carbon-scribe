import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import DailyReportViewer from './DailyReportViewer';
import { useStore } from '@/lib/store/store';
import type { DailyReport } from '@/lib/store/health/health.types';

const defaultHealthState = {
  dailyReports: [] as DailyReport[],
  healthLoading: {
    isFetchingStatus: false,
    isFetchingServices: false,
    isFetchingMetrics: false,
    isFetchingAlerts: false,
    isFetchingDependencies: false,
    isAcknowledgingAlert: false,
    isFetchingUptime: false,
    isFetchingMaintenance: false,
    isFetchingHealthCheckConfig: false,
    isSavingHealthCheckConfig: false,
    isFetchingDailyReports: false,
    isDownloadingDailyReport: false,
  },
  healthErrors: {
    status: null,
    services: null,
    metrics: null,
    alerts: null,
    dependencies: null,
    acknowledge: null,
    uptime: null,
    maintenance: null,
    healthCheckConfig: null,
    dailyReports: null,
  },
  fetchDailyReports: vi.fn(),
  downloadDailyReport: vi.fn(),
};

function resetStore(stateOverrides = {}) {
  useStore.setState({
    ...defaultHealthState,
    ...stateOverrides,
  } as Partial<ReturnType<typeof useStore.getState>>);
}

const NOW = new Date('2026-01-15T12:00:00Z');

const reports: DailyReport[] = [
  { id: 'report-today', date: '2026-01-15T00:00:00Z', sizeBytes: 2516582, status: 'healthy' },
  { id: 'report-yesterday', date: '2026-01-14T00:00:00Z', sizeBytes: 1024, status: 'degraded' },
];

describe('DailyReportViewer', () => {
  beforeEach(() => {
    vi.setSystemTime(NOW);
    resetStore();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('calls fetchDailyReports on mount', () => {
    const fetchDailyReports = vi.fn();
    resetStore({ fetchDailyReports });

    render(<DailyReportViewer />);

    expect(fetchDailyReports).toHaveBeenCalledTimes(1);
  });

  it('renders a loading skeleton while fetching', () => {
    resetStore({
      healthLoading: { ...defaultHealthState.healthLoading, isFetchingDailyReports: true },
    });

    const { container } = render(<DailyReportViewer />);

    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
  });

  it('renders an empty state when there are no reports', () => {
    resetStore({ dailyReports: [] });

    render(<DailyReportViewer />);

    expect(screen.getByText(/no reports generated yet/i)).toBeVisible();
  });

  it('renders an error state with a retry affordance when the fetch fails', async () => {
    const fetchDailyReports = vi.fn();
    resetStore({
      healthErrors: { ...defaultHealthState.healthErrors, dailyReports: 'Network failure' },
      fetchDailyReports,
    });
    const user = userEvent.setup();

    render(<DailyReportViewer />);

    expect(screen.getByText(/network failure/i)).toBeVisible();
    fetchDailyReports.mockClear();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(fetchDailyReports).toHaveBeenCalledTimes(1);
  });

  it('renders real rows with actual dates and formatted sizes, not the hardcoded placeholder', () => {
    resetStore({ dailyReports: reports });

    render(<DailyReportViewer />);

    expect(screen.getByText('Today')).toBeVisible();
    expect(screen.getByText(/2\.4 MB/)).toBeVisible();
    expect(screen.getByText('Yesterday')).toBeVisible();
    expect(screen.getByText(/1\.0 KB/)).toBeVisible();
    expect(screen.queryByText(/2\.4 MB.*2\.4 MB/)).not.toBeInTheDocument();
  });

  it('downloads a report with a sensible filename when the download button is clicked', async () => {
    const downloadDailyReport = vi.fn();
    resetStore({ dailyReports: reports, downloadDailyReport });
    const user = userEvent.setup();

    render(<DailyReportViewer />);

    const buttons = screen.getAllByTitle('Download PDF');
    await user.click(buttons[0]);

    expect(downloadDailyReport).toHaveBeenCalledWith('report-today', 'daily-report-2026-01-15.json');
  });
});
