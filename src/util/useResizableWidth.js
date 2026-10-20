import { useCallback, useEffect, useRef, useState } from 'react';

const KEYBOARD_STEP = 16;

const endDragStyles = () => {
  document.body.style.removeProperty('cursor');
  document.body.style.removeProperty('user-select');
};

// Width state for a pane resized by dragging a divider. `grow` is the side
// of the divider the pane sits on ('start' grows when dragging right). When
// `containerRef` is measurable, the width is also capped so `reserve` px of
// the container stay free for the neighboring pane. The returned
// `dividerProps` make the divider a mouse- and keyboard-operable separator.
const useResizableWidth = ({
  initialWidth,
  min,
  max,
  grow,
  containerRef,
  reserve = 0,
}) => {
  const [width, setWidth] = useState(initialWidth);
  const dragRef = useRef(null);

  const clamp = useCallback(
    (value, containerWidth) => {
      const upperBound =
        containerWidth > 0 ? Math.min(max, containerWidth - reserve) : max;
      return Math.max(min, Math.min(upperBound, value));
    },
    [min, max, reserve],
  );
  const containerWidth = () =>
    containerRef?.current?.getBoundingClientRect().width;
  // Dragging or pressing towards the pane's side shrinks it.
  const sign = grow === 'start' ? 1 : -1;

  useEffect(() => {
    const onMouseMove = (e) => {
      const drag = dragRef.current;
      if (drag) {
        setWidth(
          clamp(
            drag.startWidth + sign * (e.clientX - drag.startX),
            drag.containerWidth,
          ),
        );
      }
    };
    const onMouseUp = () => {
      if (dragRef.current) {
        dragRef.current = null;
        endDragStyles();
      }
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      if (dragRef.current) {
        dragRef.current = null;
        endDragStyles();
      }
    };
  }, [clamp, sign]);

  const dividerProps = {
    role: 'separator',
    'aria-orientation': 'vertical',
    'aria-valuenow': width,
    'aria-valuemin': min,
    'aria-valuemax': max,
    tabIndex: 0,
    onMouseDown: (e) => {
      dragRef.current = {
        startX: e.clientX,
        startWidth: width,
        containerWidth: containerWidth(),
      };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      e.preventDefault();
    },
    onKeyDown: (e) => {
      const step = { ArrowLeft: -KEYBOARD_STEP, ArrowRight: KEYBOARD_STEP }[
        e.key
      ];
      if (step) {
        e.preventDefault();
        setWidth((w) => clamp(w + sign * step, containerWidth()));
      }
    },
  };

  return { width, dividerProps };
};

export default useResizableWidth;
