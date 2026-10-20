import { forwardRef } from 'react';
import { createPortal } from 'react-dom';

// Dropdown.Menu `as` component rendering into <body>, so ancestors' stacking
// contexts can't clip it. Use with `popperConfig={{ strategy: 'fixed' }}`.
const PortalMenu = forwardRef(function PortalMenu(
  // react-bootstrap passes these to non-DOM `as` components; keep them off the div.
  // eslint-disable-next-line no-unused-vars
  { show, close, align, className, children, ...menuProps },
  ref,
) {
  return createPortal(
    <div ref={ref} className={`${className} portal-menu`} {...menuProps}>
      {children}
    </div>,
    document.body,
  );
});

export default PortalMenu;
