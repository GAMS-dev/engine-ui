import { useContext, useState } from 'react';
import axios from 'axios';
import DownloadLink from './DownloadLink';
import { getResponseError, modelEditorPath } from '../util/util';
import AlertContext from '../contexts/AlertContext';
import ConfirmModal from './ConfirmModal';
import { OpenEditorSplitButton } from './OpenEditor';

const ModelActionsButtonGroup = ({ id, namespace, server, setRefresh }) => {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showDeleteModelDialog, setShowDeleteModelDialog] = useState(false);

  const [, setAlertMsg] = useContext(AlertContext);

  function deleteModel() {
    const deleteModelReq = async () => {
      try {
        await axios.delete(
          `${server}/namespaces/${encodeURIComponent(namespace.name)}/models/${encodeURIComponent(id)}`,
          {},
        );
      } catch (err) {
        setIsSubmitting(false);
        setShowDeleteModelDialog(false);
        setAlertMsg(
          `Problems deleting model. Error message: ${getResponseError(err)}.`,
        );
        return;
      }
      setIsSubmitting(false);
      setShowDeleteModelDialog(false);
      setRefresh((refreshCnt) => ({
        refresh: refreshCnt + 1,
      }));
    };
    setIsSubmitting(true);
    deleteModelReq();
  }

  return (
    <div className="btn-group">
      {(namespace.permission & 4) === 4 && (
        <DownloadLink
          url={`${server}/namespaces/${encodeURIComponent(namespace.name)}/models/${encodeURIComponent(id)}`}
          filename={`${id}.zip`}
          className="btn btn-sm btn-outline-info"
        >
          Download
        </DownloadLink>
      )}
      {(namespace.permission & 2) === 2 && (
        <>
          <OpenEditorSplitButton
            id={`update-model-toggle-${id}`}
            to={`/models/${encodeURIComponent(namespace.name)}/${encodeURIComponent(id)}`}
            editorTo={modelEditorPath(namespace.name, id)}
            variant="outline-info"
            toggleLabel="More update options"
          >
            Update
          </OpenEditorSplitButton>
          <button
            className="btn btn-sm btn-outline-danger"
            onClick={() => setShowDeleteModelDialog(true)}
          >
            Delete
          </button>
          <ConfirmModal
            show={showDeleteModelDialog}
            onCancel={() => setShowDeleteModelDialog(false)}
            onConfirm={deleteModel}
            confirmLabel="Delete"
            disabled={isSubmitting}
          >
            Are you sure you want to delete the model: <code>{id}</code> from
            the namespace: <code>{namespace.name}</code>? This cannot be undone!
          </ConfirmModal>
        </>
      )}
    </div>
  );
};
export default ModelActionsButtonGroup;
