import { ButtonGroup, Dropdown } from 'react-bootstrap';
import { Link } from 'react-router';
import PortalMenu from './PortalMenu';

const OpenEditorLabel = () => (
  <>
    Open Editor <span className="badge bg-warning text-dark ms-1">Beta</span>
  </>
);

export const OpenEditorLink = ({ to }) => (
  <Link to={to} className="btn btn-outline-secondary btn-sm">
    <OpenEditorLabel />
  </Link>
);

export const OpenEditorSplitButton = ({
  id,
  to,
  editorTo,
  variant,
  toggleLabel,
  children,
}) => (
  <Dropdown as={ButtonGroup}>
    <Link to={to} className={`btn btn-sm btn-${variant}`}>
      {children}
    </Link>
    <Dropdown.Toggle split size="sm" variant={variant} id={id}>
      <span className="visually-hidden">{toggleLabel}</span>
    </Dropdown.Toggle>
    <Dropdown.Menu as={PortalMenu} popperConfig={{ strategy: 'fixed' }}>
      <Dropdown.Item as={Link} to={editorTo}>
        <OpenEditorLabel />
      </Dropdown.Item>
    </Dropdown.Menu>
  </Dropdown>
);
