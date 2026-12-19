import { StateCreator } from 'zustand';
import type { DocumentsSlice } from './documents.types';
import {
    fetchProjectDocumentsApi,
    uploadProjectDocumentApi,
    downloadProjectDocumentApi,
} from './documents.api';
import { AxiosError } from 'axios';
import { showSuccessToast, showErrorToast } from '@/lib/utils/toast';

const initialState = {
    documentsByProjectId: {},
    documentsLoading: {
        isFetching: false,
        isUploading: false,
        isDownloading: false,
    },
    documentsErrors: {
        fetch: null,
        upload: null,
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

export const createDocumentsSlice: StateCreator<DocumentsSlice> = (set) => ({
    ...initialState,

    fetchProjectDocuments: async (projectId: string) => {
        set((state) => ({
            documentsLoading: { ...state.documentsLoading, isFetching: true },
            documentsErrors: { ...state.documentsErrors, fetch: null },
        }));
        try {
            const documents = await fetchProjectDocumentsApi(projectId);
            set((state) => ({
                documentsByProjectId: { ...state.documentsByProjectId, [projectId]: documents },
                documentsLoading: { ...state.documentsLoading, isFetching: false },
            }));
        } catch (error) {
            set((state) => ({
                documentsLoading: { ...state.documentsLoading, isFetching: false },
                documentsErrors: { ...state.documentsErrors, fetch: getErrorMessage(error) },
            }));
        }
    },

    uploadProjectDocument: async (projectId: string, file: File, name: string) => {
        set((state) => ({
            documentsLoading: { ...state.documentsLoading, isUploading: true },
            documentsErrors: { ...state.documentsErrors, upload: null },
        }));
        try {
            const document = await uploadProjectDocumentApi(projectId, file, name);
            set((state) => ({
                documentsByProjectId: {
                    ...state.documentsByProjectId,
                    [projectId]: [document, ...(state.documentsByProjectId[projectId] ?? [])],
                },
                documentsLoading: { ...state.documentsLoading, isUploading: false },
            }));
            showSuccessToast('Document uploaded successfully');
            return true;
        } catch (error) {
            const errorMessage = getErrorMessage(error);
            set((state) => ({
                documentsLoading: { ...state.documentsLoading, isUploading: false },
                documentsErrors: { ...state.documentsErrors, upload: errorMessage },
            }));
            showErrorToast('Failed to upload document', { description: errorMessage });
            return false;
        }
    },

    downloadProjectDocument: async (id: string, filename: string) => {
        set((state) => ({
            documentsLoading: { ...state.documentsLoading, isDownloading: true },
        }));
        try {
            const blob = await downloadProjectDocumentApi(id);
            const url = window.URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(link);
            set((state) => ({
                documentsLoading: { ...state.documentsLoading, isDownloading: false },
            }));
            return true;
        } catch (error) {
            set((state) => ({
                documentsLoading: { ...state.documentsLoading, isDownloading: false },
            }));
            showErrorToast('Failed to download document', { description: getErrorMessage(error) });
            return false;
        }
    },
});
