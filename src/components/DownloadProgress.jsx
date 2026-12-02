import { ProgressBar } from 'react-bootstrap';
import { formatFileSize } from '../util/util';

// `progress` is { label, loaded, total, extracting }.
const DownloadProgress = ({ progress, className }) => {
  const { label, loaded, total, extracting } = progress;
  const percent =
    total > 0 && !extracting
      ? Math.min(100, Math.floor((loaded * 100) / total))
      : null;
  const detail = extracting
    ? 'Extracting…'
    : percent === null
      ? `${formatFileSize(loaded)} downloaded`
      : `${formatFileSize(loaded)} of ${formatFileSize(total)}`;
  return (
    <div className={className} role="status">
      <div className="d-flex justify-content-between small text-muted mb-1">
        <span>{label}</span>
        <span>{detail}</span>
      </div>
      <ProgressBar
        now={percent ?? 100}
        label={percent === null ? undefined : `${percent}%`}
        animated={percent === null}
        striped={percent === null}
        aria-label={label}
      />
    </div>
  );
};

export default DownloadProgress;
