import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ProjectDocumentsTab from './ProjectDocumentsTab';
import { useStore } from '@/lib/store/store';
import type { ProjectDocument } from '@/lib/store/documents/documents.types';

const defaultStoreState = {
  documentsByProjectId: {} as Record<string, ProjectDocument[]>,
  documentsLoading: { isFetching: false, isUploading: false, isDownloading: false },
  documentsErrors: { fetch: null, upload: null },
  fetchProjectDocuments: vi.fn(),
  uploadProjectDocument: vi.fn(),
  downloadProjectDocument: vi.fn(),
};

function resetStore(stateOverrides = {}) {
  useStore.setState({
    ...defaultStoreState,
    ...stateOverrides,
  } as Partial<ReturnType<typeof useStore.getState>>);
}

const documents: ProjectDocument[] = [
  {
    id: 'doc-1',
    projectId: 'project-1',
    name: 'Project Design Document.pdf',
    documentType: 'PDD',
    fileType: 'PDF',
    fileSize: 2516582,
    status: 'approved',
    uploadedAt: '2026-01-10T00:00:00Z',
  },
];

describe('ProjectDocumentsTab (#904)', () => {
  beforeEach(() => {
    resetStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls fetchProjectDocuments on mount', () => {
    const fetchProjectDocuments = vi.fn();
    resetStore({ fetchProjectDocuments });

    render(<ProjectDocumentsTab projectId="project-1" />);

    expect(fetchProjectDocuments).toHaveBeenCalledWith('project-1');
  });

  it('renders a loading skeleton while fetching', () => {
    resetStore({
      documentsLoading: { ...defaultStoreState.documentsLoading, isFetching: true },
    });

    const { container } = render(<ProjectDocumentsTab projectId="project-1" />);

    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
  });

  it('shows the empty-state placeholder only when there really are no documents', () => {
    resetStore({ documentsByProjectId: { 'project-1': [] } });

    render(<ProjectDocumentsTab projectId="project-1" />);

    expect(screen.getByText(/no documents uploaded yet/i)).toBeVisible();
  });

  it('renders an error state with retry when the fetch fails', async () => {
    const fetchProjectDocuments = vi.fn();
    resetStore({
      documentsErrors: { ...defaultStoreState.documentsErrors, fetch: 'Network failure' },
      fetchProjectDocuments,
    });
    const user = userEvent.setup();

    render(<ProjectDocumentsTab projectId="project-1" />);

    expect(screen.getByText(/network failure/i)).toBeVisible();
    fetchProjectDocuments.mockClear();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(fetchProjectDocuments).toHaveBeenCalledWith('project-1');
  });

  it('renders real document rows with name, type, uploaded date, size and status', () => {
    resetStore({ documentsByProjectId: { 'project-1': documents } });

    render(<ProjectDocumentsTab projectId="project-1" />);

    expect(screen.getByText('Project Design Document.pdf')).toBeVisible();
    expect(screen.getByText('PDD')).toBeVisible();
    expect(screen.getByText('Approved')).toBeVisible();
    expect(screen.getByText(/2\.4 MB/)).toBeVisible();
  });

  it('downloads a document when its download button is clicked', async () => {
    const downloadProjectDocument = vi.fn();
    resetStore({ documentsByProjectId: { 'project-1': documents }, downloadProjectDocument });
    const user = userEvent.setup();

    render(<ProjectDocumentsTab projectId="project-1" />);

    await user.click(screen.getByTitle('Download Project Design Document.pdf'));

    expect(downloadProjectDocument).toHaveBeenCalledWith('doc-1', 'Project Design Document.pdf');
  });

  it('uploads the selected file via the upload button', async () => {
    const uploadProjectDocument = vi.fn().mockResolvedValue(true);
    resetStore({ uploadProjectDocument });
    const user = userEvent.setup();

    render(<ProjectDocumentsTab projectId="project-1" />);

    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    const input = screen.getByLabelText(/upload document/i);
    await user.upload(input, file);

    expect(uploadProjectDocument).toHaveBeenCalledWith('project-1', file, 'notes.txt');
  });
});
