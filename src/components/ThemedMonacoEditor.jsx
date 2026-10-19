import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import Editor, { DiffEditor, useMonaco } from '@monaco-editor/react';
import '../util/monacoSetup';
import { useSystemTheme } from '../util/theme';
import {
  GAMS_EXTENSIONS,
  GAMS_LANGUAGE_ID,
  GAMS_LIGHT_THEME_ID,
  GAMS_DARK_THEME_ID,
  registerGamsLanguage,
} from '../util/gamsLanguage';

const LANGUAGE_BY_EXTENSION = {
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  md: 'markdown',
  py: 'python',
  ...Object.fromEntries(
    GAMS_EXTENSIONS.map((ext) => [ext.slice(1), GAMS_LANGUAGE_ID]),
  ),
};

// A comma-separated list such as "dat, .txt".
const extraGamsExtensions = (gamsExtraExtensions) =>
  (gamsExtraExtensions || '')
    .split(',')
    .map((ext) => ext.trim().toLowerCase().replace(/^\./, ''))
    .filter((ext) => ext.length > 0);

const DEFAULT_OPTIONS = {
  minimap: { enabled: false },
  // Standalone Monaco leaves it to the theme, which turns it off.
  'semanticHighlighting.enabled': true,
  fontSize: 13,
  padding: { top: 8 },
  smoothScrolling: true,
  cursorBlinking: 'smooth',
  cursorSmoothCaretAnimation: 'on',
  scrollBeyondLastLine: false,
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
};

const languageForFilename = (name, gamsExtraExtensions) => {
  const ext = name.split('.').pop()?.toLowerCase();
  if (extraGamsExtensions(gamsExtraExtensions).includes(ext)) {
    return GAMS_LANGUAGE_ID;
  }
  return LANGUAGE_BY_EXTENSION[ext] ?? 'plaintext';
};

const ThemedMonacoEditor = ({
  filename,
  value,
  onChange,
  onMount,
  options,
  // When set, renders a diff against it with `value` as the editable side.
  original,
  gamsExtraExtensions,
  gamsEolComment,
  ...rest
}) => {
  const systemTheme = useSystemTheme();
  const language = languageForFilename(filename, gamsExtraExtensions);
  const theme =
    systemTheme === 'dark' ? GAMS_DARK_THEME_ID : GAMS_LIGHT_THEME_ID;
  // Stable, so the editor isn't reconfigured on every render.
  const editorOptions = useMemo(
    () => ({ ...DEFAULT_OPTIONS, ...options }),
    [options],
  );
  const beforeMount = (monaco) => registerGamsLanguage(monaco, gamsEolComment);
  // Applies a changed setting to an already mounted editor.
  const monaco = useMonaco();
  useEffect(() => {
    if (monaco) {
      registerGamsLanguage(monaco, gamsEolComment);
    }
  }, [monaco, gamsEolComment]);
  // Read by the diff editor's content listener, which is attached once. A
  // layout effect, so it's current before DiffEditor's own effect syncs a new
  // `value` into the model.
  const latest = useRef({ value, onChange });
  useLayoutEffect(() => {
    latest.current = { value, onChange };
  });

  if (original != null) {
    return (
      <DiffEditor
        beforeMount={beforeMount}
        language={language}
        theme={theme}
        original={original}
        modified={value}
        options={editorOptions}
        // Shares the plain Editor's kept-alive model so toggling diff mode
        // keeps undo history; ModelFileEditor disposes it.
        modifiedModelPath={filename}
        keepCurrentModifiedModel
        onMount={(diffEditor, monaco) => {
          const modifiedEditor = diffEditor.getModifiedEditor();
          // Callers only interact with the editable side, diff mode or not.
          onMount?.(modifiedEditor, monaco);
          modifiedEditor.onDidChangeModelContent(() => {
            const next = modifiedEditor.getValue();
            // Not the wrapper syncing the `modified` prop.
            if (next !== latest.current.value) {
              latest.current.onChange?.(next);
            }
          });
        }}
        {...rest}
      />
    );
  }

  return (
    <Editor
      beforeMount={beforeMount}
      language={language}
      theme={theme}
      value={value}
      onChange={onChange}
      onMount={onMount}
      options={editorOptions}
      path={filename}
      keepCurrentModel
      {...rest}
    />
  );
};

export default ThemedMonacoEditor;
