import { useState, useContext } from 'react';
import axios from 'axios';
import { downloadBlob, errorMessage, getResponseError } from '../util/util';
import AlertContext from '../contexts/AlertContext';

export default function DownloadLink({
  url,
  filename,
  children,
  className,
  jsonSubkey,
}) {
  const [, setAlertMsg] = useContext(AlertContext);
  const [percentComleted, setPercentCompleted] = useState(0);
  const [linkDisabled, setLinkDisabled] = useState(false);
  const [cancelTokenSource, setCancelTokenSource] = useState(
    axios.CancelToken.source(),
  );

  const abortDownload = () => {
    cancelTokenSource.cancel();
  };

  // Where the browser can save to a picked file, the response streams there
  // instead of being collected in memory first.
  const canStream =
    !jsonSubkey && typeof window.showSaveFilePicker === 'function';

  const handleAction = async () => {
    let fileHandle;
    let writable;
    if (canStream) {
      try {
        // First: the picker needs the click's user activation.
        fileHandle = await window.showSaveFilePicker({
          suggestedName: filename,
        });
        writable = await fileHandle.createWritable();
      } catch (err) {
        fileHandle?.remove?.().catch(() => {});
        if (err.name !== 'AbortError') {
          setAlertMsg(
            `Problems saving ${filename}. Error message: ${errorMessage(err)}.`,
          );
        }
        return;
      }
    }
    setPercentCompleted(0);
    setLinkDisabled(true);
    try {
      const response = await axios({
        url: url,
        method: 'GET',
        ...(writable
          ? { adapter: 'fetch', responseType: 'stream' }
          : { responseType: jsonSubkey ? 'json' : 'blob' }),
        onDownloadProgress: (progressEvent) => {
          const total =
            progressEvent.total ||
            progressEvent.srcElement?.getResponseHeader('Content-Length');
          if (total > 0) {
            setPercentCompleted(
              Math.floor((progressEvent.loaded * 100) / total),
            );
          }
        },
        cancelToken: cancelTokenSource.token,
      });
      if (writable) {
        await response.data.pipeTo(writable);
      } else {
        downloadBlob(
          new Blob([jsonSubkey ? response.data[jsonSubkey] : response.data]),
          filename,
        );
      }
    } catch (err) {
      if (writable) {
        // Discards what was written; the picker already created the file.
        writable.abort().catch(() => {});
        fileHandle.remove?.().catch(() => {});
      }
      if (axios.isCancel(err) || err?.name === 'AbortError') {
        setCancelTokenSource(axios.CancelToken.source());
      } else {
        // A streamed error body still holds the server's message.
        if (typeof err?.response?.data?.getReader === 'function') {
          err.response.data = await new Response(err.response.data)
            .json()
            .catch(() => undefined);
        }
        setAlertMsg(
          `Problems fetching ${filename}. Error message: ${getResponseError(err)}.`,
        );
      }
    }
    setLinkDisabled(false);
  };

  return (
    <>
      <button
        className={className}
        onClick={handleAction}
        disabled={linkDisabled}
      >
        {linkDisabled ? `${percentComleted}%` : children}
      </button>
      {linkDisabled && (
        <button
          className="btn btn-sm btn-outline-danger"
          onClick={abortDownload}
        >
          x
        </button>
      )}
    </>
  );
}
