import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import InviteUserModal from './InviteUserModal';
import { useStore } from '@/lib/store/store';

const loadingState = {
  members: false, invitations: false, activities: false, comments: false, tasks: false,
  resources: false, invite: false, removeMember: false, createComment: false, createTask: false,
  updateTask: false, createResource: false, resendInvitation: false, cancelInvitation: false,
  acceptInvitation: false, declineInvitation: false,
};

const errorState = {
  members: null, invitations: null, activities: null, comments: null, tasks: null,
  resources: null, invite: null, removeMember: null, createComment: null, createTask: null,
  updateTask: null, createResource: null, resendInvitation: null, cancelInvitation: null,
  acceptInvitation: null, declineInvitation: null,
};

function resetStore(overrides = {}) {
  useStore.setState({
    collaborationLoading: loadingState,
    collaborationErrors: errorState,
    inviteUser: vi.fn(),
    ...overrides,
  } as Partial<ReturnType<typeof useStore.getState>>);
}

describe('InviteUserModal (#905)', () => {
  beforeEach(() => {
    resetStore();
  });

  it('exposes dialog semantics labelled by its heading', () => {
    render(<InviteUserModal projectId="project-1" isOpen onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'invite-user-modal-title');
    expect(screen.getByText('Invite to project').id).toBe('invite-user-modal-title');
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<InviteUserModal projectId="project-1" isOpen onClose={onClose} />);

    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when closed', () => {
    render(<InviteUserModal projectId="project-1" isOpen={false} onClose={vi.fn()} />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
