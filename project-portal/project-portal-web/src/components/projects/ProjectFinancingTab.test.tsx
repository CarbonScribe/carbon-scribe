import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import ProjectFinancingTab from './ProjectFinancingTab';
import { useStore } from '@/lib/store/store';

vi.mock('@/components/financing/TokenizationStatus', () => ({
  default: ({ projectId }: { projectId: string }) => (
    <div data-testid="mock-tokenization-status">TokenizationStatus for {projectId}</div>
  ),
}));

const defaultStoreState = {
  financingCreditsByProjectId: {},
  financingLoading: {
    isFetchingCredits: false,
    isFetchingForwardSales: false,
    isFetchingPayments: false,
    isFetchingPayouts: false,
    isCalculatingCredits: false,
    isMintingCredits: false,
    isCreatingForwardSale: false,
    isInitiatingPayment: false,
    isDistributingRevenue: false,
    isFetchingCreditStatus: false,
  },
  financingErrors: {
    credits: null,
    forwardSales: null,
    payments: null,
    payouts: null,
    calculateCredits: null,
    mintCredits: null,
    createForwardSale: null,
    initiatePayment: null,
    distributeRevenue: null,
    creditStatus: null,
  },
  fetchFinancingCredits: vi.fn(),
};

function resetStore(stateOverrides = {}) {
  useStore.setState({
    ...defaultStoreState,
    ...stateOverrides,
  } as Partial<ReturnType<typeof useStore.getState>>);
}

describe('ProjectFinancingTab (#904)', () => {
  beforeEach(() => {
    resetStore();
  });

  it('always renders the real tokenization status summary, not placeholder text', () => {
    render(<ProjectFinancingTab projectId="project-1" canManage={false} />);

    expect(screen.getByTestId('mock-tokenization-status')).toHaveTextContent('project-1');
    expect(screen.queryByText(/will appear here/i)).not.toBeInTheDocument();
  });

  it('hides the entry points to the tokenization wizard and forward sales for users without manage permissions', () => {
    render(<ProjectFinancingTab projectId="project-1" canManage={false} />);

    expect(screen.queryByText('Tokenization Wizard')).not.toBeInTheDocument();
    expect(screen.queryByText('Forward Sales')).not.toBeInTheDocument();
  });

  it('shows entry points to the tokenization wizard and forward sales for managers, linking to the project-scoped financing page', () => {
    render(<ProjectFinancingTab projectId="project-1" canManage={true} />);

    const wizardLink = screen.getByRole('link', { name: /tokenization wizard/i });
    expect(wizardLink).toHaveAttribute('href', '/developer/projects/project-1/financing');

    const forwardSaleLink = screen.getByRole('link', { name: /forward sales/i });
    expect(forwardSaleLink).toHaveAttribute('href', '/developer/projects/project-1/financing');
  });
});
