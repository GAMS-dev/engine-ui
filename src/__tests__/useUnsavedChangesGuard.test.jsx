import '@testing-library/jest-dom';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import useUnsavedChangesGuard from '../util/useUnsavedChangesGuard';

const TestHarness = ({ dirty }) => {
  const confirmDialog = useUnsavedChangesGuard(dirty);
  return (
    <div>
      <a href="/elsewhere">Elsewhere</a>
      {/* How react-bootstrap renders a Dropdown.Item by default. */}
      <a href="#" role="button" onClick={() => {}}>
        Delete
      </a>
      {confirmDialog}
    </div>
  );
};

describe('useUnsavedChangesGuard', () => {
  let user;

  beforeEach(() => {
    user = userEvent.setup();
  });

  it('does not show a confirmation when not dirty', async () => {
    render(<TestHarness dirty={false} />);
    const clickEvent = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
    });
    document.querySelector('a').dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(false);
    expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument();
  });

  it('cancels the click and shows a confirmation modal when dirty', async () => {
    render(<TestHarness dirty={true} />);
    const link = screen.getByRole('link', { name: 'Elsewhere' });
    const clickEvent = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
    });
    link.dispatchEvent(clickEvent);

    expect(clickEvent.defaultPrevented).toBe(true);
    expect(await screen.findByText('Please Confirm')).toBeInTheDocument();
  });

  it.each([['ctrlKey'], ['metaKey'], ['shiftKey']])(
    'lets a %s click open the link elsewhere',
    (modifier) => {
      render(<TestHarness dirty={true} />);
      const clickEvent = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        [modifier]: true,
      });
      screen.getByRole('link', { name: 'Elsewhere' }).dispatchEvent(clickEvent);
      expect(clickEvent.defaultPrevented).toBe(false);
      expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument();
    },
  );

  it('hides the modal and leaves the navigation cancelled when Cancel is clicked', async () => {
    render(<TestHarness dirty={true} />);
    await user.click(screen.getByRole('link', { name: 'Elsewhere' }));
    expect(await screen.findByText('Please Confirm')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument(),
    );
  });

  it('replays the original click, letting it fully proceed, once the user confirms leaving', async () => {
    render(<TestHarness dirty={true} />);
    const link = screen.getByRole('link', { name: 'Elsewhere' });
    // The intercepted click never reaches this listener; only the replay does.
    const seenDefaultPrevented = [];
    link.addEventListener('click', (e) =>
      seenDefaultPrevented.push(e.defaultPrevented),
    );

    await user.click(link);
    expect(seenDefaultPrevented).toHaveLength(0);
    expect(await screen.findByText('Please Confirm')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Leave' }));

    expect(seenDefaultPrevented).toEqual([false]);
    await waitFor(() =>
      expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument(),
    );
  });

  it('does not intercept a click on an anchor that was never attached to the document (e.g. a synthetic file-download link)', async () => {
    // As done by downloadBlob in util.jsx.
    render(<TestHarness dirty={true} />);
    const link = document.createElement('a');
    link.href = 'blob:mock-url';
    link.download = 'model.zip';
    link.click();
    expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument();
  });

  it('does not intercept a click on an anchor with a trivial href="#" (e.g. a react-bootstrap Dropdown.Item)', async () => {
    render(<TestHarness dirty={true} />);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument();
  });

  it('does not intercept a click on an anchor with no href attribute at all', async () => {
    render(<TestHarness dirty={true} />);
    const link = document.createElement('a');
    link.textContent = 'No href';
    link.addEventListener('click', () => {});
    document.body.appendChild(link);
    await user.click(link);
    expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument();
    document.body.removeChild(link);
  });

  it('sets returnValue on beforeunload when dirty', () => {
    render(<TestHarness dirty={true} />);
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not intercept beforeunload when not dirty', () => {
    render(<TestHarness dirty={false} />);
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
