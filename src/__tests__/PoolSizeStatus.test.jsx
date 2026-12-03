import { render } from '@testing-library/react';
import '@testing-library/jest-dom';

import PoolSizeStatus from '../components/PoolSizeStatus';

const fixed = { size: 2, min_size: 2, max_size: 2 };
const smart = { size: 2, min_size: 1, max_size: 4 };

describe('PoolSizeStatus', () => {
  it.each([
    ['a fixed pool at its size', { ...fixed, size_active: 2, size_pending: 0 }],
    ['a pool without worker counts', fixed],
  ])('shows nothing for %s', (_, pool) => {
    const { container } = render(<PoolSizeStatus {...pool} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    [
      'a pool below its size',
      { ...fixed, size: 4, size_active: 2, size_pending: 2 },
      'scaling up',
    ],
    [
      'a pool above its size',
      { ...fixed, size_active: 4, size_pending: 0 },
      'scaling down',
    ],
    [
      'a pool with more pending than needed',
      { ...fixed, size_active: 1, size_pending: 2 },
      'scaling down',
    ],
    [
      'a smart pool at its size',
      { ...smart, size_active: 2, size_pending: 0 },
      'Smart 1-4',
    ],
    [
      'a smart pool adding workers',
      { ...smart, size: 3, size_active: 2, size_pending: 1 },
      'Smart 1-4 · scaling up',
    ],
  ])('shows %s as "%s"', (_, pool, text) => {
    const { container } = render(<PoolSizeStatus {...pool} />);
    expect(container.textContent).toBe(text);
  });

  it('colors smart pools differently from fixed ones', () => {
    const { container, rerender } = render(
      <PoolSizeStatus {...smart} size_active={2} size_pending={0} />,
    );
    expect(container.firstChild).toHaveClass('bg-primary-subtle');
    rerender(<PoolSizeStatus {...fixed} size_active={1} size_pending={0} />);
    expect(container.firstChild).toHaveClass('bg-body-tertiary');
    expect(container.querySelector('.spinner-grow')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
  });
});
