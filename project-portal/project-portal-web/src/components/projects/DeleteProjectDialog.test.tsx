import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import DeleteProjectDialog from './DeleteProjectDialog';
import { useStore } from '@/lib/store/store';

function resetStore(overrides = {}) {
  useStore.setState({
    deleteProject: vi.fn().mockResolvedValue(true),
    ...overrides,
  } as Partial<ReturnType<typeof useStore.getState>>);
}

describe('DeleteProjectDialog (#905)', () => {
  beforeEach(() => {
    resetStore();
  });

  it('exposes dialog semantics labelled by the heading', () => {
    render(
      <DeleteProjectDialog projectId="project-1" projectName="Mangrove Restoration" isOpen onClose={vi.fn()} />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'delete-project-dialog-title');
  });

  it('focuses Cancel (the safe default) on open instead of the destructive action', () => {
    render(
      <DeleteProjectDialog projectId="project-1" projectName="Mangrove Restoration" isOpen onClose={vi.fn()} />
    );

    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <DeleteProjectDialog projectId="project-1" projectName="Mangrove Restoration" isOpen onClose={onClose} />
    );

    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close when clicking the backdrop, since this is a destructive confirm', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { container } = render(
      <DeleteProjectDialog projectId="project-1" projectName="Mangrove Restoration" isOpen onClose={onClose} />
    );

    await user.click(container.firstChild as Element);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('renders nothing when closed', () => {
    render(
      <DeleteProjectDialog projectId="project-1" projectName="Mangrove Restoration" isOpen={false} onClose={vi.fn()} />
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
