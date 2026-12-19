'use client';

import React, { useEffect, useState } from 'react';
import { useStore } from '@/lib/store/store';
import { Settings, Save, AlertCircle } from 'lucide-react';
import { HEALTH_CONSTANTS } from '@/lib/constants/health.constants';

const SERVICE_ID = HEALTH_CONSTANTS.GLOBAL_HEALTH_CHECK_SERVICE_ID;

interface FormErrors {
    interval?: string;
    timeout?: string;
    retries?: string;
}

function validate(interval: number, timeout: number, retries: number): FormErrors {
    const errors: FormErrors = {};
    if (!Number.isFinite(interval) || interval < 10) {
        errors.interval = 'Interval must be at least 10 seconds.';
    }
    if (!Number.isFinite(timeout) || timeout <= 0) {
        errors.timeout = 'Timeout must be greater than 0.';
    } else if (Number.isFinite(interval) && timeout >= interval) {
        errors.timeout = 'Timeout must be less than the check interval.';
    }
    if (!Number.isFinite(retries) || retries < 0 || retries > 10) {
        errors.retries = 'Retries must be between 0 and 10.';
    }
    return errors;
}

export default function HealthCheckConfigurator() {
    const isAdmin = useStore((state) => state.isAuthenticated && state.user?.role === 'admin');
    const healthCheckConfig = useStore((state) => state.healthCheckConfig);
    const isLoading = useStore((state) => state.healthLoading.isFetchingHealthCheckConfig);
    const isSaving = useStore((state) => state.healthLoading.isSavingHealthCheckConfig);
    const fetchHealthCheckConfig = useStore((state) => state.fetchHealthCheckConfig);
    const updateHealthCheckConfig = useStore((state) => state.updateHealthCheckConfig);

    const [config, setConfig] = useState({
        interval: 60,
        timeout: 5,
        retries: 3,
    });
    const [errors, setErrors] = useState<FormErrors>({});

    useEffect(() => {
        if (isAdmin) {
            fetchHealthCheckConfig(SERVICE_ID);
        }
    }, [isAdmin, fetchHealthCheckConfig]);

    useEffect(() => {
        if (healthCheckConfig) {
            setConfig({
                interval: healthCheckConfig.intervalSeconds,
                timeout: healthCheckConfig.timeoutSeconds,
                retries: healthCheckConfig.retries,
            });
        }
    }, [healthCheckConfig]);

    if (!isAdmin) {
        return (
            <div className="p-6 border rounded-lg bg-gray-50 flex items-center justify-center flex-col text-gray-500">
                <AlertCircle className="w-8 h-8 mb-2 opacity-50" />
                <p>Admin access required to configure health checks.</p>
            </div>
        );
    }

    const handleSave = async () => {
        const validationErrors = validate(config.interval, config.timeout, config.retries);
        setErrors(validationErrors);
        if (Object.keys(validationErrors).length > 0) {
            return;
        }
        await updateHealthCheckConfig(SERVICE_ID, {
            intervalSeconds: config.interval,
            timeoutSeconds: config.timeout,
            retries: config.retries,
        });
    };

    return (
        <div className="bg-white border rounded-lg shadow-sm">
            <div className="px-4 py-3 border-b border-gray-100 flex items-center gap-2">
                <Settings className="w-4 h-4 text-gray-500" />
                <h3 className="font-medium text-gray-800">Global Check Configuration</h3>
            </div>
            {isLoading ? (
                <div className="p-4 space-y-4" aria-hidden="true">
                    <div className="h-10 bg-gray-100 animate-pulse rounded-md" />
                    <div className="h-10 bg-gray-100 animate-pulse rounded-md" />
                    <div className="h-10 bg-gray-100 animate-pulse rounded-md" />
                </div>
            ) : (
                <div className="p-4 space-y-4">
                    <div>
                        <label htmlFor="health-check-interval" className="block text-sm font-medium text-gray-700 mb-1">Check Interval (seconds)</label>
                        <input
                            id="health-check-interval"
                            type="number"
                            value={config.interval}
                            onChange={(e) => setConfig({ ...config, interval: Number(e.target.value) })}
                            className="w-full md:w-1/2 p-2 border rounded-md focus:ring-blue-500 focus:border-blue-500"
                        />
                        {errors.interval && <p className="text-sm text-red-600 mt-1">{errors.interval}</p>}
                    </div>
                    <div>
                        <label htmlFor="health-check-timeout" className="block text-sm font-medium text-gray-700 mb-1">Timeout (seconds)</label>
                        <input
                            id="health-check-timeout"
                            type="number"
                            value={config.timeout}
                            onChange={(e) => setConfig({ ...config, timeout: Number(e.target.value) })}
                            className="w-full md:w-1/2 p-2 border rounded-md focus:ring-blue-500 focus:border-blue-500"
                        />
                        {errors.timeout && <p className="text-sm text-red-600 mt-1">{errors.timeout}</p>}
                    </div>
                    <div>
                        <label htmlFor="health-check-retries" className="block text-sm font-medium text-gray-700 mb-1">Max Retries</label>
                        <input
                            id="health-check-retries"
                            type="number"
                            value={config.retries}
                            onChange={(e) => setConfig({ ...config, retries: Number(e.target.value) })}
                            className="w-full md:w-1/2 p-2 border rounded-md focus:ring-blue-500 focus:border-blue-500"
                        />
                        {errors.retries && <p className="text-sm text-red-600 mt-1">{errors.retries}</p>}
                    </div>
                    <button
                        className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white px-4 py-2 rounded-md font-medium transition-colors"
                        onClick={handleSave}
                        disabled={isSaving}
                    >
                        <Save className="w-4 h-4" /> {isSaving ? 'Saving...' : 'Save Configuration'}
                    </button>
                </div>
            )}
        </div>
    );
}
