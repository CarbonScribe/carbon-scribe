import React, { useRef } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import Modal from './Modal';

function Dialog({ onClose, closeOnBackdropClick }: { onClose: () => void; closeOnBackdropClick?: boolean }) {
  return (
    <Modal isOpen onClose={onClose} labelledBy="dialog-title" closeOnBackdropClick={closeOnBackdropClick}>
      <h2 id="dialog-title">Example dialog</h2>
      <button type="button">First</button>
      <button type="button">Second</button>
      <button type="button" onClick={onClose}>
        Close
      </button>
    </Modal>
  );
}

function Harness() {
  const [open, setOpen] = React.useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      {open && <Dialog onClose={() => setOpen(false)} />}
    </div>
  );
}

describe('Modal (#905)', () => {
  it('exposes dialog semantics with aria-labelledby pointing at the title', () => {
    render(<Dialog onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'dialog-title');
  });

  it('focuses the first focusable element on open', () => {
    render(<Dialog onClose={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'First' })).toHaveFocus();
  });

  it('traps Tab focus inside the dialog, wrapping from last back to first', async () => {
    const user = userEvent.setup();
    render(<Dialog onClose={vi.fn()} />);

    const first = screen.getByRole('button', { name: 'First' });
    const second = screen.getByRole('button', { name: 'Second' });
    const close = screen.getByRole('button', { name: 'Close' });

    expect(first).toHaveFocus();
    await user.tab();
    expect(second).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab();
    expect(first).toHaveFocus();
    await user.tab({ shift: true });
    expect(close).toHaveFocus();
  });

  it('closes the dialog when Escape is pressed', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Dialog onClose={onClose} />);

    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes when clicking the backdrop by default', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { container } = render(<Dialog onClose={onClose} />);

    await user.click(container.firstChild as Element);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close on backdrop click when closeOnBackdropClick is false', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { container } = render(<Dialog onClose={onClose} closeOnBackdropClick={false} />);

    await user.click(container.firstChild as Element);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('restores focus to the opener after closing', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.getByRole('button', { name: 'Open dialog' })).toHaveFocus();
  });

  it('honors an explicit initialFocusRef', () => {
    function WithRef() {
      const closeRef = useRef<HTMLButtonElement>(null);
      return (
        <Modal isOpen onClose={vi.fn()} labelledBy="t" initialFocusRef={closeRef}>
          <h2 id="t">Title</h2>
          <button type="button">First</button>
          <button type="button" ref={closeRef}>
            Safe default
          </button>
        </Modal>
      );
    }

    render(<WithRef />);
    expect(screen.getByRole('button', { name: 'Safe default' })).toHaveFocus();
  });
});
