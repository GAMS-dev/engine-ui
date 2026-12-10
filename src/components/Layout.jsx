import React, { Suspense, lazy, useState, useContext, useEffect } from 'react';
import axios from 'axios';
import Header from './Header';
import Sidebar from './Sidebar';
import AuthContext from '../contexts/AuthContext';
import Jobs from './Jobs';
import JobSubmissionForm from './JobSubmissionForm';
import ModelSubmissionForm from './ModelSubmissionForm';
import ClipLoader from './ThemedClipLoader';
import UserInvitationForm from './UserInvitationForm';
import UserChangePassForm from './UserChangePassForm';
import InstancePoolSubmissionForm from './InstancePoolSubmissionForm';
import Job from './Job';
import Models from './Models';
import Users from './Users';
import { Alert } from './Alert';
import AlertContext from '../contexts/AlertContext';
import { Routes, Route, Navigate, matchPath, useLocation } from 'react-router';
import Cleanup from './Cleanup';
import { getResponseError } from '../util/util';
import Webhooks from './Webhooks';
import ServerInfoContext from '../contexts/ServerInfoContext';
import GroupMembers from './GroupMembers';
import WebhookSubmissionForm from './WebhookSubmissionForm';
import AdministrationForm from './AdministrationForm';
import CreateAuthTokenForm from './CreateAuthTokenForm';
import InstancePools from './InstancePools';
import UserSettingsForm from './UserSettingsForm';
import UserSettingsProvider from '../providers/UserSettingsProvider';
import UserEditBundle from './UserEditBundle';
import ServerConfigProvider from '../providers/ServerConfigProvider';
import UserSettingsFormGeneral from './UserSettingsFormGeneral';
import UserSettingsFormWebPush from './UserSettingsFormWebPush';
import Usage from './Usage';
import LicenseUpdateForm from './LicenseUpdateForm';
import UserInstanceUpdateForm from './UserInstanceUpdateForm';
import UserQuotaUpdateForm from './UserQuotaUpdateForm';
import UserUpdateIdentityProviderForm from './UserUpdateIdentityProviderForm';
import UserPermissionUpdateForm from './UserPermissionUpdateForm';
import UserInviteesTree from './UserInviteesTree';
import UsageTimeline from './UsageTimelines';
import Quotas from './Quotas';
import InstanceSubmissionForm from './InstanceSubmissionForm';
import AuthProviderForm from './AuthProviderForm';
import Instances from './Instances';

// Kept out of the main bundle (Monaco, GDX viewer). A failed chunk fetch, e.g.
// a stale chunk after a redeploy, would otherwise leave a blank page.
const ModelFileEditorPage = lazy(() =>
  import('./ModelFileEditorPage').catch(() => ({
    default: () => (
      <div className="alert alert-danger mt-3">
        The editor failed to load, possibly because Engine UI was updated.{' '}
        <button
          type="button"
          className="btn btn-link p-0 align-baseline"
          onClick={() => window.location.reload()}
        >
          Reload the Page
        </button>
      </div>
    ),
  })),
);

const EDITOR_PATHS = [
  '/models/:namespace/drafts/new/editor',
  '/models/:namespace/drafts/:draftId/editor',
  '/models/:namespace/:modelname/editor',
];

const Layout = () => {
  const [{ server, roles, username }] = useContext(AuthContext);
  const [serverInfo] = useContext(ServerInfoContext);
  const alertHook = useState('');
  const [, setAlertMsg] = alertHook;
  const [licenseExpiration, setLicenseExpiration] = useState(null);
  const { pathname } = useLocation();
  // The editor needs the horizontal space; the sidebar shrinks to icons.
  const sidebarCollapsed = EDITOR_PATHS.some((path) =>
    matchPath(path, pathname),
  );

  useEffect(() => {
    const fetchEngineLicense = async () => {
      let elReq;
      try {
        elReq = await axios.get(`${server}/licenses/engine`);
      } catch (err) {
        setAlertMsg(
          `Problems fetching license information. Error message: ${getResponseError(err)}.`,
        );
        return;
      }
      let expirationDate = elReq.data.expiration_date;
      if (expirationDate == null && elReq.data.license != null) {
        expirationDate = 'perpetual';
      }
      setLicenseExpiration(expirationDate);
    };

    if (roles.includes('admin')) {
      fetchEngineLicense();
    }
  }, [serverInfo, server, roles, username, setAlertMsg]);

  return (
    <React.Fragment>
      <AlertContext.Provider value={alertHook}>
        <ServerConfigProvider>
          <UserSettingsProvider>
            <Header
              isAdmin={roles?.includes('admin')}
              licenseExpiration={licenseExpiration}
            />
            <div className="container-fluid scroll-content">
              <div className="row flex-nowrap">
                <div
                  className={`sidebar-container${sidebarCollapsed ? ' collapsed' : ''}`}
                >
                  <Sidebar />
                </div>
                <main className="col" role="main">
                  <Alert />
                  <Routes>
                    <Route path="/hc" element={<Jobs key="hc" />} />
                    <Route path="/jobs/:token" element={<Job />} />
                    <Route
                      path="/new-hc-job"
                      element={<JobSubmissionForm newHcJob={true} />}
                    />
                    <Route
                      path="/new-job"
                      element={<JobSubmissionForm newHcJob={false} />}
                    />
                    <Route path="/new-user" element={<UserInvitationForm />} />
                    <Route
                      path="/models/:namespace/new"
                      element={<ModelSubmissionForm />}
                    />
                    {EDITOR_PATHS.map((path) => (
                      <Route
                        key={path}
                        path={path}
                        element={
                          <Suspense fallback={<ClipLoader />}>
                            <ModelFileEditorPage />
                          </Suspense>
                        }
                      />
                    ))}
                    <Route
                      path="/models/:namespace/:modelname"
                      element={<ModelSubmissionForm />}
                    />
                    <Route
                      path="/groups/:namespace/:label"
                      element={<GroupMembers />}
                    />
                    <Route path="/models" element={<Models />} />
                    <Route path="/models/:selectedNs" element={<Models />} />
                    <Route path="/groups" element={<Models />} />
                    <Route path="/groups/:selectedNs" element={<Models />} />
                    <Route path="/selectedNs" element={<Models />} />
                    <Route path="/nsusers/:selectedNs" element={<Models />} />
                    <Route path="/settings" element={<UserSettingsForm />}>
                      <Route
                        path="general"
                        element={<UserSettingsFormGeneral />}
                      />
                      <Route
                        path="notifications"
                        element={<UserSettingsFormWebPush />}
                      />
                      <Route
                        index
                        element={<Navigate to="general" replace />}
                      />
                    </Route>
                    <Route path="/users" element={<Users />} />
                    <Route
                      path="/users/:userToEdit"
                      element={<UserEditBundle />}
                    >
                      <Route index element={<Navigate to="usage" replace />} />
                      <Route path="usage" element={<Usage />}>
                        <Route
                          index
                          element={<Navigate to="dashboard" replace />}
                        />
                        <Route path="dashboard" element={<Quotas />} />
                        <Route path="timeline" element={<UsageTimeline />} />
                      </Route>
                      <Route
                        path="change_pass"
                        element={<UserChangePassForm hideTitle={true} />}
                      />
                      <Route
                        path="change-pass"
                        element={<UserChangePassForm />}
                      />
                      {roles?.includes('admin') && (
                        <Route
                          path="licenses"
                          element={<LicenseUpdateForm />}
                        />
                      )}
                      {serverInfo.in_kubernetes === true && (
                        <Route
                          path="instances"
                          element={<UserInstanceUpdateForm />}
                        />
                      )}
                      <Route path="quotas" element={<UserQuotaUpdateForm />} />
                      <Route
                        path="identity_provider"
                        element={<UserUpdateIdentityProviderForm />}
                      />
                      <Route
                        path="permissions"
                        element={<UserPermissionUpdateForm />}
                      />
                      <Route path="invitees" element={<UserInviteesTree />} />
                    </Route>
                    <Route path="/cleanup" element={<Cleanup />} />
                    <Route
                      path="/auth-token"
                      element={<CreateAuthTokenForm />}
                    />
                    {roles && roles.includes('admin') && (
                      <Route
                        path="/administration"
                        element={
                          <AdministrationForm
                            setLicenseExpiration={setLicenseExpiration}
                          />
                        }
                      >
                        <Route
                          index
                          element={<Navigate to="authproviders" replace />}
                        />
                        <Route
                          path="authproviders"
                          element={<AuthProviderForm />}
                        />
                        <Route path="instances">
                          <Route
                            path="update"
                            element={<InstanceSubmissionForm />}
                          >
                            <Route
                              path=":label"
                              element={<InstanceSubmissionForm />}
                            />
                          </Route>
                          <Route index element={<Instances />} />
                        </Route>
                      </Route>
                    )}
                    <Route path="/webhooks" element={<Webhooks />} />
                    <Route
                      path="/webhooks/create"
                      element={<WebhookSubmissionForm />}
                    />
                    {serverInfo.in_kubernetes === true && (
                      <Route path="/pools" element={<InstancePools />} />
                    )}
                    {serverInfo.in_kubernetes === true && (
                      <Route
                        path="/pools/new"
                        element={<InstancePoolSubmissionForm />}
                      />
                    )}
                    <Route path="*" element={<Jobs key="jobs" />} />
                  </Routes>
                </main>
              </div>
            </div>
          </UserSettingsProvider>
        </ServerConfigProvider>
      </AlertContext.Provider>
    </React.Fragment>
  );
};

export default Layout;
