'use client';

import React, { useEffect, useRef } from 'react';
import { useStore } from '@/lib/store/store';
import { FileText, Upload, Download, AlertTriangle, FileX } from 'lucide-react';
import type { ProjectDocument } from '@/lib/store/documents/documents.types';

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb.toFixed(1)} KB`;
    return `${(kb / 1024).toFixed(1)} MB`;
}

function formatStatus(status: string): string {
    return status
        .split('_')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

const EMPTY_DOCUMENTS: ProjectDocument[] = [];

const STATUS_STYLES: Record<string, string> = {
    approved: 'bg-emerald-100 text-emerald-700',
    draft: 'bg-gray-100 text-gray-700',
    submitted: 'bg-blue-100 text-blue-700',
    under_review: 'bg-amber-100 text-amber-700',
    rejected: 'bg-red-100 text-red-700',
};

function DocumentRow({ document: doc }: { document: ProjectDocument }) {
    const downloadProjectDocument = useStore((state) => state.downloadProjectDocument);
    const isDownloading = useStore((state) => state.documentsLoading.isDownloading);

    return (
        <tr className="border-b border-gray-100 hover:bg-gray-50 transition-colors">
            <td className="py-3 px-4">
                <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-gray-400" />
                    <span className="font-medium text-gray-900">{doc.name}</span>
                </div>
            </td>
            <td className="py-3 px-4 text-sm text-gray-600">{doc.documentType}</td>
            <td className="py-3 px-4 text-sm text-gray-600">
                {new Date(doc.uploadedAt).toLocaleDateString()}
            </td>
            <td className="py-3 px-4 text-sm text-gray-600">{formatSize(doc.fileSize)}</td>
            <td className="py-3 px-4">
                <span
                    className={`inline-flex px-2 py-1 rounded-full text-xs font-medium ${
                        STATUS_STYLES[doc.status] ?? 'bg-gray-100 text-gray-700'
                    }`}
                >
                    {formatStatus(doc.status)}
                </span>
            </td>
            <td className="py-3 px-4">
                <button
                    onClick={() => downloadProjectDocument(doc.id, doc.name)}
                    disabled={isDownloading}
                    className="p-2 hover:bg-gray-100 rounded-lg disabled:opacity-50 transition-colors"
                    title={`Download ${doc.name}`}
                >
                    <Download className="w-4 h-4 text-gray-600" />
                </button>
            </td>
        </tr>
    );
}

interface ProjectDocumentsTabProps {
    projectId: string;
}

export default function ProjectDocumentsTab({ projectId }: ProjectDocumentsTabProps) {
    const documents = useStore((state) => state.documentsByProjectId[projectId] ?? EMPTY_DOCUMENTS);
    const isLoading = useStore((state) => state.documentsLoading.isFetching);
    const isUploading = useStore((state) => state.documentsLoading.isUploading);
    const error = useStore((state) => state.documentsErrors.fetch);
    const fetchProjectDocuments = useStore((state) => state.fetchProjectDocuments);
    const uploadProjectDocument = useStore((state) => state.uploadProjectDocument);
    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        fetchProjectDocuments(projectId);
    }, [projectId, fetchProjectDocuments]);

    const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        await uploadProjectDocument(projectId, file, file.name);
        e.target.value = '';
    };

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold text-gray-900">Project Documents</h3>
                <button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isUploading}
                    className="px-4 py-2 bg-emerald-600 text-white rounded-lg font-medium hover:bg-emerald-700 disabled:opacity-50 transition-colors flex items-center gap-2"
                >
                    <Upload className="w-4 h-4" />
                    {isUploading ? 'Uploading...' : 'Upload'}
                </button>
                <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    onChange={handleFileSelected}
                    aria-label="Upload document"
                />
            </div>

            {isLoading ? (
                <div className="space-y-3" aria-hidden="true">
                    <div className="h-12 bg-gray-100 animate-pulse rounded-md" />
                    <div className="h-12 bg-gray-100 animate-pulse rounded-md" />
                    <div className="h-12 bg-gray-100 animate-pulse rounded-md" />
                </div>
            ) : error ? (
                <div className="flex flex-col items-center justify-center gap-3 bg-red-50 border border-red-200 rounded-md p-6 text-center">
                    <AlertTriangle className="w-6 h-6 text-red-500" />
                    <p className="text-sm text-red-700">{error}</p>
                    <button
                        onClick={() => fetchProjectDocuments(projectId)}
                        className="text-sm font-medium text-red-700 hover:text-red-900 underline underline-offset-2"
                    >
                        Retry
                    </button>
                </div>
            ) : documents.length === 0 ? (
                <div className="text-center py-12">
                    <FileX className="w-12 h-12 text-gray-300 mx-auto mb-3" />
                    <h3 className="text-lg font-bold text-gray-900 mb-2">No documents uploaded yet</h3>
                    <p className="text-gray-600">Upload project documents to get started.</p>
                </div>
            ) : (
                <div className="overflow-x-auto border border-gray-200 rounded-xl">
                    <table className="w-full">
                        <thead>
                            <tr className="border-b border-gray-200 bg-gray-50">
                                <th className="text-left py-3 px-4 text-sm font-medium text-gray-600">Name</th>
                                <th className="text-left py-3 px-4 text-sm font-medium text-gray-600">Type</th>
                                <th className="text-left py-3 px-4 text-sm font-medium text-gray-600">Uploaded</th>
                                <th className="text-left py-3 px-4 text-sm font-medium text-gray-600">Size</th>
                                <th className="text-left py-3 px-4 text-sm font-medium text-gray-600">Status</th>
                                <th className="text-left py-3 px-4 text-sm font-medium text-gray-600">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {documents.map((doc) => (
                                <DocumentRow key={doc.id} document={doc} />
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
