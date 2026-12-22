import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import HealthCheckConfigurator from './HealthCheckConfigurator';
import { useStore } from '@/lib/store/store';
import type { HealthCheckConfig } from '@/lib/store/health/health.types';
import type { User } from '@/lib/store/auth/auth.types';

const adminUser: User = {
  id: 'user-1',
  email: 'admin@example.com',
  full_name: 'Admin User',
  organization: 'CarbonScribe',
  role: 'admin',
  email_verified: true,
  is_active: true,
};

const defaultHealthState = {
  isAuthenticated: true,
  user: adminUser,
  healthCheckConfig: null as HealthCheckConfig | null,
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
  fetchHealthCheckConfig: vi.fn(),
  updateHealthCheckConfig: vi.fn(),
};

function resetStore(stateOverrides = {}) {
  useStore.setState({
    ...defaultHealthState,
    ...stateOverrides,
  } as Partial<ReturnType<typeof useStore.getState>>);
}

const savedConfig: HealthCheckConfig = {
  id: 'config-1',
  serviceName: 'carbon-scribe-project-portal',
  intervalSeconds: 90,
  timeoutSeconds: 15,
  retries: 4,
};

describe('HealthCheckConfigurator', () => {
  beforeEach(() => {
    resetStore();
  });

  it('shows an admin-required message when the user is not an admin', () => {
    resetStore({ user: { ...adminUser, role: 'viewer' } });

    render(<HealthCheckConfigurator />);

    expect(screen.getByText(/admin access required/i)).toBeVisible();
  });

  it('loads the current configuration on mount', () => {
    const fetchHealthCheckConfig = vi.fn();
    resetStore({ fetchHealthCheckConfig });

    render(<HealthCheckConfigurator />);

    expect(fetchHealthCheckConfig).toHaveBeenCalledWith('carbon-scribe-project-portal');
  });

  it('renders a loading skeleton while fetching', () => {
    resetStore({
      healthLoading: { ...defaultHealthState.healthLoading, isFetchingHealthCheckConfig: true },
    });

    const { container } = render(<HealthCheckConfigurator />);

    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
  });

  it('populates the form from the loaded configuration', () => {
    resetStore({ healthCheckConfig: savedConfig });

    render(<HealthCheckConfigurator />);

    expect(screen.getByDisplayValue('90')).toBeVisible();
    expect(screen.getByDisplayValue('15')).toBeVisible();
    expect(screen.getByDisplayValue('4')).toBeVisible();
  });

  it('blocks save and shows an inline error when the interval is too low', async () => {
    const updateHealthCheckConfig = vi.fn();
    resetStore({ healthCheckConfig: savedConfig, updateHealthCheckConfig });
    const user = userEvent.setup();

    render(<HealthCheckConfigurator />);

    const intervalInput = screen.getByLabelText(/check interval/i);
    await user.clear(intervalInput);
    await user.type(intervalInput, '5');
    await user.click(screen.getByRole('button', { name: /save configuration/i }));

    expect(screen.getByText(/interval must be at least 10/i)).toBeVisible();
    expect(updateHealthCheckConfig).not.toHaveBeenCalled();
  });

  it('blocks save and shows an inline error when timeout is not less than the interval', async () => {
    const updateHealthCheckConfig = vi.fn();
    resetStore({ healthCheckConfig: savedConfig, updateHealthCheckConfig });
    const user = userEvent.setup();

    render(<HealthCheckConfigurator />);

    const timeoutInput = screen.getByLabelText(/timeout/i);
    await user.clear(timeoutInput);
    await user.type(timeoutInput, '90');
    await user.click(screen.getByRole('button', { name: /save configuration/i }));

    expect(screen.getByText(/timeout must be less than/i)).toBeVisible();
    expect(updateHealthCheckConfig).not.toHaveBeenCalled();
  });

  it('saves with the correct payload when the form is valid', async () => {
    const updateHealthCheckConfig = vi.fn().mockResolvedValue(true);
    resetStore({ healthCheckConfig: savedConfig, updateHealthCheckConfig });
    const user = userEvent.setup();

    render(<HealthCheckConfigurator />);

    await user.click(screen.getByRole('button', { name: /save configuration/i }));

    await waitFor(() => {
      expect(updateHealthCheckConfig).toHaveBeenCalledWith('carbon-scribe-project-portal', {
        intervalSeconds: 90,
        timeoutSeconds: 15,
        retries: 4,
      });
    });
  });

  it('disables the save button while saving', () => {
    resetStore({
      healthCheckConfig: savedConfig,
      healthLoading: { ...defaultHealthState.healthLoading, isSavingHealthCheckConfig: true },
    });

    render(<HealthCheckConfigurator />);

    expect(screen.getByRole('button', { name: /saving/i })).toBeDisabled();
  });
});
