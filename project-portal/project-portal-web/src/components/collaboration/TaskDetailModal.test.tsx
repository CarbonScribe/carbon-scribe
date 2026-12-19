import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import TaskDetailModal from './TaskDetailModal';
import { useStore } from '@/lib/store/store';
import type { Task } from '@/lib/store/collaboration/collaboration.types';

const task: Task = {
  id: 'task-1',
  project_id: 'project-1',
  assigned_to: 'alex@example.com',
  created_by: 'user-1',
  title: 'Survey the north plot',
  description: 'Walk the boundary and log coordinates.',
  status: 'todo',
  priority: 'medium',
  due_date: '2026-01-15',
  time_logged: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

function resetStore(overrides = {}) {
  useStore.setState({
    updatingTaskIds: [],
    updateTask: vi.fn(),
    ...overrides,
  } as Partial<ReturnType<typeof useStore.getState>>);
}

describe('TaskDetailModal (#905)', () => {
  beforeEach(() => {
    resetStore();
  });

  it('exposes dialog semantics labelled by the task title', () => {
    render(<TaskDetailModal task={task} isOpen onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'task-detail-modal-title');
    expect(screen.getByText('Survey the north plot').id).toBe('task-detail-modal-title');
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<TaskDetailModal task={task} isOpen onClose={onClose} />);

    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when there is no task', () => {
    render(<TaskDetailModal task={null} isOpen onClose={vi.fn()} />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders nothing when closed', () => {
    render(<TaskDetailModal task={task} isOpen={false} onClose={vi.fn()} />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
