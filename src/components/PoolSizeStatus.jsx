import { isSmartPool, poolScaling } from '../util/instancePools';

const PoolSizeStatus = (pool) => {
  const smart = isSmartPool(pool);
  const scaling = poolScaling(pool);
  if (!smart && !scaling) {
    return null;
  }
  return (
    <span
      className={`badge rounded-pill border fw-normal ms-2 d-inline-flex align-items-center gap-1 ${
        smart
          ? 'bg-primary-subtle border-primary-subtle text-primary-emphasis'
          : 'bg-body-tertiary text-body-secondary'
      }`}
    >
      {smart && `Smart ${pool.min_size}-${pool.max_size}`}
      {smart && scaling && ' · '}
      {scaling && (
        <>
          <span
            className="spinner-grow text-primary"
            style={{ width: '0.5rem', height: '0.5rem' }}
            aria-hidden="true"
          />
          scaling {scaling}
        </>
      )}
    </span>
  );
};

export default PoolSizeStatus;
