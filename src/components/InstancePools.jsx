import { useEffect, useContext, useState } from 'react';
import { Link } from 'react-router';
import { Button, Modal } from 'react-bootstrap';
import { Layers, RefreshCw } from 'lucide-react';
import AuthContext from '../contexts/AuthContext';
import AlertContext from '../contexts/AlertContext';
import Table from './Table';
import { formatInstancesSelectInput, getResponseError } from '../util/util';
import InstancePoolsActionsButtonGroup from './InstancePoolsActionsButtonGroup';
import { AUTOSCALING_KEYS } from '../util/instancePools';
import PoolSizeStatus from './PoolSizeStatus';
import axios from 'axios';
import SubmitButton from './SubmitButton';
import { UserLink } from './UserLink';
import ServerConfigContext from '../contexts/ServerConfigContext';
import UserSettingsContext from '../contexts/UserSettingsContext';

const InstancePools = () => {
  const [{ jwt, server, username, roles }] = useContext(AuthContext);
  const [isLoading, setIsLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [userInvitees, setUserInvitees] = useState([username]);
  const [instancePools, setInstancesPools] = useState([]);
  const [showInstancePoolAccessModal, setShowInstancePoolAccessModal] =
    useState(false);
  const [poolAccessIsSubmitting, setPoolAccessIsSubmitting] = useState(false);
  const [poolAccessSubmissionError, setPoolAccessSubmissionError] =
    useState('');
  const [, setAlertMsg] = useContext(AlertContext);
  const [serverConfig, setServerConfig] = useContext(ServerConfigContext);
  const [userSettings] = useContext(UserSettingsContext);

  const instancePoolsEnabled =
    serverConfig.instance_pool_access === 'ENABLED' ||
    (['INVITER_ONLY', 'ADMIN_ONLY'].includes(
      serverConfig.instance_pool_access,
    ) &&
      roles?.includes('admin') === true) ||
    (serverConfig.instance_pool_access === 'INVITER_ONLY' &&
      roles?.includes('inviter') === true);

  useEffect(() => {
    const fetchInstances = async () => {
      setIsLoading(true);
      try {
        const instancePoolData = await axios.get(
          `${server}/usage/pools/${encodeURIComponent(username)}`,
        );
        if (roles?.includes('inviter') === true) {
          const userInvitees = await axios.get(`${server}/users/`);
          setUserInvitees(
            userInvitees.data
              .filter((user) => user.deleted === false)
              .map((user) => user.username),
          );
        } else {
          setUserInvitees([username]);
        }
        setInstancesPools(instancePoolData.data.instance_pools_available);
      } catch (err) {
        setAlertMsg(
          `An error occurred fetching instances. Error message: ${getResponseError(err)}.`,
        );
        return;
      }
      setIsLoading(false);
    };
    fetchInstances();
  }, [jwt, server, username, roles, refresh, setAlertMsg]);

  const setInstancePoolAccessConfig = async (accessConfig) => {
    setPoolAccessIsSubmitting(true);
    setPoolAccessSubmissionError('');
    try {
      await setServerConfig({ instance_pool_access: accessConfig });
    } catch (err) {
      setPoolAccessSubmissionError(
        `Problems updating instance pool access configuration. Error message: ${getResponseError(err)}.`,
      );
      setPoolAccessIsSubmitting(false);
      return;
    }
    setPoolAccessIsSubmitting(false);
    setShowInstancePoolAccessModal(false);
  };

  return (
    <div>
      <div className="d-flex justify-content-between flex-wrap flex-md-nowrap align-items-center pt-3 pb-2 mb-3 border-bottom">
        <h1 className="h2">Instance Pools</h1>
        <div className="btn-toolbar mb-2 mb-md-0">
          <div className="btn-group me-2">
            {instancePoolsEnabled ? (
              <Link
                to="/pools/new"
                className="btn btn-sm btn-outline-primary h-100"
              >
                New Instance Pool
                <Layers size={12} className="ms-2" />
              </Link>
            ) : (
              <></>
            )}
            {roles &&
              roles.includes('admin') &&
              serverConfig.instance_pool_access !== 'ENABLED' && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary h-100"
                  onClick={() => setShowInstancePoolAccessModal('enable')}
                >
                  Enable Instance Pools
                </button>
              )}
            {roles &&
              roles.includes('admin') &&
              serverConfig.instance_pool_access !== 'DISABLED' && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary h-100"
                  onClick={() => setShowInstancePoolAccessModal('disable')}
                >
                  Disable Instance Pools
                </button>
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
      {serverConfig.instance_pool_access === 'DISABLED' ? (
        <p className="text-center">Instance pools disabled</p>
      ) : (
        <Table
          data={instancePools}
          noDataMsg="No Instance Pools Found"
          isLoading={isLoading}
          displayFields={[
            {
              field: 'label',
              column: 'Instance Label',
              sorter: 'alphabetical',
              displayer: String,
            },
            {
              field: 'owner',
              column: 'Owner',
              sorter: 'alphabetical',
              displayer: (user) => <UserLink user={user} />,
            },
            {
              field: 'instance',
              column: 'Instance',
              sorter: 'alphabetical',
              displayer: (instance) =>
                formatInstancesSelectInput(
                  [
                    {
                      label: instance.label,
                      cpu_request: instance.cpu_request,
                      memory_request: instance.memory_request,
                      multiplier: instance.multiplier,
                    },
                  ],
                  userSettings.multiplierUnit,
                )[0].label,
            },
            {
              field: 'size,min_size,max_size,size_active,size_pending',
              column: 'Size',
              sorter: 'numerical',
              displayer: (
                size,
                min_size,
                max_size,
                size_active,
                size_pending,
              ) => (
                <span className="text-nowrap">
                  {size}
                  <PoolSizeStatus
                    {...{ size, min_size, max_size, size_active, size_pending }}
                  />
                </span>
              ),
            },
            {
              field: 'size_pending',
              column: 'Pending Workers',
              sorter: 'numerical',
              displayer: Number,
            },
            {
              field: 'size_active',
              column: 'Active Workers',
              sorter: 'numerical',
              displayer: Number,
            },
            {
              field: 'size_busy',
              column: 'Busy Workers',
              sorter: 'numerical',
              displayer: Number,
            },
            {
              field: `id,label,owner,cancelling,size,${AUTOSCALING_KEYS}`,
              column: 'Actions',
              displayer: (_, label, owner, isCanceling, ...settings) => (
                <InstancePoolsActionsButtonGroup
                  server={server}
                  label={label}
                  isPool={true}
                  hasPoolWritePerm={
                    roles?.includes('admin') === true ||
                    userInvitees.includes(owner.username)
                  }
                  poolSettings={Object.fromEntries(
                    ['size', ...AUTOSCALING_KEYS].map((key, i) => [
                      key,
                      settings[i],
                    ]),
                  )}
                  poolIsCanceling={isCanceling}
                  instancePoolsEnabled={instancePoolsEnabled}
                  setRefresh={setRefresh}
                />
              ),
            },
          ]}
          idFieldName="label"
          sortedAsc={true}
          sortedCol="label"
        />
      )}
      <Modal
        size="lg"
        show={showInstancePoolAccessModal !== false}
        onHide={() => setShowInstancePoolAccessModal(false)}
      >
        <Modal.Header closeButton>
          <Modal.Title>Please Confirm</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <div
            className="invalid-feedback"
            style={{
              display: poolAccessSubmissionError !== '' ? 'block' : 'none',
            }}
          >
            {poolAccessSubmissionError}
          </div>
          {showInstancePoolAccessModal === 'enable'
            ? 'Are you sure that you want to enable instance pools?'
            : 'Are you sure that you want to disable instance pools?'}
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="secondary"
            onClick={() => setShowInstancePoolAccessModal(false)}
          >
            Cancel
          </Button>
          {serverConfig.instance_pool_access !== 'ADMIN_ONLY' && (
            <SubmitButton
              isSubmitting={poolAccessIsSubmitting}
              onClick={() => setInstancePoolAccessConfig('ADMIN_ONLY')}
              className="btn-primary"
            >
              Enable for admins only
            </SubmitButton>
          )}
          {serverConfig.instance_pool_access !== 'INVITER_ONLY' && (
            <SubmitButton
              isSubmitting={poolAccessIsSubmitting}
              onClick={() => setInstancePoolAccessConfig('INVITER_ONLY')}
              className="btn-primary"
            >
              Enable for inviters only
            </SubmitButton>
          )}
          {showInstancePoolAccessModal === 'enable' ? (
            <>
              <SubmitButton
                isSubmitting={poolAccessIsSubmitting}
                onClick={() => setInstancePoolAccessConfig('ENABLED')}
                className="btn-primary"
              >
                Enable for everyone
              </SubmitButton>
            </>
          ) : (
            <SubmitButton
              isSubmitting={poolAccessIsSubmitting}
              onClick={() => setInstancePoolAccessConfig('DISABLED')}
              className="btn-primary"
            >
              Disable
            </SubmitButton>
          )}
        </Modal.Footer>
      </Modal>
    </div>
  );
};

export default InstancePools;
