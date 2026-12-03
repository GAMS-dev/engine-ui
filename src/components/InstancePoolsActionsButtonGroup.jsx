import { useState, useContext } from 'react';
import { Modal, Button } from 'react-bootstrap';
import SubmitButton from './SubmitButton';
import { getResponseError } from '../util/util';
import axios from 'axios';
import { Link } from 'react-router';
import AlertContext from '../contexts/AlertContext';
import { useEffect } from 'react';
import InstancePoolAutoscalingFields from './InstancePoolAutoscalingFields';
import {
  AUTOSCALING_KEYS,
  isSmartPool,
  poolSettingsPayload,
  poolSizeErrors,
  responseFieldErrors,
} from '../util/instancePools';

const InstancePoolsActionsButtonGroup = ({
  label,
  server,
  setRefresh,
  isPool,
  poolSettings,
  poolIsCanceling,
  instancePoolsEnabled,
  hasPoolWritePerm,
}) => {
  const [, setAlertMsg] = useContext(AlertContext);

  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [showScalePoolDialog, setShowScalePoolDialog] = useState(false);
  // Changes are compared to these, not the refreshed poolSettings.
  const [openedPoolSettings, setOpenedPoolSettings] = useState({});
  const [newPoolSettings, setNewPoolSettings] = useState({});
  const [smart, setSmart] = useState(false);
  const [submissionErrorMsg, setSubmissionErrorMsg] = useState('');
  const [formErrors, setFormErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    setSubmissionErrorMsg('');
    setFormErrors({});
  }, [showConfirmDialog, showScalePoolDialog]);

  const handleRemoveInstance = async () => {
    setIsSubmitting(true);
    setSubmissionErrorMsg('');
    try {
      await axios.delete(`${server}/usage/${isPool ? 'pools' : 'instances'}`, {
        params: {
          label: label,
        },
      });
      setShowConfirmDialog(false);
      setRefresh((refreshCnt) => ({
        refresh: refreshCnt + 1,
      }));
    } catch (err) {
      let responseErrorMsg = getResponseError(err);
      if (isPool && err.response?.status === 404) {
        responseErrorMsg = 'You are not allowed to delete this instance pool.';
      }
      setSubmissionErrorMsg(
        `Problems deleting instance ${isPool ? 'pool' : ''}. Error message: ${responseErrorMsg}`,
      );
    }
    setIsSubmitting(false);
  };
  const handleScalePool = async () => {
    const settings = poolSettingsPayload(
      newPoolSettings.size,
      newPoolSettings,
      smart,
    );
    const changes = Object.fromEntries(
      Object.entries(settings).filter(
        ([key, value]) => String(value) !== String(openedPoolSettings[key]),
      ),
    );
    if (Object.keys(changes).length === 0) {
      setShowScalePoolDialog(false);
      return;
    }
    const sizeErrors = poolSizeErrors(settings);
    setFormErrors(sizeErrors ?? {});
    setSubmissionErrorMsg(sizeErrors ? 'Problems updating instance pool.' : '');
    if (sizeErrors) {
      return;
    }
    setIsSubmitting(true);
    try {
      await axios.put(`${server}/usage/pools`, { label, ...changes });
      setAlertMsg('success:Instance Pool updated successfully');
      setShowScalePoolDialog(false);
      setRefresh((refreshCnt) => ({
        refresh: refreshCnt + 1,
      }));
    } catch (err) {
      const fieldErrors = responseFieldErrors(err, [
        'size',
        ...(smart ? AUTOSCALING_KEYS : []),
      ]);
      if (fieldErrors) {
        setFormErrors(fieldErrors);
        setSubmissionErrorMsg('Problems updating instance pool.');
      } else {
        let responseErrorMsg = getResponseError(err);
        if (isPool && err.response?.status === 404) {
          responseErrorMsg =
            'You are not allowed to update this instance pool.';
        }
        setSubmissionErrorMsg(
          `Problems updating instance pool. Error message: ${responseErrorMsg}`,
        );
      }
    }
    setIsSubmitting(false);
  };

  return (
    <>
      {isPool ? (
        poolIsCanceling ? (
          <small className="me-3">Shutting down...</small>
        ) : (
          instancePoolsEnabled &&
          hasPoolWritePerm && (
            <button
              className="btn btn-sm btn-outline-info"
              onClick={() => {
                setOpenedPoolSettings(poolSettings);
                // A pinned pool's values would hide the smart defaults.
                setNewPoolSettings(
                  isSmartPool(poolSettings)
                    ? poolSettings
                    : {
                        ...poolSettings,
                        ...Object.fromEntries(
                          AUTOSCALING_KEYS.map((key) => [key, '']),
                        ),
                      },
                );
                setSmart(isSmartPool(poolSettings));
                setShowScalePoolDialog(true);
              }}
            >
              Edit
            </button>
          )
        )
      ) : (
        <Link
          to={`instances/update/${label}`}
          className="btn btn-sm btn-outline-info"
        >
          Update
        </Link>
      )}
      {!isPool || (!poolIsCanceling && hasPoolWritePerm) ? (
        <button
          className="btn btn-sm btn-outline-danger"
          onClick={() => setShowConfirmDialog(true)}
        >
          Delete
        </button>
      ) : (
        <></>
      )}
      <Modal
        show={showScalePoolDialog}
        size="lg"
        onHide={() => setShowScalePoolDialog(false)}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleScalePool();
            return false;
          }}
        >
          <Modal.Header closeButton>
            <Modal.Title>Update Instance Pool</Modal.Title>
          </Modal.Header>
          <Modal.Body>
            <div
              className="invalid-feedback"
              style={{ display: submissionErrorMsg !== '' ? 'block' : 'none' }}
            >
              {submissionErrorMsg}
            </div>
            <fieldset disabled={isSubmitting}>
              <div className="mb-3">
                <label htmlFor="newPoolSize">Size</label>
                <input
                  type="number"
                  id="newPoolSize"
                  className={
                    'form-control' + (formErrors.size ? ' is-invalid' : '')
                  }
                  min="0"
                  value={newPoolSettings.size}
                  required
                  onChange={(e) =>
                    setNewPoolSettings({
                      ...newPoolSettings,
                      size: e.target.value,
                    })
                  }
                />
                <div className="invalid-feedback">{formErrors.size}</div>
              </div>
              <InstancePoolAutoscalingFields
                size={newPoolSettings.size}
                values={newPoolSettings}
                setValues={setNewPoolSettings}
                smart={smart}
                setSmart={setSmart}
                formErrors={formErrors}
              />
            </fieldset>
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="secondary"
              onClick={() => setShowScalePoolDialog(false)}
            >
              Cancel
            </Button>
            <SubmitButton isSubmitting={isSubmitting} className="btn-primary">
              Update
            </SubmitButton>
          </Modal.Footer>
        </form>
      </Modal>
      <Modal
        show={showConfirmDialog}
        onHide={() => setShowConfirmDialog(false)}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleRemoveInstance();
            return false;
          }}
        >
          <Modal.Header closeButton>
            <Modal.Title>Please confirm</Modal.Title>
          </Modal.Header>
          <Modal.Body>
            <div
              className="invalid-feedback"
              style={{ display: submissionErrorMsg !== '' ? 'block' : 'none' }}
            >
              {submissionErrorMsg}
            </div>
            <p>
              Are you sure you want to remove the instance{' '}
              {isPool ? 'pool' : ''}: <code>{label}</code>? This cannot be
              undone!
            </p>
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="secondary"
              onClick={() => setShowConfirmDialog(false)}
            >
              Cancel
            </Button>
            <SubmitButton isSubmitting={isSubmitting} className="btn-primary">
              Remove Instance {isPool ? 'Pool' : ''}
            </SubmitButton>
          </Modal.Footer>
        </form>
      </Modal>
    </>
  );
};
export default InstancePoolsActionsButtonGroup;
