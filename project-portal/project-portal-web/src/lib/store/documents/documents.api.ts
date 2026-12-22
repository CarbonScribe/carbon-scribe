import apiClient from '@/lib/api/apiClient';
import type { ProjectDocument } from './documents.types';

interface DocumentDto {
    id: string;
    project_id: string;
    name: string;
    document_type: string;
    file_type: string;
    file_size: number;
    status: string;
    uploaded_at: string;
}

interface ListDocumentsResponseDto {
    data: DocumentDto[];
    total: number;
    page: number;
    page_size: number;
    total_pages: number;
}

function mapDocument(dto: DocumentDto): ProjectDocument {
    return {
        id: dto.id,
        projectId: dto.project_id,
        name: dto.name,
        documentType: dto.document_type,
        fileType: dto.file_type,
        fileSize: dto.file_size,
        status: dto.status,
        uploadedAt: dto.uploaded_at,
    };
}

/**
 * List a project's documents via the documents API (#904).
 */
export const fetchProjectDocumentsApi = async (projectId: string): Promise<ProjectDocument[]> => {
    const response = await apiClient.get<ListDocumentsResponseDto>('/documents', {
        params: { project_id: projectId, page_size: 100 },
    });
    return response.data.data.map(mapDocument);
};

/**
 * Upload a new document for a project (#904).
 */
export const uploadProjectDocumentApi = async (
    projectId: string,
    file: File,
    name: string
): Promise<ProjectDocument> => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('project_id', projectId);
    formData.append('name', name);
    formData.append('document_type', 'OTHER');

    const response = await apiClient.post<{ document: DocumentDto }>('/documents/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
    });
    return mapDocument(response.data.document);
};

/**
 * Download a document as an authenticated blob (#904).
 */
export const downloadProjectDocumentApi = async (id: string): Promise<Blob> => {
    const response = await apiClient.get(`/documents/${id}`, {
        responseType: 'blob',
    });
    return response.data;
};
