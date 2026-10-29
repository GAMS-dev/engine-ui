import { useEffect, useContext, useState, useRef } from 'react';
import {
  Send,
  Folder,
  RefreshCw,
  Trash2,
  Save,
  Users,
  Search,
} from 'lucide-react';
import { Link, useNavigate, useLocation, useParams } from 'react-router';
import AlertContext from '../contexts/AlertContext';
import AuthContext from '../contexts/AuthContext';
import Table from './Table';
import TimeDisplay from './TimeDisplay';
import ModelActionsButtonGroup from './ModelActionsButtonGroup';
import AddNamespaceModal from './AddNamespaceModal';
import RemoveNamespaceModal from './RemoveNamespaceModal';
import NamespaceQuotaUpdateForm from './NamespaceQuotaUpdateForm';
import {
  getResponseError,
  modelEditorPath,
  draftEditorPath,
} from '../util/util';
import {
  draftScope,
  listDrafts,
  deleteDraft,
  pruneModelStates,
  listUnsavedModelStateNames,
} from '../util/modelDrafts';
import axios from 'axios';
import AddUserGroupModal from './AddUserGroupModal';
import GroupActionsButtonGroup from './GroupActionsButtonGroup';
import { Tab, Tabs } from 'react-bootstrap';
import { UserLink } from './UserLink';
import ClipLoader from './ThemedClipLoader';
import ConfirmModal from './ConfirmModal';
import { OpenEditorSplitButton } from './OpenEditor';

// Its own component, so the dialog doesn't re-render (and re-sort) the table.
const DraftActionsButtonGroup = ({ namespace, scope, draftId, onDeleted }) => {
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  return (
    <div className="d-flex gap-1">
      <Link
        to={draftEditorPath(namespace, draftId)}
        className="btn btn-sm btn-outline-secondary"
      >
        Open
      </Link>
      <button
        type="button"
        className="btn btn-sm btn-outline-danger"
        onClick={() => setShowDeleteDialog(true)}
      >
        Delete
      </button>
      <ConfirmModal
        show={showDeleteDialog}
        onCancel={() => setShowDeleteDialog(false)}
        onConfirm={() => {
          setShowDeleteDialog(false);
          deleteDraft(scope, draftId);
          onDeleted(draftId);
        }}
        confirmLabel="Delete"
      >
        Delete this local draft? This only removes it from this browser and
        cannot be undone.
      </ConfirmModal>
    </div>
  );
};

const Models = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { selectedNs } = useParams();
  const refSelectedNs = useRef(selectedNs);
  const [{ jwt, server, roles, username }] = useContext(AuthContext);
  const [, setAlertMsg] = useContext(AlertContext);

  const [refresh, setRefresh] = useState(0);
  const [refreshModels, setRefreshModels] = useState(0);
  const [tabSelected, setTabSelected] = useState(
    location.pathname.startsWith('/models')
      ? 'models'
      : location.pathname.startsWith('/nsusers')
        ? 'nsusers'
        : 'groups',
  );
  const [isLoading, setIsLoading] = useState(true);
  const [globalIsLoading, setGlobalIsLoading] = useState(true);
  const [models, setModels] = useState([]);
  const [userGroups, setUserGroups] = useState([]);
  const [users, setUsers] = useState([]);
  const [namespace, setNamespace] = useState({ name: '', permission: 0 });
  const [availableNamespaces, setAvailableNamespaces] = useState([]);
  const [nsFilter, setNsFilter] = useState('');
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [showNsModal, setShowNsModal] = useState(false);
  const [showRemoveNsModal, setShowRemoveNsModal] = useState(false);
  const [showQuotaModal, setShowQuotaModal] = useState(false);
  // Local drafts and edits only change here or in the editor, which
  // remounts this page on the way back.
  const [drafts, setDrafts] = useState([]);
  const [unsavedModelNames, setUnsavedModelNames] = useState(new Set());
  const scope = draftScope(server, username, namespace.name);
  useEffect(() => {
    setDrafts(namespace.name ? listDrafts(scope) : []);
    setUnsavedModelNames(
      namespace.name ? listUnsavedModelStateNames(scope) : new Set(),
    );
  }, [namespace.name, scope]);

  useEffect(() => {
    const fetchData = async () => {
      let nsReq;
      try {
        nsReq = await axios.get(`${server}/namespaces/`, {
          headers: { 'X-Fields': 'name,permissions' },
        });
      } catch (err) {
        setAlertMsg(
          `Problems while retrieving namespaces. Error message: ${getResponseError(err)}.`,
        );
        setGlobalIsLoading(false);
        return;
      }
      const availableNsTmp = nsReq.data
        .map((ns) => ({
          name: ns.name,
          permission:
            roles && roles.includes('admin')
              ? [7]
              : ns.permissions
                  .filter(
                    (perm) => perm.username === username && perm.permission > 1,
                  )
                  .map((perm) => perm.permission),
        }))
        .filter((ns) => ns.permission.length > 0)
        .sort((a, b) => ('' + a.name).localeCompare(b.name));
      if (availableNsTmp.length === 0) {
        setAlertMsg('You do not have permissions to see any namespaces.');
        setGlobalIsLoading(false);
        return;
      }
      setAvailableNamespaces(availableNsTmp);
      if (refSelectedNs.current) {
        const nsIdx = availableNsTmp.findIndex(
          (el) => el.name === refSelectedNs.current,
        );
        if (nsIdx === -1) {
          setNamespace(availableNsTmp[0]);
        } else {
          setNamespace(availableNsTmp[nsIdx]);
        }
      } else {
        setNamespace(availableNsTmp[0]);
      }
      setGlobalIsLoading(false);
    };
    fetchData();
  }, [jwt, server, roles, username, refresh, setAlertMsg]);

  useEffect(() => {
    const fetchGroupsData = async () => {
      let nsReq;
      try {
        nsReq = await axios.get(
          `${server}/namespaces/${encodeURIComponent(namespace.name)}/user-groups`,
        );
      } catch (err) {
        setAlertMsg(
          `Problems while retrieving registered models. Error message: ${getResponseError(err)}.`,
        );
        setIsLoading(false);
        return;
      }
      const groupsTmp = nsReq.data
        .map((group) => ({
          id: group.label,
          label: group.label,
          created_at: group.created_at,
          created_by: group.created_by,
          no_members: group.members.length,
        }))
        .sort((a, b) => ('' + a.label).localeCompare(b.label));
      setUserGroups(groupsTmp);
      setIsLoading(false);
    };

    const fetchUsersData = async () => {
      let nsReq;
      try {
        nsReq = await axios.get(`${server}/namespaces/`, {
          headers: { 'X-Fields': 'name,permissions' },
        });
      } catch (err) {
        setAlertMsg(
          `Problems while retrieving users in namespace. Error message: ${getResponseError(err)}.`,
        );
        setIsLoading(false);
        return;
      }
      setUsers(
        nsReq.data
          .filter((ns) => ns.name === namespace.name)[0]
          .permissions.filter((user) => user.permission > 0)
          .map((user) => ({ ...user, id: user.username }))
          .sort((a, b) => ('' + a.username).localeCompare(b.username)),
      );
      setIsLoading(false);
    };

    const fetchModelsData = async () => {
      let nsReq;
      try {
        nsReq = await axios.get(
          `${server}/namespaces/${encodeURIComponent(namespace.name)}`,
        );
      } catch (err) {
        setAlertMsg(
          `Problems while retrieving registered models. Error message: ${getResponseError(err)}.`,
        );
        setIsLoading(false);
        return;
      }
      if (nsReq.data.length > 0) {
        setModels(
          nsReq.data
            .map((model) => ({ ...model, id: model.name }))
            .sort((a, b) => ('' + a.name).localeCompare(b.name)),
        );
      } else {
        setModels([]);
      }
      // Drop local editor state of models that are no longer registered.
      pruneModelStates(
        scope,
        nsReq.data.map((model) => model.name),
      );
      setIsLoading(false);
    };

    if (!namespace || namespace.name === '') {
      return;
    }
    setIsLoading(true);
    refSelectedNs.current = namespace.name;
    if (tabSelected === 'groups') {
      navigate('/groups/' + encodeURIComponent(namespace.name));
      fetchGroupsData();
    } else if (tabSelected === 'nsusers') {
      navigate('/nsusers/' + encodeURIComponent(namespace.name));
      fetchUsersData();
    } else {
      navigate('/models/' + encodeURIComponent(namespace.name));
      fetchModelsData();
    }
  }, [
    server,
    namespace,
    scope,
    navigate,
    refreshModels,
    setAlertMsg,
    tabSelected,
  ]);

  const updateNamespace = (e) => {
    if (e.target.dataset.ns) {
      setNamespace({
        name: e.target.dataset.ns,
        permission: parseInt(e.target.dataset.permission, 10),
      });
    }
  };
  const handleAddNamespace = () => {
    setAlertMsg('success:Namespace successfully added!');
    setRefresh((refreshCnt) => ({
      refresh: refreshCnt + 1,
    }));
  };
  const handleRemoveNamespace = () => {
    setAlertMsg('success:Namespace successfully removed!');
    setRefresh((refreshCnt) => ({
      refresh: refreshCnt + 1,
    }));
  };
  const handleUpdateQuota = () => {
    setAlertMsg('success:Namespace quota successfully updated!');
  };
  const filteredNamespaces = availableNamespaces.filter((ns) =>
    ns.name.toLowerCase().includes(nsFilter.trim().toLowerCase()),
  );

  const modelRows = [
    ...models.map((m) => ({
      ...m,
      hasLocalEdits: unsavedModelNames.has(m.name),
    })),
    ...drafts.map((draft) => ({
      id: `draft:${draft.id}`,
      draftId: draft.id,
      name: draft.name,
      upload_date: draft.updatedAt,
      length: (draft.files ?? []).reduce(
        (sum, f) =>
          sum + (f.kind === 'text' ? (f.content?.length ?? 0) : (f.size ?? 0)),
        0,
      ),
      isDraft: true,
    })),
  ];

  const handleDraftDeleted = (draftId) =>
    setDrafts((prev) => prev.filter((d) => d.id !== draftId));

  return (
    <>
      <div className="d-flex justify-content-between flex-wrap flex-md-nowrap align-items-center pt-3 pb-2 mb-3 border-bottom">
        <h1 className="h2">Namespaces</h1>
      </div>
      {globalIsLoading ? (
        <ClipLoader />
      ) : (
        <div className="row">
          <div className="col-md-4 col-12 mt-1 fw-bold">Namespace</div>
          <div className="col-md-8 col-12 mt-1 order-2 order-md-1">
            <div className="btn-toolbar mb-2 mb-md-0 float-end">
              <div className="btn-group me-2">
                {roles && roles.includes('admin') && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-primary"
                      onClick={() => {
                        setShowNsModal(true);
                      }}
                    >
                      Add Namespace
                      <Folder size={12} className="ms-2" />
                    </button>
                    {namespace && namespace.name && (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-primary"
                        onClick={() => {
                          setShowQuotaModal(true);
                        }}
                      >
                        Edit Quota
                        <Save size={12} className="ms-2" />
                      </button>
                    )}
                  </>
                )}
                {(namespace.permission & 2) === 2 && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-primary"
                      onClick={() => {
                        setShowGroupModal(true);
                      }}
                    >
                      Add Group
                      <Users size={12} className="ms-2" />
                    </button>
                    <OpenEditorSplitButton
                      id="add-model-toggle"
                      to={`/models/${encodeURIComponent(namespace.name)}/new`}
                      editorTo={modelEditorPath(namespace.name)}
                      variant="outline-primary"
                      toggleLabel="More add-model options"
                    >
                      Add Model
                      <Send size={12} className="ms-2" />
                    </OpenEditorSplitButton>
                  </>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  onClick={() => {
                    setRefresh(refresh + 1);
                  }}
                >
                  Refresh
                  <RefreshCw size={12} className="ms-2" />
                </button>
              </div>
            </div>
          </div>
          <div className="namespace-list-col col-md-4 col-12 order-1 order-md-2 mt-1">
            <div className="namespace-panel">
              {availableNamespaces.length > 5 && (
                <div className="namespace-search">
                  <Search size={14} className="namespace-search-icon" />
                  <input
                    type="text"
                    className="form-control form-control-sm"
                    placeholder="Filter namespaces..."
                    value={nsFilter}
                    onChange={(e) => setNsFilter(e.target.value)}
                  />
                </div>
              )}
              <ul
                className="list-group namespace-list"
                id="list-tab"
                role="tablist"
                onClick={updateNamespace}
              >
                {availableNamespaces.length ? (
                  filteredNamespaces.length ? (
                    filteredNamespaces.map((ns) => (
                      <li
                        key={ns.name}
                        data-ns={ns.name}
                        data-permission={ns.permission}
                        className={`list-group-item list-group-item-action${ns.name === namespace.name ? ' active' : ''}`}
                      >
                        {ns.name}
                        {ns.name === namespace.name &&
                          roles.find((role) => role === 'admin') !==
                            undefined && (
                            <span className="float-end">
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                onClick={() => {
                                  setShowRemoveNsModal(true);
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                            </span>
                          )}
                      </li>
                    ))
                  ) : (
                    <li className="list-group-item text-body-secondary text-center">
                      No namespaces match &quot;{nsFilter}&quot;
                    </li>
                  )
                ) : (
                  'No Namespace Found'
                )}
              </ul>
            </div>
          </div>
          <div className="col-md-8 col-12 order-4 mt-1">
            {availableNamespaces.length ? (
              <Tabs
                activeKey={tabSelected}
                onSelect={(k) => {
                  navigate(`/${k}/${encodeURIComponent(namespace.name)}`);
                  setTabSelected(k);
                }}
              >
                <Tab eventKey="models" title="Models">
                  <Table
                    data={modelRows}
                    noDataMsg="No Model Found"
                    isLoading={isLoading}
                    displayFields={[
                      {
                        field: 'name,isDraft,draftId,hasLocalEdits',
                        column: 'Model',
                        sorter: 'alphabetical',
                        displayer: (name, isDraft, draftId, hasLocalEdits) =>
                          isDraft ? (
                            <Link
                              to={draftEditorPath(namespace.name, draftId)}
                              className="fst-italic"
                              title="Local-only draft - not yet saved to the server"
                            >
                              {name}
                              <span className="badge bg-secondary ms-2">
                                local only
                              </span>
                            </Link>
                          ) : (
                            <>
                              {String(name)}
                              {hasLocalEdits && (
                                <span
                                  className="badge bg-warning text-dark ms-2"
                                  title="This model has local edits not yet saved to the server"
                                >
                                  unsaved changes
                                </span>
                              )}
                            </>
                          ),
                      },
                      {
                        field: 'upload_date',
                        column: 'Upload date',
                        sorter: 'datetime',
                        displayer: (e) => <TimeDisplay time={e} />,
                      },
                      {
                        field: 'length',
                        column: 'Size',
                        sorter: 'numerical',
                        displayer: (size) =>
                          size >= 1e6
                            ? `${(size / 1e6).toFixed(2)}MB`
                            : `${(size / 1e3).toFixed(2)}KB`,
                      },
                      {
                        field: 'id,isDraft,draftId',
                        column: 'Actions',
                        displayer: (id, isDraft, draftId) =>
                          isDraft ? (
                            <DraftActionsButtonGroup
                              namespace={namespace.name}
                              scope={scope}
                              draftId={draftId}
                              onDeleted={handleDraftDeleted}
                            />
                          ) : (
                            <ModelActionsButtonGroup
                              id={id}
                              namespace={namespace}
                              server={server}
                              setRefresh={setRefreshModels}
                            />
                          ),
                      },
                    ]}
                    idFieldName="id"
                    sortedAsc={true}
                    sortedCol="name"
                  />
                </Tab>
                <Tab eventKey="groups" title="Groups">
                  <Table
                    data={userGroups}
                    noDataMsg="No Group Found"
                    isLoading={isLoading}
                    displayFields={[
                      {
                        field: 'label',
                        column: 'Label',
                        sorter: 'alphabetical',
                        displayer: String,
                      },
                      {
                        field: 'created_at',
                        column: 'Created',
                        sorter: 'datetime',
                        displayer: (e) => <TimeDisplay time={e} />,
                      },
                      {
                        field: 'created_by',
                        column: 'Created By',
                        sorter: 'alphabetical',
                        displayer: (user) => <UserLink user={user} />,
                      },
                      {
                        field: 'no_members',
                        column: 'Members',
                        sorter: 'numerical',
                        displayer: Number,
                      },
                      {
                        field: 'id',
                        column: 'Actions',
                        displayer: (id) => (
                          <GroupActionsButtonGroup
                            id={id}
                            namespace={namespace}
                            server={server}
                            roles={roles}
                            setRefresh={setRefreshModels}
                          />
                        ),
                      },
                    ]}
                    idFieldName="id"
                    sortedAsc={true}
                    sortedCol="label"
                  />
                </Tab>
                <Tab eventKey="nsusers" title="Users">
                  <Table
                    data={users}
                    noDataMsg="No User Found"
                    isLoading={isLoading}
                    displayFields={[
                      {
                        field: 'id,username',
                        column: 'User',
                        sorter: 'alphabetical',
                        displayer: (username) => (
                          <UserLink
                            user={{ username: username, deleted: false }}
                          />
                        ),
                      },
                      {
                        field: 'permission',
                        column: 'Permissions',
                        sorter: 'numerical',
                        displayer: (num) => (
                          <>
                            {num}
                            {num & 4 ? (
                              <sup>
                                <span className="badge rounded-pill bg-secondary ms-1">
                                  read
                                </span>
                              </sup>
                            ) : (
                              <></>
                            )}
                            {num & 2 ? (
                              <sup>
                                <span className="badge rounded-pill bg-secondary ms-1">
                                  write
                                </span>
                              </sup>
                            ) : (
                              <></>
                            )}
                            {num & 1 ? (
                              <sup>
                                <span className="badge rounded-pill bg-secondary ms-1">
                                  execute
                                </span>
                              </sup>
                            ) : (
                              <></>
                            )}
                          </>
                        ),
                      },
                    ]}
                    idFieldName="id"
                    sortedAsc={true}
                    sortedCol="id"
                  />
                </Tab>
              </Tabs>
            ) : (
              'No Namespace Found'
            )}
          </div>
        </div>
      )}
      <AddNamespaceModal
        showDialog={showNsModal}
        setShowDialog={setShowNsModal}
        handleSuccess={handleAddNamespace}
        existingNamespaces={availableNamespaces.map((ns) => ns.name)}
      />
      <RemoveNamespaceModal
        showDialog={showRemoveNsModal}
        setShowDialog={setShowRemoveNsModal}
        handleSuccess={handleRemoveNamespace}
        namespace={namespace.name}
      />
      <AddUserGroupModal
        showDialog={showGroupModal}
        setShowDialog={setShowGroupModal}
        handleSuccess={() => setRefresh((cnt) => cnt + 1)}
        namespace={namespace.name}
      />
      <NamespaceQuotaUpdateForm
        showDialog={showQuotaModal}
        setShowDialog={setShowQuotaModal}
        handleSuccess={handleUpdateQuota}
        namespace={namespace.name}
      />
    </>
  );
};

export default Models;
