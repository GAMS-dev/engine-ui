import { act, renderHook } from '@testing-library/react';
import useResizableWidth from '../util/useResizableWidth';

const drag = (result, fromX, toX) => {
  act(() => {
    result.current.dividerProps.onMouseDown({
      clientX: fromX,
      preventDefault: () => {},
    });
  });
  act(() => {
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: toX }));
    document.dispatchEvent(new MouseEvent('mouseup'));
  });
};

const containerOfWidth = (width) => ({
  current: { getBoundingClientRect: () => ({ width }) },
});

describe('useResizableWidth', () => {
  it.each([
    ['start', 100, 300],
    ['end', 100, 100],
  ])(
    "with grow='%s', dragging right by %ipx sets the width to %ipx",
    (grow, delta, expected) => {
      const { result } = renderHook(() =>
        useResizableWidth({ initialWidth: 200, min: 50, max: 500, grow }),
      );
      drag(result, 0, delta);
      expect(result.current.width).toBe(expected);
    },
  );

  it('clamps to min and max', () => {
    const { result } = renderHook(() =>
      useResizableWidth({
        initialWidth: 200,
        min: 50,
        max: 500,
        grow: 'start',
      }),
    );
    drag(result, 0, -1000);
    expect(result.current.width).toBe(50);
    drag(result, 0, 1000);
    expect(result.current.width).toBe(500);
  });

  it('leaves `reserve` px of the container free, but never goes below min', () => {
    const { result, rerender } = renderHook(
      ({ containerRef }) =>
        useResizableWidth({
          initialWidth: 200,
          min: 100,
          max: 500,
          grow: 'start',
          containerRef,
          reserve: 300,
        }),
      { initialProps: { containerRef: containerOfWidth(700) } },
    );
    drag(result, 0, 1000);
    expect(result.current.width).toBe(400);

    rerender({ containerRef: containerOfWidth(350) });
    drag(result, 0, 1000);
    expect(result.current.width).toBe(100);
  });

  it('stops resizing after mouseup', () => {
    const { result } = renderHook(() =>
      useResizableWidth({
        initialWidth: 200,
        min: 50,
        max: 500,
        grow: 'start',
      }),
    );
    drag(result, 0, 50);
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 200 }));
    });
    expect(result.current.width).toBe(250);
  });

  it('resizes with the arrow keys', () => {
    const { result } = renderHook(() =>
      useResizableWidth({ initialWidth: 200, min: 50, max: 500, grow: 'end' }),
    );
    const press = (key) =>
      act(() =>
        result.current.dividerProps.onKeyDown({ key, preventDefault() {} }),
      );
    press('ArrowLeft');
    expect(result.current.width).toBe(216);
    press('ArrowRight');
    press('ArrowRight');
    expect(result.current.width).toBe(184);
    expect(result.current.dividerProps['aria-valuenow']).toBe(184);
  });

  it('restores the page cursor when unmounted mid-drag', () => {
    const { result, unmount } = renderHook(() =>
      useResizableWidth({ initialWidth: 200, min: 50, max: 500, grow: 'end' }),
    );
    act(() =>
      result.current.dividerProps.onMouseDown({
        clientX: 0,
        preventDefault() {},
      }),
    );
    expect(document.body.style.cursor).toBe('col-resize');
    unmount();
    expect(document.body.style.cursor).toBe('');
  });
});
