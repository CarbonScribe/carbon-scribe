export type DocumentStatus = 'draft' | 'submitted' | 'under_review' | 'approved' | 'rejected' | string;

export interface ProjectDocument {
  id: string;
  projectId: string;
  name: string;
  documentType: string;
  fileType: string;
  fileSize: number;
  status: DocumentStatus;
  uploadedAt: string;
}

export interface DocumentsSlice {
  documentsByProjectId: Record<string, ProjectDocument[]>;
  documentsLoading: {
    isFetching: boolean;
    isUploading: boolean;
    isDownloading: boolean;
  };
  documentsErrors: {
    fetch: string | null;
    upload: string | null;
  };

  fetchProjectDocuments: (projectId: string) => Promise<void>;
  uploadProjectDocument: (projectId: string, file: File, name: string) => Promise<boolean>;
  downloadProjectDocument: (id: string, filename: string) => Promise<boolean>;
}
