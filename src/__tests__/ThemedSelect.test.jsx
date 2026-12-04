import { createRef, memo, useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

import Select from '../components/ThemedSelect';

const options = [
  { value: 'a', label: 'Option A' },
  { value: 'b', label: 'Option B' },
];

const FieldsetForm = ({ initiallyDisabled }) => {
  const [disabled, setDisabled] = useState(initiallyDisabled);
  return (
    <>
      <fieldset disabled={disabled}>
        <label htmlFor="sel">Pick</label>
        <Select inputId="sel" classNamePrefix="sel" options={options} />
      </fieldset>
      <button type="button" onClick={() => setDisabled((d) => !d)}>
        Toggle
      </button>
    </>
  );
};

// A disabled fieldset already disables the native input, so check
// react-select's own disabled state (which drives its disabled styling).
const control = (container) => container.querySelector('.sel__control');
const isSelectDisabled = (container) =>
  control(container).classList.contains('sel__control--is-disabled');

describe('ThemedSelect', () => {
  it('is disabled inside a disabled fieldset', () => {
    const { container } = render(<FieldsetForm initiallyDisabled={true} />);

    expect(isSelectDisabled(container)).toBe(true);
  });

  it('follows the fieldset when it is toggled', () => {
    const { container } = render(<FieldsetForm initiallyDisabled={false} />);

    expect(isSelectDisabled(container)).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Toggle' }));
    expect(isSelectDisabled(container)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Toggle' }));
    expect(isSelectDisabled(container)).toBe(false);
    fireEvent.mouseDown(control(container), { button: 0 });
    expect(screen.getByText('Option A')).toBeInTheDocument();
  });

  it('follows the fieldset when it does not re-render itself', async () => {
    const MemoSelect = memo(function MemoSelect() {
      return <Select classNamePrefix="sel" options={options} />;
    });
    const MemoForm = () => {
      const [disabled, setDisabled] = useState(false);
      return (
        <>
          <fieldset disabled={disabled}>
            <MemoSelect />
          </fieldset>
          <button type="button" onClick={() => setDisabled((d) => !d)}>
            Toggle
          </button>
        </>
      );
    };
    const { container } = render(<MemoForm />);

    fireEvent.click(screen.getByRole('button', { name: 'Toggle' }));
    await waitFor(() => expect(isSelectDisabled(container)).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: 'Toggle' }));
    await waitFor(() => expect(isSelectDisabled(container)).toBe(false));
  });

  it('forwards a ref passed by the caller', () => {
    const ref = createRef();
    render(<Select ref={ref} options={options} />);

    expect(typeof ref.current?.focus).toBe('function');
  });

  it('passes its own styles as base to caller styles', () => {
    const control = vi.fn((base) => base);
    render(<Select options={options} styles={{ control }} />);

    expect(control).toHaveBeenCalledWith(
      expect.objectContaining({ borderColor: 'var(--bs-border-color)' }),
      expect.anything(),
    );
  });

  it('is disabled by isDisabled without a fieldset', () => {
    const { container } = render(
      <Select classNamePrefix="sel" options={options} isDisabled={true} />,
    );

    expect(isSelectDisabled(container)).toBe(true);
  });
});
