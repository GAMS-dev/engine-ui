import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import QuickOpenPalette from '../components/QuickOpenPalette';

const files = [
  { name: 'main.gms', kind: 'text', content: '' },
  { name: 'data.gdx', kind: 'gdx', bytes: new Uint8Array() },
  { name: 'report.lst', kind: 'text', content: '' },
];

describe('QuickOpenPalette', () => {
  let user;

  beforeEach(() => {
    user = userEvent.setup();
  });

  it('lists every file with no query, filtered by typing', async () => {
    render(
      <QuickOpenPalette files={files} onSelect={() => {}} onClose={() => {}} />,
    );

    expect(screen.getByText('main.gms')).toBeInTheDocument();
    expect(screen.getByText('data.gdx')).toBeInTheDocument();
    expect(screen.getByText('report.lst')).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Go to file…'), 'lst');

    expect(screen.getByText('report.lst')).toBeInTheDocument();
    expect(screen.queryByText('main.gms')).not.toBeInTheDocument();
    expect(screen.queryByText('data.gdx')).not.toBeInTheDocument();
  });

  it('shows a "no matching files" message when nothing matches', async () => {
    render(
      <QuickOpenPalette files={files} onSelect={() => {}} onClose={() => {}} />,
    );
    await user.type(screen.getByPlaceholderText('Go to file…'), 'zzz');
    expect(screen.getByText('No matching files')).toBeInTheDocument();
  });

  it('selects a file by clicking it', async () => {
    const onSelect = vi.fn();
    render(
      <QuickOpenPalette files={files} onSelect={onSelect} onClose={() => {}} />,
    );
    await user.click(screen.getByText('data.gdx'));
    expect(onSelect).toHaveBeenCalledWith('data.gdx');
  });

  it('navigates with arrow keys and selects the highlighted file with Enter', async () => {
    const onSelect = vi.fn();
    render(
      <QuickOpenPalette files={files} onSelect={onSelect} onClose={() => {}} />,
    );
    const input = screen.getByPlaceholderText('Go to file…');
    // main.gms (0) is highlighted by default - down twice lands on
    // report.lst (2).
    await user.type(input, '{ArrowDown}{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenCalledWith('report.lst');
  });

  it('highlights the best match again after the query changes', async () => {
    const onSelect = vi.fn();
    render(
      <QuickOpenPalette files={files} onSelect={onSelect} onClose={() => {}} />,
    );
    const input = screen.getByPlaceholderText('Go to file…');
    await user.type(input, '{ArrowDown}{ArrowDown}a{Enter}');
    expect(onSelect).toHaveBeenCalledWith(
      screen.getAllByRole('option')[0].textContent,
    );
    expect(input).toHaveAttribute('aria-activedescendant', 'quick-open-item-0');
  });

  it('does not move the highlight past either end of the list', async () => {
    const onSelect = vi.fn();
    render(
      <QuickOpenPalette files={files} onSelect={onSelect} onClose={() => {}} />,
    );
    const input = screen.getByPlaceholderText('Go to file…');
    await user.type(input, '{ArrowUp}{ArrowUp}{Enter}');
    expect(onSelect).toHaveBeenCalledWith('main.gms'); // clamped at the top

    onSelect.mockClear();
    await user.type(
      input,
      '{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}',
    );
    expect(onSelect).toHaveBeenCalledWith('report.lst'); // clamped at the bottom
  });

  it('calls onClose when dismissed (Escape, via the underlying Modal)', async () => {
    const onClose = vi.fn();
    render(
      <QuickOpenPalette files={files} onSelect={() => {}} onClose={onClose} />,
    );
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});
