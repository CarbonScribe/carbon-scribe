import { StateCreator } from 'zustand';
import type { HealthSlice } from './health.types';
import {
    fetchDetailedStatusApi,
    fetchServicesApi,
    fetchMetricsApi,
    fetchAlertsApi,
    acknowledgeAlertApi,
    fetchDependenciesApi,
    fetchUptimeApi,
    fetchMaintenanceScheduleApi,
    fetchHealthCheckConfigApi,
    updateHealthCheckConfigApi,
    fetchDailyReportsApi,
    downloadDailyReportApi,
} from './health.api';
import { AxiosError } from 'axios';
import { showSuccessToast, showErrorToast } from '@/lib/utils/toast';

const initialState = {
    detailedStatus: null,
    services: [],
    metrics: [],
    alerts: [],
    dependencies: [],
    uptimeStats: null,
    maintenanceEvents: [],
    healthCheckConfig: null,
    dailyReports: [],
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
};

function getErrorMessage(error: unknown): string {
    if (error instanceof AxiosError) {
        return error.response?.data?.error || error.message || 'An unexpected error occurred';
    }
    if (error instanceof Error) {
        return error.message;
    }
    return 'An unexpected error occurred';
}

export const createHealthSlice: StateCreator<HealthSlice> = (set, get) => ({
    ...initialState,

    fetchDetailedStatus: async () => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isFetchingStatus: true },
            healthErrors: { ...state.healthErrors, status: null },
        }));
        try {
            const data = await fetchDetailedStatusApi();
            set((state) => ({
                detailedStatus: data,
                healthLoading: { ...state.healthLoading, isFetchingStatus: false },
            }));
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isFetchingStatus: false },
                healthErrors: { ...state.healthErrors, status: getErrorMessage(error) },
            }));
        }
    },

    fetchServices: async () => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isFetchingServices: true },
            healthErrors: { ...state.healthErrors, services: null },
        }));
        try {
            const data = await fetchServicesApi();
            set((state) => ({
                services: data,
                healthLoading: { ...state.healthLoading, isFetchingServices: false },
            }));
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isFetchingServices: false },
                healthErrors: { ...state.healthErrors, services: getErrorMessage(error) },
            }));
        }
    },

    fetchMetrics: async (timeRange?: string) => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isFetchingMetrics: true },
            healthErrors: { ...state.healthErrors, metrics: null },
        }));
        try {
            const data = await fetchMetricsApi(timeRange);
            set((state) => ({
                metrics: data,
                healthLoading: { ...state.healthLoading, isFetchingMetrics: false },
            }));
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isFetchingMetrics: false },
                healthErrors: { ...state.healthErrors, metrics: getErrorMessage(error) },
            }));
        }
    },

    fetchAlerts: async () => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isFetchingAlerts: true },
            healthErrors: { ...state.healthErrors, alerts: null },
        }));
        try {
            const data = await fetchAlertsApi();
            set((state) => ({
                alerts: data,
                healthLoading: { ...state.healthLoading, isFetchingAlerts: false },
            }));
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isFetchingAlerts: false },
                healthErrors: { ...state.healthErrors, alerts: getErrorMessage(error) },
            }));
        }
    },

    fetchDependencies: async () => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isFetchingDependencies: true },
            healthErrors: { ...state.healthErrors, dependencies: null },
        }));
        try {
            const data = await fetchDependenciesApi();
            set((state) => ({
                dependencies: data,
                healthLoading: { ...state.healthLoading, isFetchingDependencies: false },
            }));
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isFetchingDependencies: false },
                healthErrors: { ...state.healthErrors, dependencies: getErrorMessage(error) },
            }));
        }
    },

    /**
     * Fetch uptime statistics from the API
     * Updates the uptimeStats state with the response
     */
    fetchUptimeStats: async () => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isFetchingUptime: true },
            healthErrors: { ...state.healthErrors, uptime: null },
        }));
        try {
            const data = await fetchUptimeApi();
            set((state) => ({
                uptimeStats: data,
                healthLoading: { ...state.healthLoading, isFetchingUptime: false },
            }));
        } catch (error) {
            const errorMessage = getErrorMessage(error);
            set((state) => ({
                healthLoading: { ...state.healthLoading, isFetchingUptime: false },
                healthErrors: { ...state.healthErrors, uptime: errorMessage },
            }));
            // Log error but don't throw - we want to handle gracefully
            console.error('Failed to fetch uptime stats:', errorMessage);
        }
    },

    acknowledgeAlert: async (id: string, adminId: string) => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isAcknowledgingAlert: true },
            healthErrors: { ...state.healthErrors, acknowledge: null },
        }));
        try {
            const updatedAlert = await acknowledgeAlertApi(id, adminId);
            set((state) => ({
                alerts: state.alerts.map((a) => (a.id === id ? updatedAlert : a)),
                healthLoading: { ...state.healthLoading, isAcknowledgingAlert: false },
            }));
            return true;
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isAcknowledgingAlert: false },
                healthErrors: { ...state.healthErrors, acknowledge: getErrorMessage(error) },
            }));
            return false;
        }
    },

    fetchMaintenanceSchedule: async () => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isFetchingMaintenance: true },
            healthErrors: { ...state.healthErrors, maintenance: null },
        }));
        try {
            const data = await fetchMaintenanceScheduleApi();
            set((state) => ({
                maintenanceEvents: data,
                healthLoading: { ...state.healthLoading, isFetchingMaintenance: false },
            }));
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isFetchingMaintenance: false },
                healthErrors: { ...state.healthErrors, maintenance: getErrorMessage(error) },
            }));
        }
    },

    fetchHealthCheckConfig: async (serviceId: string) => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isFetchingHealthCheckConfig: true },
            healthErrors: { ...state.healthErrors, healthCheckConfig: null },
        }));
        try {
            const config = await fetchHealthCheckConfigApi(serviceId);
            set((state) => ({
                healthCheckConfig: config,
                healthLoading: { ...state.healthLoading, isFetchingHealthCheckConfig: false },
            }));
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isFetchingHealthCheckConfig: false },
                healthErrors: { ...state.healthErrors, healthCheckConfig: getErrorMessage(error) },
            }));
        }
    },

    updateHealthCheckConfig: async (serviceId, update) => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isSavingHealthCheckConfig: true },
            healthErrors: { ...state.healthErrors, healthCheckConfig: null },
        }));
        try {
            const config = await updateHealthCheckConfigApi(serviceId, update);
            set((state) => ({
                healthCheckConfig: config,
                healthLoading: { ...state.healthLoading, isSavingHealthCheckConfig: false },
            }));
            showSuccessToast('Configuration saved');
            return true;
        } catch (error) {
            const errorMessage = getErrorMessage(error);
            set((state) => ({
                healthLoading: { ...state.healthLoading, isSavingHealthCheckConfig: false },
                healthErrors: { ...state.healthErrors, healthCheckConfig: errorMessage },
            }));
            showErrorToast('Failed to save configuration', { description: errorMessage });
            return false;
        }
    },

    fetchDailyReports: async () => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isFetchingDailyReports: true },
            healthErrors: { ...state.healthErrors, dailyReports: null },
        }));
        try {
            const reports = await fetchDailyReportsApi();
            set((state) => ({
                dailyReports: reports,
                healthLoading: { ...state.healthLoading, isFetchingDailyReports: false },
            }));
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isFetchingDailyReports: false },
                healthErrors: { ...state.healthErrors, dailyReports: getErrorMessage(error) },
            }));
        }
    },

    downloadDailyReport: async (id: string, filename: string) => {
        set((state) => ({
            healthLoading: { ...state.healthLoading, isDownloadingDailyReport: true },
        }));
        try {
            const blob = await downloadDailyReportApi(id);
            const url = window.URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(link);
            set((state) => ({
                healthLoading: { ...state.healthLoading, isDownloadingDailyReport: false },
            }));
            return true;
        } catch (error) {
            set((state) => ({
                healthLoading: { ...state.healthLoading, isDownloadingDailyReport: false },
            }));
            showErrorToast('Failed to download report', { description: getErrorMessage(error) });
            return false;
        }
    },

    clearHealthData: () => set({ ...initialState }),
});