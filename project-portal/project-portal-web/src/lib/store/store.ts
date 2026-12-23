import { setAuthToken, setUserIdGetter } from "@/lib/api/axios";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { encryptedStorage } from "./encryptedStorage";
import { createAuthSlice } from "./auth/auth.slice";
import type { AuthSlice } from "./auth/auth.types";
import type { CollaborationSlice } from "./collaboration/collaboration.types";
import { createCollaborationSlice } from "./collaboration/collaborationSlice";
import type { HealthSlice } from "./health/health.types";
import { createHealthSlice } from "./health/healthSlice";
import type { ProjectsSlice } from "./projects/projects.types";
import { createProjectsSlice } from "./projects/projectsSlice";
import type { SearchSlice } from "./search/search.types";
import {
  createSearchSlice,
  loadPersistedSearchData,
} from "./search/searchSlice";
import type { NotificationsSlice } from "@/store/notification.types";
import { createNotificationsSlice } from "@/store/notificationsSlice";
import type { FinancingSlice } from "./financing/financing.types";
import { createFinancingSlice } from "./financing/financingSlice";
import type { GeospatialSlice } from "./geospatial/geospatial.types";
import { createGeospatialSlice } from "./geospatial/geospatialSlice";
import type { ReportsSlice } from "./reports/reports.slice";
import { createReportsSlice } from "./reports/reports.slice";
import type { IntegrationSlice } from "./integrations/integration.types";
import { createIntegrationSlice } from "./integrations/integrationSlice";
import type { DocumentsSlice } from "./documents/documents.types";
import { createDocumentsSlice } from "./documents/documentsSlice";

// Unified store state type
export type StoreState = AuthSlice &
  ProjectsSlice &
  CollaborationSlice &
  SearchSlice &
  HealthSlice &
  NotificationsSlice &
  FinancingSlice &
  GeospatialSlice &
  ReportsSlice &
  IntegrationSlice &
  DocumentsSlice;

// Helper to check if token is expired or about to expire (60s buffer)
const isTokenExpiringSoon = (expiresIn: number | null): boolean => {
  if (!expiresIn) return true;
  // If token expires in less than 60 seconds, consider it expired
  return expiresIn <= 60;
};

export const useStore = create<StoreState>()(
  persist(
    (...args: [any, any, any]) => ({
      ...createAuthSlice(...args),
      ...createProjectsSlice(...args),
      ...createCollaborationSlice(...args),
      ...createSearchSlice(...args),
      ...createHealthSlice(...args),
      ...createNotificationsSlice(...args),
      ...createFinancingSlice(...args),
      ...createGeospatialSlice(...args),
      ...createReportsSlice(...args),
      ...createIntegrationSlice(...args),
      ...createDocumentsSlice(...args),
    }),
    {
      name: "project-portal-store-v2",
      storage: createJSONStorage(() => encryptedStorage),
      partialize: (s: StoreState) => ({
        token: s.token,
        expiresIn: s.expiresIn,
        tokenType: s.tokenType,
        user: s.user ? { id: s.user.id, full_name: s.user.full_name } : null,
        isAuthenticated: s.isAuthenticated,
      }),
      onRehydrateStorage: () => (state?: StoreState) => {
        const token = state?.token ?? null;
        setAuthToken(token);
        state?.setHydrated?.(true);

        // Set up user ID getter for X-User-ID header
        setUserIdGetter(() => state?.user?.id ?? null);

        // Initialize search-specific persisted data if any
        if (typeof window !== "undefined") {
          const persistedSearchData = loadPersistedSearchData();
          if (Object.keys(persistedSearchData).length > 0) {
            useStore.setState((s: StoreState) => ({
              ...s,
              ...persistedSearchData,
            }));
          }

          const path = window.location.pathname;
          const isAuthPage = path === "/login" || path === "/register";
          const isAuthenticated = state?.isAuthenticated === true;
          const expiresIn = state?.expiresIn ?? null;
          const shouldRefresh =
            !isAuthPage && isAuthenticated && isTokenExpiringSoon(expiresIn);

          if (shouldRefresh) {
            state?.refreshSession?.().catch((error: unknown) => {
              // Silent fail - don't show toast here, let the auth slice handle it
              const message =
                error instanceof Error
                  ? error.message
                  : String((error as any)?.message ?? error);
              console.debug("[Store] Auto-refresh failed:", message);
            });
          }
        }
      },
    },
  ),
);

// Re-export reports types
export type {
  ReportCategory,
  ReportVisibility,
  ExportFormat,
  DeliveryMethod,
  ExecutionStatus,
  WidgetType,
  WidgetSize,
  AggregateFunction,
  FieldConfig,
  FilterConfig,
  GroupConfig,
  SortConfig,
  CalculationConfig,
  ReportConfig,
  ReportDefinition,
  ReportSchedule,
  ReportExecution,
  BenchmarkDataset,
  DashboardWidget,
  WidgetConfig,
  MetricSummary,
  TimeSeriesPoint,
  ActivityItem,
  DashboardSummary,
  DatasetMetadata,
  FieldMetadata,
  BenchmarkResult,
  GapAnalysisResult,
  BenchmarkComparisonResponse,
  CreateReportRequest,
  UpdateReportRequest,
  ExecuteReportRequest,
  CreateScheduleRequest,
  BenchmarkComparisonRequest,
  ListReportsResponse,
  ListExecutionsResponse,
} from "./reports/reports.types";

// Re-export reports selectors
export {
  selectReportById,
  selectExecutionById,
  selectScheduleById,
  selectWidgetById,
  selectReportsStatus,
  selectDashboardSummaryWithCache,
  selectExecutionsForReport,
  selectSchedulesForReport,
} from "./reports/reports.selectors";
export type { ReportsState } from "./reports/reports.selectors";
