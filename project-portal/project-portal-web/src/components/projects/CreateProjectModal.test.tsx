import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import CreateProjectModal from './CreateProjectModal';
import { useStore } from '@/lib/store/store';
import type { Project } from '@/lib/store/projects/projects.types';

const project: Project = {
  id: 'project-1',
  name: 'Amazon Restoration',
  type: 'Reforestation',
  location: 'Amazon Basin, Brazil',
  area: 120,
  start_date: '2026-01-01',
  farmers: 42,
  carbon_credits: 1000,
  progress: 50,
  icon: '🌳',
  status: 'active',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
};

const defaultStoreState = {
  createProject: vi.fn(),
  updateProject: vi.fn(),
  loading: { isFetching: false, isRefreshing: false, isCreating: false, isUpdating: false, isDeleting: false },
};

function resetStore(stateOverrides = {}) {
  useStore.setState({
    ...defaultStoreState,
    ...stateOverrides,
  } as Partial<ReturnType<typeof useStore.getState>>);
}

describe('CreateProjectModal edit mode (#903)', () => {
  beforeEach(() => {
    resetStore();
  });

  it('pre-fills the form with the project when a project is supplied', () => {
    render(<CreateProjectModal isOpen={true} project={project} onClose={vi.fn()} />);

    expect(screen.getByText('Edit Project')).toBeVisible();
    expect(screen.getByDisplayValue('Amazon Restoration')).toBeVisible();
    expect(screen.getByDisplayValue('Amazon Basin, Brazil')).toBeVisible();
    expect(screen.getByDisplayValue('120')).toBeVisible();
  });

  it('calls updateProject with the edited payload and closes on success', async () => {
    const updateProject = vi.fn().mockResolvedValue(project);
    const onClose = vi.fn();
    const onSaved = vi.fn();
    resetStore({ updateProject });
    const user = userEvent.setup();

    render(<CreateProjectModal isOpen={true} project={project} onClose={onClose} onSaved={onSaved} />);

    const nameInput = screen.getByDisplayValue('Amazon Restoration');
    await user.clear(nameInput);
    await user.type(nameInput, 'Amazon Restoration v2');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => {
      expect(updateProject).toHaveBeenCalledWith(
        'project-1',
        expect.objectContaining({ name: 'Amazon Restoration v2', location: 'Amazon Basin, Brazil' })
      );
    });
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('does not close the modal when updateProject fails', async () => {
    const updateProject = vi.fn().mockResolvedValue(null);
    const onClose = vi.fn();
    resetStore({ updateProject });
    const user = userEvent.setup();

    render(<CreateProjectModal isOpen={true} project={project} onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => {
      expect(updateProject).toHaveBeenCalled();
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('creates a new project (unaffected create-mode behavior) when no project is supplied', () => {
    render(<CreateProjectModal isOpen={true} onClose={vi.fn()} />);

    expect(screen.getByText('Create New Project')).toBeVisible();
    expect(screen.getByRole('button', { name: /create project/i })).toBeVisible();
  });
});
