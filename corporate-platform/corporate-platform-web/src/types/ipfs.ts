export type IpfsDocumentType =
  | 'CERTIFICATE'
  | 'REPORT'
  | 'AUDIT_LOG'
  | 'PROOF'
  | 'UNKNOWN';

export interface IpfsDocumentRecord {
  id: string;
  companyId: string;
  documentType: IpfsDocumentType;
  referenceId: string;
  ipfsCid: string;
  ipfsGateway: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  pinned: boolean;
  pinnedAt: string;
  metadata?: Record<string, unknown>;
  contentHash?: string | null;
  createdAt: string;
  expiresAt?: string | null;
}

export interface IpfsUploadResponse {
  cid: string;
  record?: IpfsDocumentRecord;
  warning?: string;
  error?: string;
}

export interface IpfsBatchUploadRequest {
  files: Array<{ fileName: string; content: string }>;
  metadata?: Record<string, unknown>;
}

/**
 * Matches the backend's actual pinBatch response shape (PinningService /
 * BatchPinResult on corporate-platform-backend: { cid, success, error? }).
 * The previous `pinned` field name here never matched a real response, so
 * nothing reading it would have worked (#908).
 */
export interface IpfsPinBatchResponseItem {
  cid: string;
  success: boolean;
  error?: string;
}

export interface IpfsRetrieveResponse {
  cid: string;
  url: string;
  data?: string;
  contentType?: string;
  error?: string;
  details?: string;
}

export interface IpfsMetadataResponse {
  cid?: string;
  url?: string;
  error?: string;
}

export interface IpfsCertificateVerifyResponse {
  cid: string;
  verified: boolean;
  reason?: string;
  doc?: IpfsDocumentRecord;
}

export interface IpfsCertificateAnchorRequest {
  content?: string;
  cid?: string;
  fileName?: string;
  fileSize?: number;
  mimeType?: string;
  companyId?: string;
  metadata?: Record<string, unknown>;
}
