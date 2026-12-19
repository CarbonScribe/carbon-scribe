import apiClient from '@/lib/api/apiClient';
import {
    SystemStatusSnapshot,
    ServiceHealthCheck,
    SystemMetric,
    SystemAlert,
    ServiceDependency,
    UptimeStat,
    MaintenanceEvent,
    HealthCheckConfig,
    HealthCheckConfigUpdate,
    DailyReport,
} from './health.types';

interface HealthCheckConfigDto {
    id: string;
    service_name: string;
    interval_seconds: number;
    timeout_seconds: number;
    retries: number;
}

function mapHealthCheckConfig(dto: HealthCheckConfigDto): HealthCheckConfig {
    return {
        id: dto.id,
        serviceName: dto.service_name,
        intervalSeconds: dto.interval_seconds,
        timeoutSeconds: dto.timeout_seconds,
        retries: dto.retries,
    };
}

export const fetchDetailedStatusApi = async (): Promise<SystemStatusSnapshot> => {
    const response = await apiClient.get<SystemStatusSnapshot>('/health/status/detailed');
    return response.data;
};

export const fetchServicesApi = async (): Promise<ServiceHealthCheck[]> => {
    const response = await apiClient.get<ServiceHealthCheck[]>('/health/services');
    return response.data;
};

export const fetchMetricsApi = async (timeRange?: string): Promise<SystemMetric[]> => {
    const url = timeRange ? `/health/metrics?timeRange=${timeRange}` : '/health/metrics';
    const response = await apiClient.get<SystemMetric[]>(url);
    return response.data;
};

export const fetchAlertsApi = async (): Promise<SystemAlert[]> => {
    const response = await apiClient.get<SystemAlert[]>('/health/alerts');
    return response.data;
};

export const acknowledgeAlertApi = async (id: string, adminId: string): Promise<SystemAlert> => {
    const response = await apiClient.post<SystemAlert>(`/health/alerts/${id}/acknowledge`, { adminId });
    return response.data;
};

export const fetchDependenciesApi = async (): Promise<ServiceDependency[]> => {
    const response = await apiClient.get<ServiceDependency[]>('/health/dependencies');
    return response.data;
};

/**
 * Fetch uptime statistics from the API
 * Returns an array of uptime stats for different periods (7d, 30d, 90d)
 */
export const fetchUptimeApi = async (): Promise<UptimeStat[]> => {
    const response = await apiClient.get<UptimeStat[]>('/health/uptime');
    return response.data;
};

/**
 * Fetch the scheduled maintenance calendar from the API.
 * NOTE: /health/maintenance is not yet implemented on project-portal-backend
 * (no route, model, or migration exists in internal/health as of this change).
 * This follows the naming convention of the sibling /health/* routes
 * (uptime, alerts, dependencies) and is tracked separately as a backend task.
 */
export const fetchMaintenanceScheduleApi = async (): Promise<MaintenanceEvent[]> => {
    const response = await apiClient.get<MaintenanceEvent[]>('/health/maintenance');
    return response.data;
};

/**
 * Fetch the health check configuration (interval, timeout, retries) for a
 * service from the API (#901).
 */
export const fetchHealthCheckConfigApi = async (serviceId: string): Promise<HealthCheckConfig> => {
    const response = await apiClient.get<HealthCheckConfigDto>(`/health/services/${serviceId}/config`);
    return mapHealthCheckConfig(response.data);
};

/**
 * Persist a service's health check configuration to the API (#901).
 */
export const updateHealthCheckConfigApi = async (
    serviceId: string,
    config: HealthCheckConfigUpdate
): Promise<HealthCheckConfig> => {
    const response = await apiClient.put<HealthCheckConfigDto>(`/health/services/${serviceId}/config`, {
        interval_seconds: config.intervalSeconds,
        timeout_seconds: config.timeoutSeconds,
        retries: config.retries,
    });
    return mapHealthCheckConfig(response.data);
};

interface DailyReportDto {
    id: string;
    date: string;
    size_bytes: number;
    status: string;
}

/**
 * List the most recent daily health reports (#902).
 */
export const fetchDailyReportsApi = async (): Promise<DailyReport[]> => {
    const response = await apiClient.get<DailyReportDto[]>('/health/reports/daily/list');
    return response.data.map((dto) => ({
        id: dto.id,
        date: dto.date,
        sizeBytes: dto.size_bytes,
        status: dto.status,
    }));
};

/**
 * Download a single daily report as an authenticated blob (#902).
 */
export const downloadDailyReportApi = async (id: string): Promise<Blob> => {
    const response = await apiClient.get(`/health/reports/daily/${id}/download`, {
        responseType: 'blob',
    });
    return response.data;
};