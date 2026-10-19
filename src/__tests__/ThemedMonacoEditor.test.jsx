import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import ThemedMonacoEditor from '../components/ThemedMonacoEditor';
import { registerGamsLanguage } from '../util/gamsLanguage';

vi.mock('../util/gamsLanguage', async (importOriginal) => ({
  ...(await importOriginal()),
  registerGamsLanguage: vi.fn(),
}));

// The plain editor's latest props.
let editorProps;

// The parts of a diff editor's modified side that ThemedMonacoEditor uses.
const makeMockModifiedEditor = (initialValue) => {
  let currentValue = initialValue;
  let changeListener;
  return {
    getValue: () => currentValue,
    setValue: (v) => {
      currentValue = v;
      changeListener?.();
    },
    onDidChangeModelContent: (cb) => {
      changeListener = cb;
    },
  };
};

vi.mock('@monaco-editor/react', () => ({
  useMonaco: () => null,
  default: (props) => {
    editorProps = props;
    const { language, options, path, keepCurrentModel, theme } = props;
    return (
      <div
        data-testid="editor"
        data-language={language}
        data-theme={theme}
        data-minimap={options?.minimap?.enabled ? 'true' : 'false'}
        data-readonly={options?.readOnly ? 'true' : 'false'}
        data-path={path}
        data-keep-current-model={keepCurrentModel ? 'true' : 'false'}
      />
    );
  },
  DiffEditor: ({
    original,
    modified,
    language,
    onMount,
    modifiedModelPath,
    keepCurrentModifiedModel,
  }) => {
    const modifiedEditor = makeMockModifiedEditor(modified);
    onMount?.({ getModifiedEditor: () => modifiedEditor }, {});
    return (
      <div
        data-testid="diff-editor"
        data-language={language}
        data-original={original}
        data-modified={modified}
        data-modified-model-path={modifiedModelPath}
        data-keep-current-modified-model={
          keepCurrentModifiedModel ? 'true' : 'false'
        }
      />
    );
  },
}));

describe('ThemedMonacoEditor', () => {
  it.each([
    ['model.json', 'json'],
    ['config.yaml', 'yaml'],
    ['config.yml', 'yaml'],
    ['README.md', 'markdown'],
    ['script.py', 'python'],
    ['model.gms', 'gams'],
    ['data.inc', 'gams'],
    ['notes.txt', 'plaintext'],
  ])('maps %s to the %s language', (filename, expectedLanguage) => {
    render(
      <ThemedMonacoEditor filename={filename} value="" onChange={() => {}} />,
    );
    expect(screen.getByTestId('editor')).toHaveAttribute(
      'data-language',
      expectedLanguage,
    );
  });

  it.each([
    ['data.dat', 'gams'],
    ['DATA.TXT', 'gams'],
    ['notes.md', 'markdown'],
  ])('maps extra GAMS extensions (%s -> %s)', (filename, expectedLanguage) => {
    render(
      <ThemedMonacoEditor
        filename={filename}
        value=""
        onChange={() => {}}
        gamsExtraExtensions="dat, .txt"
      />,
    );
    expect(screen.getByTestId('editor')).toHaveAttribute(
      'data-language',
      expectedLanguage,
    );
  });

  it('disables the minimap and enables semantic highlighting by default', () => {
    render(
      <ThemedMonacoEditor filename="a.gms" value="" onChange={() => {}} />,
    );
    expect(screen.getByTestId('editor')).toHaveAttribute(
      'data-minimap',
      'false',
    );
    expect(editorProps.options['semanticHighlighting.enabled']).toBe(true);
  });

  it('registers the GAMS language with the EOL comment setting before mounting', () => {
    render(
      <ThemedMonacoEditor
        filename="a.gms"
        value=""
        onChange={() => {}}
        gamsEolComment="!!"
      />,
    );
    const monaco = {};
    editorProps.beforeMount(monaco);
    expect(registerGamsLanguage).toHaveBeenCalledWith(monaco, '!!');
  });

  it.each([
    [false, 'gams-light'],
    [true, 'gams-dark'],
  ])('follows the system theme (dark: %s -> %s)', (dark, theme) => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: dark,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    render(
      <ThemedMonacoEditor filename="a.gms" value="" onChange={() => {}} />,
    );
    expect(screen.getByTestId('editor')).toHaveAttribute('data-theme', theme);
  });

  it('merges caller-provided options (e.g. readOnly) without dropping the minimap default', () => {
    render(
      <ThemedMonacoEditor
        filename="a.gms"
        value=""
        onChange={() => {}}
        options={{ readOnly: true }}
      />,
    );
    const editor = screen.getByTestId('editor');
    expect(editor).toHaveAttribute('data-readonly', 'true');
    expect(editor).toHaveAttribute('data-minimap', 'false');
  });

  it('renders the plain editor (not a diff view) when no `original` is given', () => {
    render(
      <ThemedMonacoEditor
        filename="a.gms"
        value="x = 1;"
        onChange={() => {}}
      />,
    );
    expect(screen.getByTestId('editor')).toBeInTheDocument();
    expect(screen.queryByTestId('diff-editor')).not.toBeInTheDocument();
  });

  it('renders a diff editor comparing `original` to `value` once `original` is given', () => {
    render(
      <ThemedMonacoEditor
        filename="a.gms"
        value="x = 2;"
        original="x = 1;"
        onChange={() => {}}
      />,
    );
    expect(screen.queryByTestId('editor')).not.toBeInTheDocument();
    const diffEditor = screen.getByTestId('diff-editor');
    expect(diffEditor).toHaveAttribute('data-language', 'gams');
    expect(diffEditor).toHaveAttribute('data-original', 'x = 1;');
    expect(diffEditor).toHaveAttribute('data-modified', 'x = 2;');
  });

  it("hands the diff editor's modified side (not the diff editor itself) to onMount", () => {
    const onMount = vi.fn();
    render(
      <ThemedMonacoEditor
        filename="a.gms"
        value="x = 2;"
        original="x = 1;"
        onChange={() => {}}
        onMount={onMount}
      />,
    );
    expect(onMount).toHaveBeenCalledTimes(1);
    const [modifiedEditor] = onMount.mock.calls[0];
    expect(modifiedEditor.getValue()).toBe('x = 2;');
  });

  it("reports edits made on the diff editor's modified side via onChange", () => {
    const onMount = vi.fn();
    const onChange = vi.fn();
    render(
      <ThemedMonacoEditor
        filename="a.gms"
        value="x = 2;"
        original="x = 1;"
        onChange={onChange}
        onMount={onMount}
      />,
    );
    const [modifiedEditor] = onMount.mock.calls[0];
    modifiedEditor.setValue('x = 3;');
    expect(onChange).toHaveBeenCalledWith('x = 3;');
  });

  it("doesn't report the diff editor syncing to `value`, and reports edits to the latest onChange", () => {
    const onMount = vi.fn();
    const first = vi.fn();
    const latest = vi.fn();
    const props = { filename: 'a.gms', original: 'x = 1;', onMount };
    const { rerender } = render(
      <ThemedMonacoEditor {...props} value="x = 2;" onChange={first} />,
    );
    const [modifiedEditor] = onMount.mock.calls[0];
    rerender(
      <ThemedMonacoEditor {...props} value="x = 3;" onChange={latest} />,
    );

    modifiedEditor.setValue('x = 3;');
    expect(latest).not.toHaveBeenCalled();
    modifiedEditor.setValue('x = 4;');
    expect(latest).toHaveBeenCalledWith('x = 4;');
    expect(first).not.toHaveBeenCalled();
  });

  it("keeps the plain editor's model alive under the filename as its path, so undo/redo history survives a remount", () => {
    render(
      <ThemedMonacoEditor
        filename="a.gms"
        value="x = 1;"
        onChange={() => {}}
      />,
    );
    const editor = screen.getByTestId('editor');
    expect(editor).toHaveAttribute('data-path', 'a.gms');
    expect(editor).toHaveAttribute('data-keep-current-model', 'true');
  });

  it("keeps the diff editor's modified-side model under that same filename path, so toggling into diff mode and back doesn't reset undo/redo", () => {
    render(
      <ThemedMonacoEditor
        filename="a.gms"
        value="x = 2;"
        original="x = 1;"
        onChange={() => {}}
      />,
    );
    const diffEditor = screen.getByTestId('diff-editor');
    expect(diffEditor).toHaveAttribute('data-modified-model-path', 'a.gms');
    expect(diffEditor).toHaveAttribute(
      'data-keep-current-modified-model',
      'true',
    );
  });
});
