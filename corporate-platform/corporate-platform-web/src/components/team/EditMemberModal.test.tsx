import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import EditMemberModal from './EditMemberModal';
import { useAuth } from '@/contexts/AuthContext';
import type { TeamMember, TeamRole } from '@/types/team';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

const mockUseAuth = vi.mocked(useAuth);

const ADMIN_ROLE: TeamRole = {
  id: 'role-admin',
  companyId: 'c1',
  name: 'ADMIN',
  isSystem: true,
  permissions: ['credit:retire', 'team:manage', 'billing:manage'],
  memberCount: 1,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};

const VIEWER_ROLE: TeamRole = {
  id: 'role-viewer',
  companyId: 'c1',
  name: 'VIEWER',
  isSystem: true,
  permissions: ['credit:retire'],
  memberCount: 1,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};

const ROLES = [ADMIN_ROLE, VIEWER_ROLE];

function buildMember(overrides: Partial<TeamMember> = {}): TeamMember {
  return {
    id: 'member-1',
    companyId: 'c1',
    userId: 'user-1',
    email: 'admin@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
    roleId: ADMIN_ROLE.id,
    status: 'ACTIVE',
    joinedAt: '2026-01-01',
    invitedBy: null,
    invitedAt: null,
    lastActiveAt: null,
    department: null,
    title: null,
    role: ADMIN_ROLE,
    ...overrides,
  };
}

describe('EditMemberModal', () => {
  const onClose = vi.fn();
  const onUpdate = vi.fn().mockResolvedValue({});
  const onAssignRole = vi.fn().mockResolvedValue({});

  beforeEach(() => {
    vi.clearAllMocks();
    onUpdate.mockResolvedValue({});
    onAssignRole.mockResolvedValue({});
    mockUseAuth.mockReturnValue({ user: { id: 'other-user' } } as any);
  });

  it('saves immediately without a confirmation step when the role is unchanged', async () => {
    const member = buildMember();
    render(
      <EditMemberModal
        member={member}
        members={[member]}
        roles={ROLES}
        onClose={onClose}
        onUpdate={onUpdate}
        onAssignRole={onAssignRole}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalled());
    expect(onAssignRole).not.toHaveBeenCalled();
    expect(screen.queryByText(/confirm role change/i)).not.toBeInTheDocument();
  });

  it('shows a confirmation step with the permission diff before applying a role change', () => {
    const member = buildMember({ roleId: VIEWER_ROLE.id, role: VIEWER_ROLE });
    render(
      <EditMemberModal
        member={member}
        members={[member]}
        roles={ROLES}
        onClose={onClose}
        onUpdate={onUpdate}
        onAssignRole={onAssignRole}
      />,
    );

    fireEvent.change(screen.getByDisplayValue('VIEWER'), {
      target: { value: ADMIN_ROLE.id },
    });
    fireEvent.click(screen.getByRole('button', { name: /review role change/i }));

    expect(screen.getByText(/confirm role change/i, { selector: 'h2' })).toBeInTheDocument();
    expect(screen.getByText('team:manage')).toBeInTheDocument();
    expect(screen.getByText('billing:manage')).toBeInTheDocument();
    expect(onAssignRole).not.toHaveBeenCalled();
  });

  it('applies the role change only after the confirmation step is confirmed', async () => {
    const member = buildMember({ roleId: VIEWER_ROLE.id, role: VIEWER_ROLE });
    render(
      <EditMemberModal
        member={member}
        members={[member]}
        roles={ROLES}
        onClose={onClose}
        onUpdate={onUpdate}
        onAssignRole={onAssignRole}
      />,
    );

    fireEvent.change(screen.getByDisplayValue('VIEWER'), {
      target: { value: ADMIN_ROLE.id },
    });
    fireEvent.click(screen.getByRole('button', { name: /review role change/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm role change/i }));

    await waitFor(() => expect(onAssignRole).toHaveBeenCalledWith('member-1', ADMIN_ROLE.id));
    expect(onUpdate).toHaveBeenCalled();
  });

  it('warns when the acting user is demoting their own access', () => {
    mockUseAuth.mockReturnValue({ user: { id: 'user-1' } } as any);
    const members = [
      buildMember(),
      buildMember({ id: 'member-2', userId: 'user-2' }),
    ];
    render(
      <EditMemberModal
        member={members[0]}
        members={members}
        roles={ROLES}
        onClose={onClose}
        onUpdate={onUpdate}
        onAssignRole={onAssignRole}
      />,
    );

    fireEvent.change(screen.getByDisplayValue('ADMIN'), {
      target: { value: VIEWER_ROLE.id },
    });
    fireEvent.click(screen.getByRole('button', { name: /review role change/i }));

    expect(screen.getByText(/removing your own access/i)).toBeInTheDocument();
  });

  it('blocks demoting the last remaining active admin', () => {
    const member = buildMember();
    render(
      <EditMemberModal
        member={member}
        members={[member]}
        roles={ROLES}
        onClose={onClose}
        onUpdate={onUpdate}
        onAssignRole={onAssignRole}
      />,
    );

    fireEvent.change(screen.getByDisplayValue('ADMIN'), {
      target: { value: VIEWER_ROLE.id },
    });
    fireEvent.click(screen.getByRole('button', { name: /review role change/i }));

    expect(screen.getByText(/last active admin/i)).toBeInTheDocument();
    const confirmButton = screen.getByRole('button', { name: /confirm role change/i });
    expect(confirmButton).toBeDisabled();
  });

  it('does not block demoting an admin when another active admin remains', () => {
    const members = [
      buildMember(),
      buildMember({ id: 'member-2', userId: 'user-2' }),
    ];
    render(
      <EditMemberModal
        member={members[0]}
        members={members}
        roles={ROLES}
        onClose={onClose}
        onUpdate={onUpdate}
        onAssignRole={onAssignRole}
      />,
    );

    fireEvent.change(screen.getByDisplayValue('ADMIN'), {
      target: { value: VIEWER_ROLE.id },
    });
    fireEvent.click(screen.getByRole('button', { name: /review role change/i }));

    expect(screen.queryByText(/last active admin/i)).not.toBeInTheDocument();
    const confirmButton = screen.getByRole('button', { name: /confirm role change/i });
    expect(confirmButton).not.toBeDisabled();
  });
});
