import { useEffect, useRef, useState } from 'react';
import ConfirmModal from '../components/ConfirmModal';

const DEFAULT_MESSAGE =
  'You have unsaved changes that will be lost. Leave anyway?';

// useBlocker needs a data router, which this app doesn't use. beforeunload
// covers tab close/reload; a capture-phase click listener runs before Link's
// own handler, so cancelling the click there cancels in-app navigation too.
const useUnsavedChangesGuard = (isDirty, message = DEFAULT_MESSAGE) => {
  const [showConfirm, setShowConfirm] = useState(false);
  const pendingAnchorRef = useRef(null);
  const bypassRef = useRef(false);

  useEffect(() => {
    if (!isDirty) {
      return;
    }

    const handleBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };

    const handleClick = (e) => {
      if (bypassRef.current) {
        return;
      }
      const anchor = e.target.closest('a[href]');
      // react-bootstrap renders Dropdown.Item etc. as <a href="#">, which
      // isn't a navigation.
      const hrefAttr = anchor?.getAttribute('href');
      // Modified clicks open a new tab or window, leaving this one as is.
      if (
        !anchor ||
        anchor.target === '_blank' ||
        anchor.hasAttribute('download') ||
        e.button !== 0 ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.altKey ||
        e.defaultPrevented ||
        !hrefAttr ||
        hrefAttr === '#'
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      pendingAnchorRef.current = anchor;
      setShowConfirm(true);
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('click', handleClick, true);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('click', handleClick, true);
    };
  }, [isDirty]);

  const handleCancel = () => setShowConfirm(false);

  // Replays the intercepted click so Link (or the browser) handles it as usual.
  const handleConfirm = () => {
    setShowConfirm(false);
    const anchor = pendingAnchorRef.current;
    if (!anchor) {
      return;
    }
    bypassRef.current = true;
    anchor.click();
    bypassRef.current = false;
  };

  return (
    <ConfirmModal
      show={showConfirm}
      onCancel={handleCancel}
      onConfirm={handleConfirm}
      confirmLabel="Leave"
    >
      {message}
    </ConfirmModal>
  );
};

export default useUnsavedChangesGuard;
