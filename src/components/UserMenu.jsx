import { useContext, useState } from 'react';
import { Dropdown } from 'react-bootstrap';
import { User } from 'lucide-react';
import { Link } from 'react-router';
import AuthContext from '../contexts/AuthContext';
import QuotaWidget from './QuotaWidget';
import PortalMenu from './PortalMenu';

export const UserMenu = () => {
  const [{ username, isIDPManaged }] = useContext(AuthContext);
  const [dropdownExpanded, setDropdownExpanded] = useState(false);
  return (
    <>
      <li className="nav-item">
        <Dropdown
          show={dropdownExpanded}
          onToggle={() => setDropdownExpanded((current) => !current)}
          className="d-inline"
        >
          <Dropdown.Toggle variant="link">
            <User className="feather" size={12} />
            <span className="username-container">{username}</span>
          </Dropdown.Toggle>
          <Dropdown.Menu
            as={PortalMenu}
            className="user-menu"
            popperConfig={{ strategy: 'fixed' }}
          >
            <Dropdown.Item as={Link} to={`/users/${username}`}>
              <small>Usage</small>
            </Dropdown.Item>
            <Dropdown.Item as={Link} to="/settings">
              <small>Settings</small>
            </Dropdown.Item>
            <Dropdown.Item as={Link} to="/auth-token">
              <small>Create Authentication Token</small>
            </Dropdown.Item>
            {isIDPManaged !== true && (
              <Dropdown.Item as={Link} to={`/users/${username}/change_pass`}>
                <small>Change Password</small>
              </Dropdown.Item>
            )}
            <Dropdown.Item as={Link} to="/logout">
              <small>Sign Out</small>
            </Dropdown.Item>
            <Dropdown.Divider />
            <QuotaWidget
              isVisible={dropdownExpanded}
              className="dropdown-item dropdown-item-static small pe-none"
            />
          </Dropdown.Menu>
        </Dropdown>
      </li>
    </>
  );
};

export default UserMenu;
