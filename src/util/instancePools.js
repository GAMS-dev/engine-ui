// One worker stays ready, since adding one may take minutes (new machine)
export const smartDefaults = (size) => ({
  min_size: Math.min(Number(size), 1),
  max_size: Math.max(2 * Number(size), 2),
  idle_timeout: 10,
  scale_up_queue_length: 0,
  scale_up_delay: 1,
});

export const isSmartPool = (settings) =>
  String(settings.min_size) !== String(settings.max_size);

// A pool that isn't smart is pinned to its size. Empty settings of a smart
// pool get the defaults for the size submitted.
export const poolSettingsPayload = (size, settings, smart) =>
  smart
    ? {
        ...smartDefaults(size),
        ...Object.fromEntries(
          Object.entries(settings).filter(([, value]) => value !== ''),
        ),
        size,
      }
    : {
        size,
        min_size: size,
        max_size: size,
        idle_timeout: 0,
        scale_up_queue_length: 0,
        scale_up_delay: 0,
      };

export const AUTOSCALING_KEYS = Object.keys(smartDefaults(0));

export const poolScaling = ({ size, size_active, size_pending }) =>
  size_active + size_pending > size ? 'down' : size_active < size ? 'up' : null;

// Errors if the payload's min/max size don't include its size, or null.
export const poolSizeErrors = ({ size, min_size, max_size }) => {
  const errors = {};
  if (Number(min_size) > Number(size)) {
    errors.min_size = "Minimum Size can't be larger than Size.";
  }
  if (Number(max_size) < Number(size)) {
    errors.max_size = "Maximum Size can't be smaller than Size.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
};

// The API's errors for the form fields `keys`, or null if it names none.
export const responseFieldErrors = (err, keys) => {
  const fieldErrors = Object.fromEntries(
    Object.entries(err.response?.data?.errors ?? {}).filter(([key]) =>
      keys.includes(key),
    ),
  );
  return Object.keys(fieldErrors).length > 0 ? fieldErrors : null;
};
