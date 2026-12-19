import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ProjectDetailPage from '@/app/(portal)/projects/[id]/page';
import { useStore } from '@/lib/store/store';
import type { Project } from '@/lib/store/projects/projects.types';
import type { ProjectMember } from '@/lib/store/collaboration/collaboration.types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    back: vi.fn(),
  }),
  useParams: () => ({ id: 'project-1' }),
}));

vi.mock('@/components/projects/DeleteProjectDialog', () => ({
  default: () => <div data-testid="mock-delete-dialog" />,
}));
vi.mock('@/components/collaboration/TeamMembersList', () => ({
  default: () => <div data-testid="mock-team-members-list" />,
}));
vi.mock('@/components/collaboration/PendingInvitationsList', () => ({
  default: () => <div data-testid="mock-pending-invitations-list" />,
}));
vi.mock('@/components/collaboration/InviteUserModal', () => ({
  default: () => <div data-testid="mock-invite-user-modal" />,
}));
vi.mock('@/components/collaboration/ActivityTimeline', () => ({
  default: () => <div data-testid="mock-activity-timeline" />,
}));
vi.mock('@/components/collaboration/CommentSection', () => ({
  default: () => <div data-testid="mock-comment-section" />,
}));
vi.mock('@/components/collaboration/TaskBoard', () => ({
  default: () => <div data-testid="mock-task-board" />,
}));
vi.mock('@/components/collaboration/ResourceLibrary', () => ({
  default: () => <div data-testid="mock-resource-library" />,
}));
vi.mock('@/components/insights/SatelliteInsights', () => ({
  default: () => <div data-testid="mock-satellite-insights" />,
}));
vi.mock('@/components/maps/CarbonMap', () => ({
  default: () => <div data-testid="mock-carbon-map" />,
}));
vi.mock('@/components/projects/CreateProjectModal', () => ({
  default: ({ isOpen, project }: { isOpen: boolean; project?: Project }) =>
    isOpen ? (
      <div data-testid="mock-edit-project-modal">Editing {project?.name}</div>
    ) : null,
}));

const showSuccessToast = vi.fn();
const showErrorToast = vi.fn();
vi.mock('@/lib/utils/toast', () => ({
  showSuccessToast: (...args: unknown[]) => showSuccessToast(...args),
  showErrorToast: (...args: unknown[]) => showErrorToast(...args),
}));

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

function ownerMember(): ProjectMember {
  return {
    id: 'member-1',
    project_id: 'project-1',
    user_id: 'user-1',
    role: 'Owner',
    permissions: [],
    joined_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

function viewerMember(): ProjectMember {
  return {
    id: 'member-2',
    project_id: 'project-1',
    user_id: 'user-2',
    role: 'Viewer',
    permissions: [],
    joined_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

const defaultStoreState = {
  selectedProject: project,
  loading: { isFetching: false, isRefreshing: false, isCreating: false, isUpdating: false, isDeleting: false },
  errors: { fetch: null, create: null, update: null, delete: null },
  fetchProjectById: vi.fn(),
  setCurrentProjectId: vi.fn(),
  resetCollaborationState: vi.fn(),
  fetchMembers: vi.fn(),
  fetchInvitations: vi.fn(),
  members: [viewerMember()],
};

function resetStore(stateOverrides = {}) {
  useStore.setState({
    ...defaultStoreState,
    ...stateOverrides,
  } as Partial<ReturnType<typeof useStore.getState>>);
}

describe('ProjectDetailPage Edit/Share actions (#903)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hides the Edit button for a user without manage permissions', () => {
    resetStore({ members: [viewerMember()] });

    render(<ProjectDetailPage />);

    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
  });

  it('shows the Edit button and opens a pre-filled modal for a manager', async () => {
    resetStore({ members: [ownerMember()] });
    const user = userEvent.setup();

    render(<ProjectDetailPage />);

    const editButton = screen.getByRole('button', { name: /edit/i });
    expect(editButton).toBeVisible();

    await user.click(editButton);

    const modal = screen.getByTestId('mock-edit-project-modal');
    expect(modal).toHaveTextContent('Amazon Restoration');
  });

  it('copies the project link and shows a toast when Share is clicked', async () => {
    resetStore({ members: [viewerMember()] });
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);

    render(<ProjectDetailPage />);

    await user.click(screen.getByRole('button', { name: /share/i }));

    expect(writeText).toHaveBeenCalledWith(window.location.href);
    expect(showSuccessToast).toHaveBeenCalledWith('Project link copied to clipboard');
  });

  it('shows an error toast when copying the project link fails', async () => {
    resetStore({ members: [viewerMember()] });
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));

    render(<ProjectDetailPage />);

    await user.click(screen.getByRole('button', { name: /share/i }));

    expect(showErrorToast).toHaveBeenCalledWith('Failed to copy project link');
  });
});
