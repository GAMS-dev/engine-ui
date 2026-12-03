import { useEffect, useState } from 'react';
import { Collapse } from 'react-bootstrap';
import { ChevronDown } from 'lucide-react';
import {
  AUTOSCALING_KEYS,
  isSmartPool,
  smartDefaults,
} from '../util/instancePools';

const FIELDS = {
  min_size: [
    'Minimum Size',
    'Idle workers are shut down until the pool has this size.',
  ],
  max_size: [
    'Maximum Size',
    'Workers are added up to this size while jobs are waiting. Parallel quota is reserved for this size.',
  ],
  idle_timeout: [
    'Idle Timeout (minutes)',
    'Shut down workers that have been idle for this long (0: never).',
  ],
  scale_up_queue_length: [
    'Scale Up Queue Length',
    'Add workers if more than this many jobs are waiting...',
  ],
  scale_up_delay: ['Scale Up Delay (minutes)', '...for at least this long.'],
};
const ADVANCED_KEYS = [
  'idle_timeout',
  'scale_up_queue_length',
  'scale_up_delay',
];

const InstancePoolAutoscalingFields = ({
  size,
  values,
  setValues,
  smart,
  setSmart,
  formErrors,
}) => {
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Shows the fields the server rejected.
  useEffect(() => {
    if (ADVANCED_KEYS.some((key) => formErrors?.[key])) {
      setShowAdvanced(true);
    }
  }, [formErrors]);

  const renderField = (key, colClass) => (
    <div className={colClass} key={key}>
      <label htmlFor={key}>{FIELDS[key][0]}</label>
      <input
        type="number"
        className={'form-control' + (formErrors?.[key] ? ' is-invalid' : '')}
        id={key}
        min="0"
        placeholder={smartDefaults(size)[key]}
        value={values[key] ?? ''}
        onChange={(e) => setValues({ ...values, [key]: e.target.value })}
        // A hidden invalid field would silently block submitting
        onInvalid={() => setShowAdvanced(true)}
      />
      <small className="form-text text-muted">{FIELDS[key][1]}</small>
      <div className="invalid-feedback">{formErrors?.[key] ?? ''}</div>
    </div>
  );

  return (
    <div className="mb-3">
      <div className="form-check form-switch">
        <input
          type="checkbox"
          role="switch"
          className="form-check-input"
          id="smartPool"
          checked={smart}
          onChange={(e) => {
            if (e.target.checked && !isSmartPool(values)) {
              setValues({
                ...values,
                ...Object.fromEntries(AUTOSCALING_KEYS.map((key) => [key, ''])),
              });
            }
            setSmart(e.target.checked);
          }}
        />
        <label className="form-check-label" htmlFor="smartPool">
          Smart pool
        </label>
        <small className="form-text text-muted d-block">
          Adds workers while jobs are waiting and shuts down idle workers.
        </small>
      </div>
      <Collapse in={smart}>
        <fieldset disabled={!smart}>
          <div className="row g-3 mt-0">
            {renderField('min_size', 'col-md-6')}
            {renderField('max_size', 'col-md-6')}
          </div>
          <button
            type="button"
            className="advanced-options-toggle mt-3"
            onClick={() => setShowAdvanced((prevState) => !prevState)}
            aria-expanded={showAdvanced}
          >
            <span>Advanced Settings</span>
            <ChevronDown
              size={16}
              className={`advanced-options-chevron${showAdvanced ? ' advanced-options-chevron-open' : ''}`}
            />
          </button>
          <Collapse in={showAdvanced}>
            <div className="advanced-options-panel">
              <div className="row g-3">
                {ADVANCED_KEYS.map((key) => renderField(key, 'col-md-4'))}
              </div>
            </div>
          </Collapse>
        </fieldset>
      </Collapse>
    </div>
  );
};

export default InstancePoolAutoscalingFields;
