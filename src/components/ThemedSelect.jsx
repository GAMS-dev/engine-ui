import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import Select from 'react-select';

// Drop-in replacement for react-select's default export that takes all its
// colors from Bootstrap's CSS variables, so it follows data-bs-theme
// (light/dark) and looks like the .form-control inputs and .dropdown-menu
// it sits next to.
const PRIMARY = 'var(--bs-primary, #f39619)';
const HALF_RADIUS = 'calc(var(--bs-border-radius) / 2)';
// Bootstrap's $input-focus-border-color, tint-color($primary, 50%); it has
// no CSS variable, so it's mirrored here.
const FOCUS_BORDER = '#f9cb8c';

// react-select's color tokens, mapped to the Bootstrap variable for the role
// each one plays (see react-select's default styles).
const bootstrapColors = {
  primary: PRIMARY, // selected option background
  primary50: PRIMARY, // option background while pressed (.dropdown-item:active)
  primary25: 'var(--bs-tertiary-bg)', // hovered option (.dropdown-item:hover)
  neutral0: 'var(--bs-body-bg)', // control and menu background
  neutral5: 'var(--bs-secondary-bg)', // disabled control background
  neutral10: 'var(--bs-secondary-bg)', // multi-value chip background
  neutral20: 'var(--bs-border-color)', // borders, indicator separator
  neutral30: 'var(--bs-border-color)',
  neutral40: 'var(--bs-secondary-color)', // "No options" text
  neutral50: 'var(--bs-secondary-color)', // placeholder
  neutral60: 'var(--bs-body-color)',
  neutral70: 'var(--bs-body-color)',
  neutral80: 'var(--bs-body-color)', // text
  neutral90: 'var(--bs-body-color)',
  danger: 'var(--bs-danger-text-emphasis)', // multi-value remove (x) on hover
  dangerLight: 'var(--bs-danger-bg-subtle)',
};

const indicatorStyle = (base) => ({
  ...base,
  color: 'var(--bs-secondary-color)',
  '&:hover': { color: 'var(--bs-body-color)' },
});

const bootstrapStyles = {
  // Match Bootstrap's .form-control border, focus ring and padding.
  // Disabled controls keep the normal border, like .form-control:disabled.
  control: (base, { isFocused }) => ({
    ...base,
    borderColor: isFocused ? FOCUS_BORDER : 'var(--bs-border-color)',
    boxShadow: isFocused
      ? '0 0 0 var(--bs-focus-ring-width) var(--bs-focus-ring-color)'
      : base.boxShadow,
    '&:hover': {
      borderColor: isFocused ? FOCUS_BORDER : 'var(--bs-border-color)',
    },
  }),
  // 10px plus the value's own 2px margin gives Bootstrap's 12px inset.
  valueContainer: (base) => ({ ...base, padding: '2px 10px' }),
  // react-select greys out a disabled value; Bootstrap keeps the text color.
  singleValue: (base) => ({ ...base, color: 'var(--bs-body-color)' }),
  dropdownIndicator: indicatorStyle,
  clearIndicator: indicatorStyle,
  // Like .dropdown-menu: thin border instead of a drop shadow.
  menu: (base) => ({
    ...base,
    border: '1px solid var(--bs-border-color-translucent)',
    boxShadow: 'none',
  }),
  // Like .dropdown-item.active and :active: white text on the primary color,
  // both when selected and while pressed.
  option: (base, { isSelected, isDisabled }) => ({
    ...base,
    ...(isSelected && { color: '#fff' }),
    ...(!isDisabled && { ':active': { ...base[':active'], color: '#fff' } }),
  }),
  // react-select halves theme.borderRadius for multi-value chips, which
  // would yield NaN for the CSS variable string set in the theme below.
  multiValue: (base) => ({
    ...base,
    borderRadius: HALF_RADIUS,
    border: '1px solid var(--bs-border-color)',
  }),
  multiValueLabel: (base) => ({ ...base, borderRadius: HALF_RADIUS }),
  multiValueRemove: (base) => ({ ...base, borderRadius: HALF_RADIUS }),
};

// A caller's style function builds on ours (it gets our result as its base)
// instead of replacing it, so callers only need to set what they change.
const composeStyles = (callerStyles) => {
  const styles = { ...bootstrapStyles };
  for (const [key, callerStyle] of Object.entries(callerStyles ?? {})) {
    const ownStyle = bootstrapStyles[key];
    styles[key] = ownStyle
      ? (base, state) => callerStyle(ownStyle(base, state), state)
      : callerStyle;
  }
  return styles;
};

const ThemedSelect = ({ theme, isDisabled, styles, ref, ...rest }) => {
  const selectRef = useRef(null);
  const [inDisabledFieldset, setInDisabledFieldset] = useState(false);

  // Fill our ref and a ref passed by the caller (a plain prop in React 19).
  const setRefs = useCallback(
    (node) => {
      selectRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref],
  );

  // A disabled <fieldset> disables native inputs, but react-select only
  // knows its own isDisabled prop and wouldn't look disabled. Checked
  // after every render, since the fieldset's state (usually isSubmitting)
  // lives in the parent, whose re-render also re-renders this select.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- must run after every render (see above); the if guard prevents a loop
  useLayoutEffect(() => {
    const disabled =
      selectRef.current?.controlRef?.closest('fieldset:disabled') != null;
    if (disabled !== inDisabledFieldset) {
      setInDisabledFieldset(disabled);
    }
  });

  // The check above misses a fieldset that gets disabled without this
  // select re-rendering (e.g. when it sits in a memoized child), so also
  // watch the disabled attribute of every enclosing fieldset.
  useLayoutEffect(() => {
    const controlEl = selectRef.current?.controlRef;
    if (!controlEl) {
      return undefined;
    }
    const observer = new MutationObserver(() =>
      setInDisabledFieldset(controlEl.closest('fieldset:disabled') != null),
    );
    for (
      let fieldset = controlEl.closest('fieldset');
      fieldset;
      fieldset = fieldset.parentElement?.closest('fieldset')
    ) {
      observer.observe(fieldset, {
        attributes: true,
        attributeFilter: ['disabled'],
      });
    }
    return () => observer.disconnect();
  }, []);

  return (
    <Select
      {...rest}
      ref={setRefs}
      isDisabled={isDisabled || inDisabledFieldset}
      styles={composeStyles(styles)}
      theme={(base) => {
        const withOverrides = theme ? theme(base) : base;
        return {
          ...withOverrides,
          borderRadius: 'var(--bs-border-radius)',
          colors: {
            ...withOverrides.colors,
            ...bootstrapColors,
          },
        };
      }}
    />
  );
};

export default ThemedSelect;
