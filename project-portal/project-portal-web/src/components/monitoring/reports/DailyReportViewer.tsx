'use client';

import React, { useEffect } from 'react';
import { useStore } from '@/lib/store/store';
import { Download, FileText, AlertTriangle, FileX } from 'lucide-react';
import type { DailyReport } from '@/lib/store/health/health.types';

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb.toFixed(1)} KB`;
    return `${(kb / 1024).toFixed(1)} MB`;
}

function formatReportLabel(dateStr: string): string {
    const date = new Date(dateStr);
    const now = new Date();
    const isSameDay = (a: Date, b: Date) =>
        a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

    if (isSameDay(date, now)) return 'Today';

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (isSameDay(date, yesterday)) return 'Yesterday';

    return date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

function DailyReportRow({ report }: { report: DailyReport }) {
    const downloadDailyReport = useStore((state) => state.downloadDailyReport);
    const isDownloading = useStore((state) => state.healthLoading.isDownloadingDailyReport);

    const filename = `daily-report-${report.date.slice(0, 10)}.json`;

    return (
        <div className="flex items-center justify-between p-3 bg-gray-50 hover:bg-gray-100 transition-colors rounded-md border border-gray-100 shadow-sm">
            <div>
                <span className="block text-sm font-semibold text-gray-800">
                    {formatReportLabel(report.date)}
                </span>
                <span className="text-xs text-gray-500">
                    System Report &bull; {formatSize(report.sizeBytes)}
                </span>
            </div>
            <button
                className="text-blue-600 bg-blue-50 p-2 rounded-full hover:bg-blue-100 hover:text-blue-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                title="Download PDF"
                onClick={() => downloadDailyReport(report.id, filename)}
                disabled={isDownloading}
            >
                <Download className="w-4 h-4" />
            </button>
        </div>
    );
}

export default function DailyReportViewer() {
    const dailyReports = useStore((state) => state.dailyReports);
    const isLoading = useStore((state) => state.healthLoading.isFetchingDailyReports);
    const error = useStore((state) => state.healthErrors.dailyReports);
    const fetchDailyReports = useStore((state) => state.fetchDailyReports);

    useEffect(() => {
        fetchDailyReports();
    }, [fetchDailyReports]);

    return (
        <div className="bg-white p-4 border border-gray-200 rounded-lg shadow-sm h-full flex flex-col">
            <h3 className="font-medium text-gray-800 border-b border-gray-100 pb-3 mb-4 flex items-center gap-2">
                <FileText className="w-4 h-4 text-gray-500" />
                Daily Health Snapshots
            </h3>

            {isLoading ? (
                <div className="space-y-3 flex-1" aria-hidden="true">
                    <div className="h-14 bg-gray-100 animate-pulse rounded-md" />
                    <div className="h-14 bg-gray-100 animate-pulse rounded-md" />
                    <div className="h-14 bg-gray-100 animate-pulse rounded-md" />
                </div>
            ) : error ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-red-50 border border-red-200 rounded-md p-4 text-center">
                    <AlertTriangle className="w-6 h-6 text-red-500" />
                    <p className="text-sm text-red-700">{error}</p>
                    <button
                        onClick={() => fetchDailyReports()}
                        className="text-sm font-medium text-red-700 hover:text-red-900 underline underline-offset-2"
                    >
                        Retry
                    </button>
                </div>
            ) : dailyReports.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-gray-400">
                    <FileX className="w-8 h-8 mb-2 opacity-50" />
                    <p className="text-sm">No reports generated yet</p>
                </div>
            ) : (
                <div className="space-y-3 flex-1 overflow-y-auto pr-2">
                    {dailyReports.map((report) => (
                        <DailyReportRow key={report.id} report={report} />
                    ))}
                </div>
            )}
        </div>
    );
}
