import '@testing-library/jest-dom';
import { act, useEffect, useRef, useState } from 'react';
import {
  render,
  screen,
  waitFor,
  within,
  fireEvent,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ModelFileEditor from '../components/ModelFileEditor';
import AlertContext from '../contexts/AlertContext';

const makeDataTransfer = (files) => ({
  dataTransfer: {
    files,
    items: files.map((file) => ({
      kind: 'file',
      type: file.type,
      getAsFile: () => file,
    })),
    types: ['Files'],
  },
});

// jsdom has no DataTransfer.
const makeTabDragTransfer = () => {
  const store = {};
  return {
    setData: (type, value) => {
      store[type] = value;
    },
    getData: (type) => store[type] ?? '',
    effectAllowed: '',
    dropEffect: '',
  };
};

// jsdom has no layout; a 20px-high row gives dragover's clientY a
// before/after half to land in.
const stubTabRect = (el) => {
  el.getBoundingClientRect = () => ({
    left: 0,
    right: 100,
    top: 0,
    bottom: 20,
    width: 100,
    height: 20,
    x: 0,
    y: 0,
    toJSON: () => {},
  });
};

// fireEvent.dragOver drops `clientY` in jsdom, so dispatch a MouseEvent.
const fireDragOverAt = (el, dataTransfer, clientY) => {
  const event = new MouseEvent('dragover', {
    bubbles: true,
    cancelable: true,
    clientY,
  });
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  act(() => {
    el.dispatchEvent(event);
  });
};

const { MockMonacoEditor, MockMonacoDiffEditor, disposeModelLog } = vi.hoisted(
  () => {
    // Stand-in for the `monaco` namespace; disposeModelLog records which
    // files' models were disposed.
    const disposeModelLog = [];
    const MockMonaco = {
      editor: {
        getModel: (name) => ({ dispose: () => disposeModelLog.push(name) }),
      },
      Uri: { parse: (path) => path },
    };
    // View state is backed by the textarea's selectionStart and a data
    // attribute, so tests can drive and observe it through the DOM.
    const MockMonacoEditor = ({
      value,
      onChange,
      onMount,
      options,
      language,
    }) => {
      const textareaRef = useRef(null);
      // Like the real editor, onMount fires once per mount.
      useEffect(() => {
        onMount?.(
          {
            revealLineInCenter: vi.fn(),
            setPosition: vi.fn(),
            focus: () => textareaRef.current?.focus(),
            saveViewState: () => ({
              cursor: textareaRef.current?.selectionStart ?? 0,
            }),
            restoreViewState: (viewState) => {
              if (textareaRef.current && viewState) {
                textareaRef.current.dataset.restoredCursor = String(
                  viewState.cursor,
                );
              }
            },
          },
          MockMonaco,
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return (
        <textarea
          ref={textareaRef}
          data-testid="monaco-editor"
          data-readonly={options?.readOnly ? 'true' : 'false'}
          data-language={language}
          value={value}
          readOnly={options?.readOnly}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    };
    // Like the real DiffEditor, changes are reported through the modified
    // editor's onDidChangeModelContent rather than an onChange prop.
    const MockMonacoDiffEditor = ({
      original,
      modified,
      onMount,
      options,
      language,
    }) => {
      const currentValueRef = useRef(modified);
      const changeListenerRef = useRef(null);
      useEffect(() => {
        currentValueRef.current = modified;
      }, [modified]);
      useEffect(() => {
        const modifiedEditor = {
          getValue: () => currentValueRef.current,
          onDidChangeModelContent: (cb) => {
            changeListenerRef.current = cb;
          },
          revealLineInCenter: vi.fn(),
          setPosition: vi.fn(),
          focus: vi.fn(),
          saveViewState: () => ({ cursor: 0 }),
          restoreViewState: vi.fn(),
        };
        onMount?.({ getModifiedEditor: () => modifiedEditor }, MockMonaco);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return (
        <div data-testid="monaco-diff-editor">
          <div data-testid="diff-original">{original}</div>
          <textarea
            data-testid="diff-modified"
            data-readonly={options?.readOnly ? 'true' : 'false'}
            data-language={language}
            value={modified}
            readOnly={options?.readOnly}
            onChange={(e) => {
              currentValueRef.current = e.target.value;
              changeListenerRef.current?.();
            }}
          />
        </div>
      );
    };
    return { MockMonacoEditor, MockMonacoDiffEditor, disposeModelLog };
  },
);

vi.mock('@monaco-editor/react', () => ({
  useMonaco: () => null,
  default: MockMonacoEditor,
  DiffEditor: MockMonacoDiffEditor,
}));

// Records GdxViewer mounts/unmounts.
const { MockGdxViewer, gdxMountLog } = vi.hoisted(() => {
  const gdxMountLog = [];
  const MockGdxViewer = ({
    bytes,
    viewState,
    onViewStateChange,
    settings,
    onSettingsChange,
  }) => {
    useEffect(() => {
      gdxMountLog.push('mount');
      return () => gdxMountLog.push('unmount');
    }, []);
    return (
      <div data-testid="gdx-viewer">
        gdx:{bytes.length} bytes
        <span data-testid="gdx-viewer-view-state">
          {JSON.stringify(viewState ?? null)}
        </span>
        <button
          onClick={() => onViewStateChange?.({ selectedSymNr: 1, sort: 'asc' })}
        >
          simulate-gdx-view-state-change
        </button>
        <span data-testid="gdx-viewer-settings">
          {JSON.stringify(settings ?? null)}
        </span>
        <button onClick={() => onSettingsChange?.({ significantDigits: 5 })}>
          simulate-gdx-settings-change
        </button>
      </div>
    );
  };
  return { MockGdxViewer, gdxMountLog };
});

vi.mock('../components/GdxViewer', () => ({
  default: MockGdxViewer,
}));

const textEncoder = new TextEncoder();

// Echoes onChange back down as initialFiles, like ModelFileEditorPage.
const ControlledWrapper = ({ initialFiles, initialActiveName }) => {
  const [files, setFiles] = useState(initialFiles);
  return (
    <ModelFileEditor
      initialFiles={files}
      onChange={setFiles}
      initialActiveName={initialActiveName}
    />
  );
};

// Like the page: a save reports back the files last passed to onChange.
const renderWithSave = (props) => {
  let latest;
  const onChange = (files) => {
    latest = files;
    props.onChange?.(files);
  };
  const view = render(<ModelFileEditor {...props} onChange={onChange} />);
  const save = (savedFiles = latest) =>
    view.rerender(
      <ModelFileEditor
        {...props}
        onChange={onChange}
        savedFiles={savedFiles}
      />,
    );
  return { ...view, save, latestFiles: () => latest };
};

describe('ModelFileEditor', () => {
  let user;

  beforeEach(() => {
    user = userEvent.setup();
    gdxMountLog.length = 0;
    disposeModelLog.length = 0;
  });

  it('shows a text file in the editor and reports edits via onChange', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'model.gms', kind: 'text', content: 'x = 1;' }]}
        onChange={onChange}
      />,
    );
    const editor = screen.getByTestId('monaco-editor');
    expect(editor).toHaveValue('x = 1;');

    await user.clear(editor);
    await user.type(editor, 'y = 2;');

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall[0].content).toBe('y = 2;');
    });
  });

  it('shows a new tab when a file is merged into initialFiles from outside (e.g. a drop)', async () => {
    const { rerender } = render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={() => {}}
      />,
    );
    expect(
      screen.queryByRole('tab', { name: /b\.gms/ }),
    ).not.toBeInTheDocument();

    rerender(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: 'dropped' },
        ]}
        onChange={() => {}}
      />,
    );

    expect(await screen.findByRole('tab', { name: /b\.gms/ })).toHaveClass(
      'active',
    );
  });

  it('starts with a single blank untitled file when there are no initial files', async () => {
    render(<ModelFileEditor initialFiles={[]} onChange={() => {}} />);

    const tabs = await screen.findAllByRole('tab');
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toHaveTextContent('untitled-1.gms');
    expect(tabs[0]).toHaveClass('active');
  });

  it('empties the tab list when closing the last tab, and double-clicking adds a new file', async () => {
    const onChange = vi.fn();
    render(<ModelFileEditor initialFiles={[]} onChange={onChange} />);
    await user.click(await screen.findByLabelText('Remove untitled-1.gms'));
    await user.click(
      await screen.findByRole('button', { name: 'Remove File' }),
    );

    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(onChange).toHaveBeenLastCalledWith([]);
    disposeModelLog.length = 0;
    await user.dblClick(screen.getByText(/Double-click here to add a file/));

    const tabs = await screen.findAllByRole('tab');
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toHaveClass('active');
    expect(screen.getByDisplayValue('untitled-1.gms')).toBeInTheDocument();
    expect(screen.getByTestId('monaco-editor')).toBeInTheDocument();
    expect(disposeModelLog).toEqual([]);
    expect(screen.queryByText(/Double-click here/)).toBeNull();
  });

  it('deletes a file when its tab close icon is clicked and confirmed via the dialog', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByLabelText('Remove b.gms'));

    expect(await screen.findByText('Please Confirm')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove File' }));

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual(['a.gms']);
    });
    expect(
      screen.queryByRole('tab', { name: /b\.gms/ }),
    ).not.toBeInTheDocument();
  });

  it("compares a re-added file to its new content, not the removed file's", async () => {
    const initialFiles = [
      { name: 'a.gms', kind: 'text', content: '' },
      { name: 'b.gms', kind: 'text', content: 'old' },
    ];
    let latest;
    const onChange = (files) => {
      latest = files;
    };
    const { rerender } = render(
      <ModelFileEditor initialFiles={initialFiles} onChange={onChange} />,
    );
    await user.click(screen.getByLabelText('Remove b.gms'));
    await user.click(screen.getByRole('button', { name: 'Remove File' }));

    // E.g. a job's results bringing the file back.
    rerender(
      <ModelFileEditor
        initialFiles={[
          ...latest,
          { name: 'b.gms', kind: 'text', content: 'new' },
        ]}
        onChange={onChange}
      />,
    );
    expect(screen.getByTestId('tab-title-b.gms')).not.toHaveClass('modified');
  });

  it("closes every file in a group at once via its header's close button, confirmed via the dialog, leaving other groups and root files alone", async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'b/three.gms', kind: 'text', content: '' },
          { name: 'root.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByLabelText('Close all files in a'));

    expect(await screen.findByText('Please Confirm')).toBeInTheDocument();
    expect(screen.getByText('a', { selector: 'code' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove Files' }));

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual(['b/three.gms', 'root.gms']);
    });
    expect(
      screen.queryByRole('tab', { name: /one\.gms/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('tab', { name: /two\.gms/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /three\.gms/ })).toBeInTheDocument();
  });

  it('keeps the group when closing it is cancelled in the dialog', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    await user.click(screen.getByLabelText('Close all files in a'));

    expect(await screen.findByText('Please Confirm')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('tab', { name: /one\.gms/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /two\.gms/ })).toBeInTheDocument();
  });

  it('empties the tab list when closing the last group', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
        initialActiveName="a/one.gms"
      />,
    );
    await user.click(screen.getByLabelText('Close all files in a'));
    await user.click(
      await screen.findByRole('button', { name: 'Remove Files' }),
    );

    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(
      screen.getByText(/Double-click here to add a file/),
    ).toBeInTheDocument();
  });

  it("downloads a single tab's own file with its own content and just its base filename", async () => {
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'data/a.gms', kind: 'text', content: 'x = 1;' }]}
        onChange={() => {}}
      />,
    );

    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-url');
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    await user.click(screen.getByLabelText('Download data/a.gms'));

    expect(createObjectURLSpy).toHaveBeenCalled();
    const downloadedBlob = createObjectURLSpy.mock.calls[0][0];
    expect(downloadedBlob).toBeInstanceOf(Blob);
    expect(await downloadedBlob.text()).toBe('x = 1;');
    expect(clickSpy).toHaveBeenCalled();

    createObjectURLSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('has no download button for files whose content is not available locally', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'huge.gdx', kind: 'oversized', size: 300 * 1024 * 1024 },
          { name: 'data.gdx', kind: 'gdx', size: 2048, omitted: true },
          { name: 'blob.bin', kind: 'binary', size: 2048, omitted: true },
        ]}
        onChange={() => {}}
      />,
    );

    await screen.findByRole('tab', { name: /huge\.gdx/ });
    expect(
      screen.queryByLabelText('Download blob.bin'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText('Download huge.gdx'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText('Download data.gdx'),
    ).not.toBeInTheDocument();
  });

  it('keeps the file when closing its tab is cancelled in the dialog', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByLabelText('Remove b.gms'));

    expect(await screen.findByText('Please Confirm')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('tab', { name: /b\.gms/ })).toBeInTheDocument();
    const lastCall = onChange.mock.calls.at(-1)?.[0];
    if (lastCall) {
      expect(lastCall.map((f) => f.name)).toContain('b.gms');
    }
  });

  it('finds a match in a non-active file via cross-file search and jumps to it', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: 'nothing here' },
          { name: 'b.gms', kind: 'text', content: 'needle found here' },
        ]}
        onChange={() => {}}
      />,
    );
    await user.type(
      screen.getByPlaceholderText('Search across files'),
      'needle',
    );

    const result = await screen.findByText(/b\.gms:1/);
    await user.click(result);

    expect(screen.getByRole('tab', { name: /b\.gms/ })).toHaveClass('active');
  });

  it('Replace All updates content across matching files', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: 'foo bar foo' },
          { name: 'b.gms', kind: 'text', content: 'no match here' },
        ]}
        onChange={onChange}
      />,
    );
    await user.type(screen.getByPlaceholderText('Search across files'), 'foo');
    await user.type(screen.getByPlaceholderText('Replace'), 'baz');
    await user.click(screen.getByRole('button', { name: 'Replace All' }));

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      const fileA = lastCall.find((f) => f.name === 'a.gms');
      expect(fileA.content).toBe('baz bar baz');
    });
  });

  it('Replace All inserts a plain replacement literally and leaves .lst files alone', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: 'price(i)' },
          { name: 'a.lst', kind: 'text', content: 'price(i)' },
        ]}
        onChange={onChange}
      />,
    );
    await user.type(screen.getByPlaceholderText('Search across files'), 'i');
    await user.type(screen.getByPlaceholderText('Replace'), '$&');
    await user.click(screen.getByRole('button', { name: 'Replace All' }));

    const [a, lst] = onChange.mock.calls.at(-1)[0];
    expect(a.content).toBe('pr$&ce($&)');
    expect(lst.content).toBe('price(i)');
  });

  it('Match Case toggle restricts search to the exact case typed', async () => {
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: 'needle here' }]}
        onChange={() => {}}
      />,
    );
    await user.type(
      screen.getByPlaceholderText('Search across files'),
      'NEEDLE',
    );
    // Case-insensitive by default, so the differently-cased query still matches.
    expect(await screen.findByText(/a\.gms:1/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Match Case' }));

    expect(await screen.findByText('No matches')).toBeInTheDocument();
  });

  it('Match Whole Word toggle excludes substring-only matches', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: 'needlework here' },
        ]}
        onChange={() => {}}
      />,
    );
    await user.type(
      screen.getByPlaceholderText('Search across files'),
      'needle',
    );
    expect(await screen.findByText(/a\.gms:1/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Match Whole Word' }));

    expect(await screen.findByText('No matches')).toBeInTheDocument();
  });

  it('Use Regular Expression toggle interprets the query as a pattern', async () => {
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 123;' }]}
        onChange={() => {}}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'Use Regular Expression' }),
    );
    await user.type(screen.getByPlaceholderText('Search across files'), '\\d+');

    expect(await screen.findByText(/a\.gms:1/)).toBeInTheDocument();
  });

  it('shows at most 20 search results, with a message noting how many more are hidden', async () => {
    const content = Array.from({ length: 25 }, () => 'needle').join('\n');
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content }]}
        onChange={() => {}}
      />,
    );
    await user.type(
      screen.getByPlaceholderText('Search across files'),
      'needle',
    );

    const results = await screen.findAllByRole('button', {
      name: /a\.gms:\d+/,
    });
    expect(results).toHaveLength(20);
    expect(screen.getByText(/\+5 more lines not shown/)).toBeInTheDocument();
  });

  it('shows no "more lines" message when every result already fits on screen', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: 'needle\nneedle' },
        ]}
        onChange={() => {}}
      />,
    );
    await user.type(
      screen.getByPlaceholderText('Search across files'),
      'needle',
    );

    await screen.findAllByRole('button', { name: /a\.gms:\d+/ });
    expect(screen.queryByText(/more lines? not shown/)).not.toBeInTheDocument();
  });

  it('renders a .gdx file via GdxViewer with its bytes', async () => {
    const bytes = textEncoder.encode('fake gdx data');
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'data.gdx', kind: 'gdx', bytes }]}
        onChange={() => {}}
      />,
    );
    expect(await screen.findByTestId('gdx-viewer')).toHaveTextContent(
      `gdx:${bytes.length} bytes`,
    );
  });

  it('passes the GDX settings to GdxViewer and reports its changes', async () => {
    const onGdxSettingsChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'data.gdx', kind: 'gdx', bytes: textEncoder.encode('x') },
        ]}
        onChange={() => {}}
        gdxSettings={{ significantDigits: 3 }}
        onGdxSettingsChange={onGdxSettingsChange}
      />,
    );
    expect(await screen.findByTestId('gdx-viewer-settings')).toHaveTextContent(
      '{"significantDigits":3}',
    );
    await userEvent.click(screen.getByText('simulate-gdx-settings-change'));
    expect(onGdxSettingsChange).toHaveBeenCalledWith({ significantDigits: 5 });
  });

  it("passes a gdx file's saved viewState to GdxViewer and stores updates without marking the draft dirty", async () => {
    const bytes = textEncoder.encode('fake gdx data');
    const savedViewState = { selectedSymNr: 5, sort: 'desc' };
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'data.gdx', kind: 'gdx', bytes, viewState: savedViewState },
        ]}
        onChange={onChange}
      />,
    );

    expect(
      await screen.findByTestId('gdx-viewer-view-state'),
    ).toHaveTextContent(JSON.stringify(savedViewState));

    await user.click(screen.getByText('simulate-gdx-view-state-change'));

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall[0].viewState).toEqual({ selectedSymNr: 1, sort: 'asc' });
    });
    // Not a content edit, so the unsaved-changes guard stays off.
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it.each(['gdx', 'binary'])(
    'shows a "not kept in draft" notice with its size for an omitted %s file',
    async (kind) => {
      render(
        <ModelFileEditor
          initialFiles={[{ name: 'data.x', kind, size: 2048, omitted: true }]}
          onChange={() => {}}
        />,
      );

      expect(
        await screen.findByText(/2\.05KB — .*wasn't kept in the local draft/),
      ).toBeInTheDocument();
      expect(screen.queryByTestId('gdx-viewer')).not.toBeInTheDocument();
      expect(gdxMountLog).toEqual([]);
    },
  );

  it('shows a size-limit notice instead of a viewer/editor for an oversized file', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'huge.gdx', kind: 'oversized', size: 300 * 1024 * 1024 },
        ]}
        onChange={() => {}}
      />,
    );

    expect(
      await screen.findByText(/never loaded into the browser/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('gdx-viewer')).not.toBeInTheDocument();
    expect(gdxMountLog).toEqual([]);
  });

  it('keeps the GdxViewer mounted (not torn down and recreated) when switching tabs away and back', async () => {
    const bytes = textEncoder.encode('fake gdx data');
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'data.gdx', kind: 'gdx', bytes },
        ]}
        onChange={() => {}}
      />,
    );

    await user.click(screen.getByRole('tab', { name: /data\.gdx/ }));
    await screen.findByTestId('gdx-viewer');
    expect(gdxMountLog).toEqual(['mount']);

    await user.click(screen.getByRole('tab', { name: /a\.gms/ }));
    await user.click(screen.getByRole('tab', { name: /data\.gdx/ }));

    // Still just the one mount from opening the tab the first time - Monaco's
    // container div swapping active tabs never unmounted/remounted it.
    expect(gdxMountLog).toEqual(['mount']);
  });

  it("hides (rather than just leaving mounted and visible) a GDX viewer's pane once its tab is no longer active", async () => {
    const bytes = textEncoder.encode('fake gdx data');
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'data.gdx', kind: 'gdx', bytes },
        ]}
        onChange={() => {}}
      />,
    );

    await user.click(screen.getByRole('tab', { name: /data\.gdx/ }));
    await screen.findByTestId('gdx-viewer');
    const pane = screen
      .getByTestId('gdx-viewer')
      .closest('.model-file-editor-pane');
    expect(pane).not.toHaveClass('d-none');

    await user.click(screen.getByRole('tab', { name: /a\.gms/ }));

    // jsdom has no Bootstrap CSS, so check the class rather than visibility.
    expect(pane).toHaveClass('d-none');

    await user.click(screen.getByRole('tab', { name: /data\.gdx/ }));
    expect(pane).not.toHaveClass('d-none');
  });

  it('passes updated bytes to the existing GdxViewer instead of remounting it when the underlying file is overwritten (e.g. a job re-run)', async () => {
    const bytesV1 = textEncoder.encode('first run');
    const bytesV2 = textEncoder.encode('second run, more output than before');
    const { rerender } = render(
      <ModelFileEditor
        initialFiles={[{ name: 'data.gdx', kind: 'gdx', bytes: bytesV1 }]}
        onChange={() => {}}
      />,
    );
    expect(await screen.findByTestId('gdx-viewer')).toHaveTextContent(
      `gdx:${bytesV1.length} bytes`,
    );
    expect(gdxMountLog).toEqual(['mount']);

    // Mirrors ModelFileEditorPage merging a finished job's result archive
    // back in under the same file name.
    rerender(
      <ModelFileEditor
        initialFiles={[{ name: 'data.gdx', kind: 'gdx', bytes: bytesV2 }]}
        onChange={() => {}}
      />,
    );

    expect(await screen.findByTestId('gdx-viewer')).toHaveTextContent(
      `gdx:${bytesV2.length} bytes`,
    );
    expect(gdxMountLog).toEqual(['mount']);
  });

  it('reorders tabs via drag and drop', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
          { name: 'c.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-a.gms'), {
      dataTransfer: dt,
    });
    // Top half of the (stubbed) 20px-tall target - drops before it.
    stubTabRect(screen.getByTestId('tab-title-c.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-c.gms'), dt, 5);
    fireEvent.drop(screen.getByTestId('tab-title-c.gms'), {
      dataTransfer: dt,
    });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual(['b.gms', 'a.gms', 'c.gms']);
    });
  });

  it("drops a tab after its target when dragged over the target's bottom half", async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
          { name: 'c.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-c.gms'), {
      dataTransfer: dt,
    });
    // Bottom half of the (stubbed) 20px-tall target - drops after it.
    stubTabRect(screen.getByTestId('tab-title-a.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-a.gms'), dt, 15);
    fireEvent.drop(screen.getByTestId('tab-title-a.gms'), {
      dataTransfer: dt,
    });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual(['a.gms', 'c.gms', 'b.gms']);
    });
  });

  it('shows a before/after drop indicator on the hovered tab while dragging', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
          { name: 'c.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-a.gms'), {
      dataTransfer: dt,
    });
    // Before b.gms would be a no-op position, which shows no indicator.
    stubTabRect(screen.getByTestId('tab-title-c.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-c.gms'), dt, 5);
    expect(screen.getByTestId('tab-title-c.gms')).toHaveClass('drop-before');

    fireDragOverAt(screen.getByTestId('tab-title-c.gms'), dt, 15);
    expect(screen.getByTestId('tab-title-c.gms')).toHaveClass('drop-after');
    expect(screen.getByTestId('tab-title-c.gms')).not.toHaveClass(
      'drop-before',
    );

    fireEvent.dragEnd(screen.getByTestId('tab-title-a.gms'), {
      dataTransfer: dt,
    });
    expect(screen.getByTestId('tab-title-c.gms')).not.toHaveClass('drop-after');
  });

  it('shows no drop indicator when hovering the position a tab is already in', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-a.gms'), {
      dataTransfer: dt,
    });
    // a.gms is already immediately before b.gms - hovering "before b.gms"
    // wouldn't actually move it anywhere.
    stubTabRect(screen.getByTestId('tab-title-b.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-b.gms'), dt, 5);

    expect(screen.getByTestId('tab-title-b.gms')).not.toHaveClass(
      'drop-before',
    );
    expect(screen.getByTestId('tab-title-b.gms')).not.toHaveClass('drop-after');
  });

  it('shows a folder as a collapsible group header, with a file count, above its own files', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );

    const header = screen.getByTestId('group-header-a');
    expect(header).toHaveTextContent('a');
    expect(header).toHaveTextContent('2');
    expect(screen.getByRole('tab', { name: /root\.gms/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /one\.gms/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /two\.gms/ })).toBeInTheDocument();
  });

  it('collapses and re-expands a folder in the sidebar when its group header is clicked', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    const header = screen.getByTestId('group-header-a');
    expect(header).toHaveAttribute('aria-expanded', 'true');

    await user.click(header);

    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(header).toHaveClass('collapsed');
    expect(
      screen.queryByRole('tab', { name: /one\.gms/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('tab', { name: /two\.gms/ }),
    ).not.toBeInTheDocument();
    // A root-level file has no group of its own, so it's never affected by
    // any folder's collapse state.
    expect(screen.getByRole('tab', { name: /root\.gms/ })).toBeInTheDocument();

    await user.click(header);

    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('tab', { name: /one\.gms/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /two\.gms/ })).toBeInTheDocument();
  });

  it('toggles a group header via the keyboard (Enter/Space), not just a click', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    const header = screen.getByTestId('group-header-a');
    header.focus();

    await user.keyboard('{Enter}');
    expect(header).toHaveAttribute('aria-expanded', 'false');

    await user.keyboard(' ');
    expect(header).toHaveAttribute('aria-expanded', 'true');
  });

  it("keeps a file's content pane showing even while its folder is collapsed in the sidebar", async () => {
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a/one.gms', kind: 'text', content: 'x = 1;' }]}
        onChange={() => {}}
      />,
    );
    expect(await screen.findByTestId('monaco-editor')).toHaveValue('x = 1;');

    await user.click(screen.getByTestId('group-header-a'));

    expect(
      screen.queryByRole('tab', { name: /one\.gms/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('monaco-editor')).toHaveValue('x = 1;');
  });

  it('auto-expands a collapsed folder when one of its files becomes active again (e.g. via Quick Open)', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'a/one.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    await user.click(screen.getByTestId('group-header-a'));
    expect(
      screen.queryByRole('tab', { name: /one\.gms/ }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Go to File/i }));
    await user.type(screen.getByPlaceholderText('Go to file…'), 'one');
    await user.click(screen.getByRole('option', { name: 'a/one.gms' }));

    expect(screen.getByRole('tab', { name: /one\.gms/ })).toBeInTheDocument();
    expect(screen.getByTestId('group-header-a')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('sets a folder color via its group header, shown as a bottom border, reported via onGroupColorsChange, and clearable again', async () => {
    const onGroupColorsChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a/one.gms', kind: 'text', content: '' }]}
        onChange={() => {}}
        onGroupColorsChange={onGroupColorsChange}
      />,
    );
    const header = screen.getByTestId('group-header-a');
    expect(header.style.borderBottomColor).toBe('transparent');
    expect(
      screen.queryByRole('button', { name: /Clear a color/i }),
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('group-color-a'), {
      target: { value: '#ff0000' },
    });

    expect(header.style.borderBottomColor).toBe('rgb(255, 0, 0)');
    await waitFor(() =>
      expect(onGroupColorsChange).toHaveBeenLastCalledWith({ a: '#ff0000' }),
    );

    await user.click(screen.getByRole('button', { name: /Clear a color/i }));

    expect(header.style.borderBottomColor).toBe('transparent');
    await waitFor(() =>
      expect(onGroupColorsChange).toHaveBeenLastCalledWith({}),
    );
  });

  it('seeds a folder color from initialGroupColors', async () => {
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a/one.gms', kind: 'text', content: '' }]}
        onChange={() => {}}
        initialGroupColors={{ a: '#00ff00' }}
      />,
    );

    expect(screen.getByTestId('group-header-a').style.borderBottomColor).toBe(
      'rgb(0, 255, 0)',
    );
  });

  it('does not reorder tabs when a drag is dropped back on its own tab', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-a.gms'), {
      dataTransfer: dt,
    });
    fireEvent.drop(screen.getByTestId('tab-title-a.gms'), {
      dataTransfer: dt,
    });

    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'a.gms',
      'b.gms',
    ]);
  });

  it('drags a tab from outside any folder to sit after a folder group, at the very end of the strip', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'b/three.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-root.gms'), {
      dataTransfer: dt,
    });
    // Bottom half of the (stubbed) 20px-tall target - drops after it, i.e.
    // at the very end of the whole strip.
    stubTabRect(screen.getByTestId('tab-title-b/three.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-b/three.gms'), dt, 15);
    fireEvent.drop(screen.getByTestId('tab-title-b/three.gms'), {
      dataTransfer: dt,
    });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'a/one.gms',
        'a/two.gms',
        'b/three.gms',
        'root.gms',
      ]);
    });
  });

  it('drags a tab from outside any folder, currently first, to after a folder group that follows it', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'test/a.gms', kind: 'text', content: '' },
          { name: 'test/b.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-root.gms'), {
      dataTransfer: dt,
    });
    stubTabRect(screen.getByTestId('tab-title-test/b.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-test/b.gms'), dt, 15);
    fireEvent.drop(screen.getByTestId('tab-title-test/b.gms'), {
      dataTransfer: dt,
    });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'test/a.gms',
        'test/b.gms',
        'root.gms',
      ]);
    });
  });

  it("treats dropping after a foreign group's (visible, representative) first tab as dropping after the whole group", async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'root.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-root.gms'), {
      dataTransfer: dt,
    });
    // After a foreign group's header means after the whole group.
    stubTabRect(screen.getByTestId('tab-title-a/one.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-a/one.gms'), dt, 15);
    fireEvent.drop(screen.getByTestId('tab-title-a/one.gms'), {
      dataTransfer: dt,
    });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'a/one.gms',
        'a/two.gms',
        'root.gms',
      ]);
    });
  });

  it("still refuses to wedge a tab between two members of a different folder's group", async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'root.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-root.gms'), {
      dataTransfer: dt,
    });
    // Top half of "a/two.gms" - would land it between a/one.gms and
    // a/two.gms, splitting the "a" folder's group in two.
    stubTabRect(screen.getByTestId('tab-title-a/two.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-a/two.gms'), dt, 5);
    fireEvent.drop(screen.getByTestId('tab-title-a/two.gms'), {
      dataTransfer: dt,
    });

    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'one.gms',
      'two.gms',
      'root.gms',
    ]);
    // Only the initial mount call - the rejected drop never reaches
    // mutateFiles, so there's no second call reflecting a reorder.
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("refuses to drag a tab out of the middle of its own folder's group (that would split the group apart)", async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'b/three.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-a/two.gms'), {
      dataTransfer: dt,
    });
    // Bottom half of the last tab - dropping "a/two.gms" here would leave
    // "a/one.gms" behind, splitting the "a" folder's group in two.
    stubTabRect(screen.getByTestId('tab-title-b/three.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-b/three.gms'), dt, 15);
    fireEvent.drop(screen.getByTestId('tab-title-b/three.gms'), {
      dataTransfer: dt,
    });

    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'one.gms',
      'two.gms',
      'root.gms',
      'three.gms',
    ]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('still allows reordering tabs within the same folder group', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'root.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-a/two.gms'), {
      dataTransfer: dt,
    });
    stubTabRect(screen.getByTestId('tab-title-a/one.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-a/one.gms'), dt, 5);
    fireEvent.drop(screen.getByTestId('tab-title-a/one.gms'), {
      dataTransfer: dt,
    });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'a/two.gms',
        'a/one.gms',
        'root.gms',
      ]);
    });
  });

  it('drags a whole folder group by its group header', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'b/x.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    const header = screen.getByTestId('group-header-a');
    fireEvent.dragStart(header, { dataTransfer: dt });

    expect(header).toHaveClass('dragging');
    expect(screen.getByTestId('tab-title-a/one.gms')).toHaveClass('dragging');
    expect(screen.getByTestId('tab-title-a/two.gms')).toHaveClass('dragging');

    stubTabRect(screen.getByTestId('tab-title-b/x.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-b/x.gms'), dt, 15);
    fireEvent.drop(screen.getByTestId('tab-title-b/x.gms'), {
      dataTransfer: dt,
    });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'b/x.gms',
        'a/one.gms',
        'a/two.gms',
      ]);
    });
  });

  it('drops a dragged group into the empty space below the last row (not just directly on it), landing at the very end', async () => {
    // The empty space below the last row bubbles up to the sidebar itself.
    const onChange = vi.fn();
    const { container } = render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'b/x.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('group-header-a'), {
      dataTransfer: dt,
    });
    const sidebar = container.querySelector('.model-file-editor-sidebar');
    fireEvent.dragOver(sidebar, { dataTransfer: dt });
    fireEvent.drop(sidebar, { dataTransfer: dt });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'b/x.gms',
        'a/one.gms',
        'a/two.gms',
      ]);
    });
  });

  it("shows the drop indicator on a foreign group's actual first/last file row - not its header - and drops exactly where shown", async () => {
    // The indicator shows where the drop will land, not the hovered header.
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-root.gms'), {
      dataTransfer: dt,
    });
    const header = screen.getByTestId('group-header-a');
    stubTabRect(header);
    // Bottom half - "after" the group, i.e. past a/two.gms (its last
    // member), not right below the header.
    fireDragOverAt(header, dt, 15);

    expect(header).not.toHaveClass('drop-after');
    expect(header).not.toHaveClass('drop-before');
    expect(screen.getByTestId('tab-title-a/two.gms')).toHaveClass('drop-after');

    fireEvent.drop(header, { dataTransfer: dt });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'a/one.gms',
        'a/two.gms',
        'root.gms',
      ]);
    });
  });

  it("shows the drop indicator on a foreign group's header (not its first file's own row) when landing before the whole group", async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'root.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-root.gms'), {
      dataTransfer: dt,
    });
    const header = screen.getByTestId('group-header-a');
    stubTabRect(header);
    // Top half - "before" the group.
    fireDragOverAt(header, dt, 5);

    expect(header).toHaveClass('drop-before');
    expect(screen.getByTestId('tab-title-a/one.gms')).not.toHaveClass(
      'drop-before',
    );
    expect(screen.getByTestId('tab-title-a/one.gms')).not.toHaveClass(
      'drop-after',
    );

    fireEvent.drop(header, { dataTransfer: dt });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'root.gms',
        'a/one.gms',
        'a/two.gms',
      ]);
    });
  });

  it("shows a whole-group drag's own indicator on the target's header when landing before it, not on the target's first file", async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'test/one.gms', kind: 'text', content: '' },
          { name: 'test/two.gms', kind: 'text', content: '' },
          { name: 'bla/x.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('group-header-bla'), {
      dataTransfer: dt,
    });
    const header = screen.getByTestId('group-header-test');
    stubTabRect(header);
    fireDragOverAt(header, dt, 5);

    expect(header).toHaveClass('drop-before');
    expect(screen.getByTestId('tab-title-test/one.gms')).not.toHaveClass(
      'drop-before',
    );

    fireEvent.drop(header, { dataTransfer: dt });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'bla/x.gms',
        'test/one.gms',
        'test/two.gms',
      ]);
    });
  });

  it('drags a group in between two root-level files, not just to the very top or bottom of the whole strip', async () => {
    // Root-level files aren't a folder, so nothing gets split here.
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'one.gms', kind: 'text', content: '' },
          { name: 'two.gms', kind: 'text', content: '' },
          { name: 'a/x.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('group-header-a'), {
      dataTransfer: dt,
    });
    const target = screen.getByTestId('tab-title-one.gms');
    stubTabRect(target);
    // Bottom half - "after" one.gms, i.e. right between the two root files.
    fireDragOverAt(target, dt, 15);

    expect(target).toHaveClass('drop-after');

    fireEvent.drop(target, { dataTransfer: dt });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'one.gms',
        'a/x.gms',
        'two.gms',
      ]);
    });
  });

  it("does not remap a root file's own after-side to the end of the whole root run (root files aren't a group)", async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'one.gms', kind: 'text', content: '' },
          { name: 'two.gms', kind: 'text', content: '' },
          { name: 'three.gms', kind: 'text', content: '' },
          { name: 'a/x.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('group-header-a'), {
      dataTransfer: dt,
    });
    // one.gms is the *first* root file - the old header-remap logic would
    // have jumped this straight to "after the last root file" instead.
    const target = screen.getByTestId('tab-title-one.gms');
    stubTabRect(target);
    fireDragOverAt(target, dt, 15);

    fireEvent.drop(target, { dataTransfer: dt });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'one.gms',
        'a/x.gms',
        'two.gms',
        'three.gms',
      ]);
    });
  });

  it("still refuses to wedge a root file into the middle of a named folder's own run", async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'root.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-root.gms'), {
      dataTransfer: dt,
    });
    // Top half of a/two.gms - would land root.gms between a/one.gms and
    // a/two.gms, splitting the "a" folder in two.
    const target = screen.getByTestId('tab-title-a/two.gms');
    stubTabRect(target);
    fireDragOverAt(target, dt, 5);

    expect(target).not.toHaveClass('drop-before');

    fireEvent.drop(target, { dataTransfer: dt });

    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'one.gms',
      'two.gms',
      'root.gms',
    ]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("falls back to the header itself when a foreign group's resolved landing spot is inside a collapsed folder", async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    await user.click(screen.getByTestId('group-header-a'));

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-root.gms'), {
      dataTransfer: dt,
    });
    const header = screen.getByTestId('group-header-a');
    stubTabRect(header);
    fireDragOverAt(header, dt, 15);

    expect(header).toHaveClass('drop-after');
  });

  it('shows no drop indicator when dragging a group over a middle file of another (expanded) group - only its edges are valid', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'b/one.gms', kind: 'text', content: '' },
          { name: 'b/two.gms', kind: 'text', content: '' },
          { name: 'b/three.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );
    onChange.mockClear();

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('group-header-a'), {
      dataTransfer: dt,
    });
    const middle = screen.getByTestId('tab-title-b/two.gms');
    stubTabRect(middle);
    fireDragOverAt(middle, dt, 5);
    expect(middle).not.toHaveClass('drop-before');
    expect(middle).not.toHaveClass('drop-after');
    fireDragOverAt(middle, dt, 15);
    expect(middle).not.toHaveClass('drop-before');
    expect(middle).not.toHaveClass('drop-after');
    expect(screen.getByTestId('tab-title-b/three.gms')).not.toHaveClass(
      'drop-before',
    );
    expect(screen.getByTestId('tab-title-b/three.gms')).not.toHaveClass(
      'drop-after',
    );

    fireEvent.drop(middle, { dataTransfer: dt });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.dragStart(screen.getByTestId('group-header-a'), {
      dataTransfer: dt,
    });
    const last = screen.getByTestId('tab-title-b/three.gms');
    stubTabRect(last);
    fireDragOverAt(last, dt, 15);
    expect(last).toHaveClass('drop-after');
    fireEvent.drop(last, { dataTransfer: dt });

    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'b/one.gms',
        'b/two.gms',
        'b/three.gms',
        'a/one.gms',
        'a/two.gms',
      ]);
    });
  });

  it('never shows a drop indicator anywhere outside its own group while dragging one file out of a multi-file group', async () => {
    // Only positions within its own group are valid; root.gms borders group
    // "a", so it is left out.
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'b/x.gms', kind: 'text', content: '' },
          { name: 'b/y.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-a/two.gms'), {
      dataTransfer: dt,
    });

    const foreignRows = [
      screen.getByTestId('group-header-b'),
      screen.getByTestId('tab-title-b/x.gms'),
      screen.getByTestId('tab-title-b/y.gms'),
    ];
    for (const row of foreignRows) {
      stubTabRect(row);
      fireDragOverAt(row, dt, 5);
      expect(row).not.toHaveClass('drop-before');
      expect(row).not.toHaveClass('drop-after');
      fireDragOverAt(row, dt, 15);
      expect(row).not.toHaveClass('drop-before');
      expect(row).not.toHaveClass('drop-after');
    }
  });

  it("does not also mark a group's header when the drop indicator is on that group's own first file", async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );

    const dt = makeTabDragTransfer();
    // Dragging a/two.gms (not the whole group) over a/one.gms's own top
    // half is a legitimate within-group reorder.
    fireEvent.dragStart(screen.getByTestId('tab-title-a/two.gms'), {
      dataTransfer: dt,
    });
    stubTabRect(screen.getByTestId('tab-title-a/one.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-a/one.gms'), dt, 5);

    expect(screen.getByTestId('tab-title-a/one.gms')).toHaveClass(
      'drop-before',
    );
    expect(screen.getByTestId('group-header-a')).not.toHaveClass('drop-before');
    expect(screen.getByTestId('group-header-a')).not.toHaveClass('drop-after');
  });

  it('refuses to move a single file out of a multi-file group via a plain drag (only a whole-group drag via the header can)', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'b/x.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );

    const dt = makeTabDragTransfer();
    fireEvent.dragStart(screen.getByTestId('tab-title-a/one.gms'), {
      dataTransfer: dt,
    });
    stubTabRect(screen.getByTestId('tab-title-b/x.gms'));
    fireDragOverAt(screen.getByTestId('tab-title-b/x.gms'), dt, 15);
    fireEvent.drop(screen.getByTestId('tab-title-b/x.gms'), {
      dataTransfer: dt,
    });

    // Leaving a/two.gms behind would split the "a" group.
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'one.gms',
      'two.gms',
      'x.gms',
    ]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('excludes a file from Run/Save and includes it again via its eye button', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'result.lst', kind: 'text', content: '' }]}
        onChange={onChange}
      />,
    );
    onChange.mockClear();
    const tab = screen.getByRole('tab');
    const toggle = within(tab).getByRole('button', {
      name: 'Exclude result.lst from Run/Save',
    });

    await user.click(toggle);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0][0].excluded).toBe(true);
    expect(tab).toHaveClass('excluded');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    await user.click(toggle);
    expect(onChange.mock.calls.at(-1)[0][0].excluded).toBe(false);
    expect(tab).not.toHaveClass('excluded');
  });

  it('double-clicking an inactive tab switches to it and renames it, without excluding it', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );
    const tab = screen.getByTestId('tab-title-b.gms');
    await user.dblClick(within(tab).getByText('b.gms'));

    expect(tab).toHaveClass('active');
    expect(within(tab).getByRole('textbox')).toHaveValue('b.gms');
    expect(tab).not.toHaveClass('excluded');
    expect(
      onChange.mock.calls.at(-1)[0].find((f) => f.name === 'b.gms').excluded,
    ).toBeFalsy();
  });

  it('switches tabs with Enter and renames with F2 from the keyboard', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    const tab = screen.getByTestId('tab-title-b.gms');
    tab.focus();
    await user.keyboard('{Enter}');
    expect(tab).toHaveClass('active');
    tab.focus(); // the opened file's editor took focus
    await user.keyboard('{F2}');
    expect(within(tab).getByRole('textbox')).toHaveValue('b.gms');
  });

  it('shows a placeholder for other binary files instead of an editor', async () => {
    const bytes = new Uint8Array(2048);
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'blob.bin', kind: 'binary', bytes }]}
        onChange={() => {}}
      />,
    );
    expect(
      await screen.findByText(/not editable here, kept as-is/),
    ).toBeInTheDocument();
  });

  it('renames a file via double-click on its tab label', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={onChange}
      />,
    );
    const tab = screen.getByRole('tab', { name: /a\.gms/ });
    await user.dblClick(within(tab).getByText('a.gms'));

    const input = within(tab).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'b.gms{Enter}');

    expect(await screen.findByRole('tab', { name: /b\.gms/ })).toHaveClass(
      'active',
    );
    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual(['b.gms']);
    });
  });

  it('rejects a rename to a name that already exists, via the same alert used elsewhere in the app', async () => {
    const setAlertMsg = vi.fn();
    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditor
          initialFiles={[
            { name: 'a.gms', kind: 'text', content: '' },
            { name: 'b.gms', kind: 'text', content: '' },
          ]}
          onChange={() => {}}
        />
      </AlertContext.Provider>,
    );
    const tab = screen.getByRole('tab', { name: /a\.gms/ });
    await user.dblClick(within(tab).getByText('a.gms'));
    const input = within(tab).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'b.gms{Enter}');

    await waitFor(() =>
      expect(setAlertMsg).toHaveBeenCalledWith(
        'A file with that name already exists.',
      ),
    );
    expect(screen.getByRole('tab', { name: /a\.gms/ })).toBeInTheDocument();
  });

  it('rejects a rename that would make a file and a folder share a name', async () => {
    const setAlertMsg = vi.fn();
    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditor
          initialFiles={[
            { name: 'a.gms', kind: 'text', content: '' },
            { name: 'data/b.gms', kind: 'text', content: '' },
          ]}
          onChange={() => {}}
        />
      </AlertContext.Provider>,
    );
    const tab = screen.getByRole('tab', { name: /a\.gms/ });
    await user.dblClick(within(tab).getByText('a.gms'));
    const input = within(tab).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'data{Enter}');

    expect(setAlertMsg).toHaveBeenCalledWith(
      expect.stringContaining('clashes with "data/b.gms"'),
    );
    expect(screen.getByTestId('tab-title-a.gms')).toBeInTheDocument();
  });

  it('renames a file into a nested folder by including a slash, creating a group header for it', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={onChange}
      />,
    );
    expect(screen.queryByTestId('group-header-data')).not.toBeInTheDocument();
    const tab = screen.getByRole('tab', { name: /a\.gms/ });
    await user.dblClick(within(tab).getByText('a.gms'));
    const input = within(tab).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'data/input.gms{Enter}');

    expect(await screen.findByTestId('group-header-data')).toHaveTextContent(
      'data',
    );
    const renamedTab = screen.getByRole('tab', { name: /input\.gms/ });
    expect(renamedTab).toHaveClass('active');
    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual(['data/input.gms']);
    });
  });

  it('joins an existing folder group when renamed into it, instead of splitting that group into two', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'tmp/test.gms', kind: 'text', content: '' },
          { name: 'test.gms', kind: 'text', content: '' },
          { name: 'bla.gms', kind: 'text', content: '' },
        ]}
        onChange={onChange}
      />,
    );
    const tab = screen.getByRole('tab', { name: /bla\.gms/ });
    await user.dblClick(within(tab).getByText('bla.gms'));
    const input = within(tab).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'tmp/bla.gms{Enter}');

    await screen.findByRole('tab', { name: /bla\.gms/ });
    expect(screen.getAllByTestId('group-header-tmp')).toHaveLength(1);
    await waitFor(() => {
      const lastCall = onChange.mock.calls.at(-1)[0];
      expect(lastCall.map((f) => f.name)).toEqual([
        'tmp/test.gms',
        'tmp/bla.gms',
        'test.gms',
      ]);
    });
  });

  it('keeps a folder in one piece when a file in its middle is renamed into a new folder', async () => {
    const onChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={['a/1.gms', 'a/2.gms', 'a/3.gms', 'x.gms'].map(
          (name) => ({ name, kind: 'text', content: '' }),
        )}
        onChange={onChange}
      />,
    );
    const tab = screen.getByRole('tab', { name: /2\.gms/ });
    await user.dblClick(within(tab).getByText('2.gms'));
    const input = within(tab).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'b/2.gms{Enter}');

    await waitFor(() =>
      expect(onChange.mock.calls.at(-1)[0].map((f) => f.name)).toEqual([
        'a/1.gms',
        'a/3.gms',
        'b/2.gms',
        'x.gms',
      ]),
    );
    expect(screen.getAllByTestId('group-header-a')).toHaveLength(1);
  });

  it.each([
    ['../evil.gms', 'a leading ".." segment'],
    ['data/../evil.gms', 'a ".." segment mid-path'],
    ['/evil.gms', 'a leading slash'],
    ['data//evil.gms', 'a doubled slash'],
    ['data/', 'a trailing slash'],
  ])(
    'rejects a rename to %s (%s) instead of silently accepting it',
    async (unsafeName) => {
      const onChange = vi.fn();
      const setAlertMsg = vi.fn();
      render(
        <AlertContext.Provider value={['', setAlertMsg]}>
          <ModelFileEditor
            initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
            onChange={onChange}
          />
        </AlertContext.Provider>,
      );
      const tab = screen.getByRole('tab', { name: /a\.gms/ });
      await user.dblClick(within(tab).getByText('a.gms'));
      const input = within(tab).getByRole('textbox');
      await user.clear(input);
      await user.type(input, `${unsafeName}{Enter}`);

      await waitFor(() =>
        expect(setAlertMsg).toHaveBeenCalledWith(
          expect.stringMatching(/allowed/i),
        ),
      );
      expect(screen.getByRole('tab', { name: /a\.gms/ })).toBeInTheDocument();
      onChange.mock.calls.forEach(([call]) => {
        expect(call.some((f) => f.name === unsafeName)).toBe(false);
      });
    },
  );

  it('groups files from the same folder together in the sidebar, in first-appearance order', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a/one.gms', kind: 'text', content: '' },
          { name: 'root.gms', kind: 'text', content: '' },
          { name: 'a/two.gms', kind: 'text', content: '' },
          { name: 'b/three.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );

    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      'one.gms',
      'two.gms',
      'root.gms',
      'three.gms',
    ]);
    const headers = screen.getAllByTestId(/^group-header-/);
    expect(headers.map((h) => h.dataset.testid)).toEqual([
      'group-header-a',
      'group-header-b',
    ]);
  });

  const manyFiles = (count) =>
    Array.from({ length: count }, (_, i) => ({
      name: `file${i}.gms`,
      kind: 'text',
      content: '',
    }));

  it('does not show a sidebar filter box with 10 or fewer tabs open', async () => {
    render(
      <ModelFileEditor initialFiles={manyFiles(10)} onChange={() => {}} />,
    );

    expect(
      screen.queryByPlaceholderText('Filter tabs…'),
    ).not.toBeInTheDocument();
  });

  it('shows a sticky filter box once more than 10 tabs are open, narrowing the sidebar by file name', async () => {
    render(
      <ModelFileEditor initialFiles={manyFiles(11)} onChange={() => {}} />,
    );

    expect(screen.getAllByRole('tab')).toHaveLength(11);

    await user.type(screen.getByPlaceholderText('Filter tabs…'), 'file3.gms');

    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'file3.gms',
    ]);
  });

  it('shows a matching file even when its folder is collapsed while filtering, without disturbing the actual collapse state', async () => {
    const files = [
      ...manyFiles(9),
      { name: 'a/needle.gms', kind: 'text', content: '' },
      { name: 'a/other.gms', kind: 'text', content: '' },
    ];
    render(<ModelFileEditor initialFiles={files} onChange={() => {}} />);
    await user.click(screen.getByTestId('group-header-a'));
    expect(
      screen.queryByRole('tab', { name: /needle\.gms/ }),
    ).not.toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Filter tabs…'), 'needle');

    expect(
      screen.getByRole('tab', { name: /needle\.gms/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('tab', { name: /other\.gms/ }),
    ).not.toBeInTheDocument();

    await user.clear(screen.getByPlaceholderText('Filter tabs…'));

    // Clearing the filter goes right back to how "a" actually stood before
    // filtering touched anything - still collapsed.
    expect(
      screen.queryByRole('tab', { name: /needle\.gms/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('group-header-a')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('shows a "no matching tabs" message when the filter matches nothing', async () => {
    render(
      <ModelFileEditor initialFiles={manyFiles(11)} onChange={() => {}} />,
    );

    await user.type(
      screen.getByPlaceholderText('Filter tabs…'),
      'nothing-matches-this',
    );

    expect(screen.getByText('No matching tabs')).toBeInTheDocument();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
  });

  it('opens the quick-open palette via the "Go to File" button and switches tabs on selection', async () => {
    const scrollIntoViewSpy = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'report.lst', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('tab', { name: /a\.gms/ })).toHaveClass('active');

    await user.click(screen.getByRole('button', { name: /Go to File/i }));
    await user.type(screen.getByPlaceholderText('Go to file…'), 'lst');
    await user.click(screen.getByRole('option', { name: 'report.lst' }));

    expect(screen.getByRole('tab', { name: /report\.lst/ })).toHaveClass(
      'active',
    );
    expect(
      screen.queryByPlaceholderText('Go to file…'),
    ).not.toBeInTheDocument();
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({
      inline: 'nearest',
      block: 'nearest',
    });
    scrollIntoViewSpy.mockRestore();
  });

  it('opens the quick-open palette with Ctrl+P, even while the editor has focus', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    screen.getByTestId('monaco-editor').focus();

    await user.keyboard('{Control>}p{/Control}');

    expect(
      await screen.findByPlaceholderText('Go to file…'),
    ).toBeInTheDocument();
  });

  it('creates a new tab, ready to rename, when double-clicking empty tab bar space', async () => {
    const { container } = render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={() => {}}
      />,
    );
    const sidebar = container.querySelector('.model-file-editor-sidebar');
    await user.dblClick(sidebar);

    const newTab = await screen.findByRole('tab', {
      name: /untitled-1\.gms/,
    });
    expect(newTab).toHaveClass('active');
    expect(within(newTab).getByRole('textbox')).toHaveValue('untitled-1.gms');
  });

  it('does not create a new tab when double-clicking inside the editor (e.g. to select a word)', async () => {
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 1;' }]}
        onChange={() => {}}
      />,
    );
    await user.dblClick(screen.getByTestId('monaco-editor'));

    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(
      screen.queryByRole('tab', { name: /untitled-1\.gms/ }),
    ).not.toBeInTheDocument();
  });

  it('resizes the sidebar by dragging its divider to the right', () => {
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={() => {}}
      />,
    );
    const sidebar = document.querySelector('.model-file-editor-sidebar');
    expect(sidebar).toHaveStyle({ width: '240px' });

    const divider = screen.getByRole('separator', {
      name: /resize file sidebar/i,
    });

    fireEvent.mouseDown(divider, { clientX: 200 });
    fireEvent.mouseMove(document, { clientX: 300 });
    fireEvent.mouseUp(document);
    expect(sidebar).toHaveStyle({ width: '340px' });
  });

  it('reports its own required minimum width (sidebar + divider + content floor) to the parent, and keeps it updated as the sidebar is resized', () => {
    const onMinWidthChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={() => {}}
        onMinWidthChange={onMinWidthChange}
      />,
    );
    // Sidebar (240) + divider (9) + content pane floor (300).
    expect(onMinWidthChange).toHaveBeenLastCalledWith(549);

    const divider = screen.getByRole('separator', {
      name: /resize file sidebar/i,
    });
    fireEvent.mouseDown(divider, { clientX: 0 });
    fireEvent.mouseMove(document, { clientX: 100 });
    fireEvent.mouseUp(document);

    expect(onMinWidthChange).toHaveBeenLastCalledWith(649);
  });

  it('adds multiple files dropped directly onto the editor as new tabs', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={onChange}
      />,
    );
    const dropTarget = container.querySelector('.model-file-editor-dropzone');
    const fileB = new File(['b content'], 'b.gms', { type: 'text/plain' });
    const fileC = new File(['c content'], 'c.gms', { type: 'text/plain' });

    fireEvent.drop(dropTarget, makeDataTransfer([fileB, fileC]));

    expect(
      await screen.findByRole('tab', { name: /b\.gms/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /c\.gms/ })).toBeInTheDocument();
  });

  it('adds an externally dropped file even when it lands on the sidebar/tab strip rather than the editor pane', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={onChange}
      />,
    );
    const sidebar = container.querySelector('.model-file-editor-sidebar');
    const fileB = new File(['b content'], 'b.gms', { type: 'text/plain' });

    fireEvent.drop(sidebar, makeDataTransfer([fileB]));

    expect(
      await screen.findByRole('tab', { name: /b\.gms/ }),
    ).toBeInTheDocument();
  });

  it('keeps a dropped folder structure intact instead of flattening it into root-level tabs', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <ModelFileEditor initialFiles={[]} onChange={onChange} />,
    );
    const dropTarget = container.querySelector('.model-file-editor-dropzone');
    // jsdom lacks webkitGetAsEntry, so file-selector falls back to
    // webkitRelativePath to compute relativePath.
    const makeDroppedFile = (relativePath, content) => {
      const file = new File([content], relativePath.split('/').pop(), {
        type: 'text/plain',
      });
      file.webkitRelativePath = relativePath;
      return file;
    };
    const main = makeDroppedFile('models/main.gms', 'x = 1;');
    const input = makeDroppedFile('models/data/input.gms', 'y = 2;');

    fireEvent.drop(dropTarget, makeDataTransfer([main, input]));

    expect(
      await screen.findByTestId('group-header-models'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('group-header-models/data')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /main\.gms/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /input\.gms/ })).toBeInTheDocument();
    const savedFiles = onChange.mock.calls.at(-1)[0];
    expect(savedFiles.map((f) => f.name)).toEqual(
      expect.arrayContaining(['models/data/input.gms', 'models/main.gms']),
    );
  });

  it.each([
    ['main.lst', 'true'],
    ['a.gms', 'false'],
  ])('opens %s with readOnly=%s', async (name, readOnly) => {
    render(
      <ModelFileEditor
        initialFiles={[{ name, kind: 'text', content: 'x' }]}
        onChange={() => {}}
      />,
    );
    expect(await screen.findByTestId('monaco-editor')).toHaveAttribute(
      'data-readonly',
      readOnly,
    );
  });

  describe('"Compare to last version" diff toggle', () => {
    it('starts in the plain editor, with the toggle off', async () => {
      render(
        <ModelFileEditor
          initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 1;' }]}
          onChange={() => {}}
        />,
      );
      expect(await screen.findByTestId('monaco-editor')).toBeInTheDocument();
      expect(
        screen.queryByTestId('monaco-diff-editor'),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /compare to last version/i }),
      ).toHaveAttribute('aria-pressed', 'false');
    });

    it('switches to a diff view (original vs. current content) on click, and back on a second click', async () => {
      render(
        <ModelFileEditor
          initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 1;' }]}
          onChange={() => {}}
        />,
      );
      const editor = await screen.findByTestId('monaco-editor');
      await user.type(editor, ' extra');
      const toggle = screen.getByRole('button', {
        name: /compare to last version/i,
      });

      await user.click(toggle);

      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByTestId('monaco-editor')).not.toBeInTheDocument();
      expect(screen.getByTestId('diff-original')).toHaveTextContent('x = 1;');
      expect(screen.getByTestId('diff-modified')).toHaveValue('x = 1; extra');

      await user.click(toggle);

      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      expect(
        screen.queryByTestId('monaco-diff-editor'),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('monaco-editor')).toHaveValue('x = 1; extra');
    });

    it('still reports edits typed while the diff view is showing', async () => {
      const handleChange = vi.fn();
      render(
        <ModelFileEditor
          initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 1;' }]}
          onChange={handleChange}
        />,
      );
      await user.click(
        screen.getByRole('button', { name: /compare to last version/i }),
      );
      await user.type(screen.getByTestId('diff-modified'), '!');

      await waitFor(() => {
        const lastCall = handleChange.mock.calls.at(-1)[0];
        expect(lastCall.find((f) => f.name === 'a.gms').content).toBe(
          'x = 1;!',
        );
      });
    });

    it('moves the baseline forward once the parent reports a save, so the diff clears', async () => {
      const { save } = renderWithSave({
        initialFiles: [{ name: 'a.gms', kind: 'text', content: 'x = 1;' }],
      });
      const editor = await screen.findByTestId('monaco-editor');
      await user.type(editor, ' extra');
      save();

      await user.click(
        screen.getByRole('button', { name: /compare to last version/i }),
      );
      const original = screen.getByTestId('diff-original');
      const modified = screen.getByTestId('diff-modified');
      expect(original).toHaveTextContent(modified.value);
    });

    it("carries a file's diff baseline over when it is renamed, rather than resetting it", async () => {
      render(
        <ModelFileEditor
          initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 1;' }]}
          onChange={() => {}}
        />,
      );
      const editor = await screen.findByTestId('monaco-editor');
      await user.type(editor, ' extra');

      const tab = screen.getByRole('tab', { name: /a\.gms/ });
      await user.dblClick(within(tab).getByText(/^a\.gms\*?$/));
      const renameBox = within(tab).getByRole('textbox');
      await user.clear(renameBox);
      await user.type(renameBox, 'b.gms{Enter}');

      await user.click(
        screen.getByRole('button', { name: /compare to last version/i }),
      );
      expect(screen.getByTestId('diff-original')).toHaveTextContent('x = 1;');
      expect(screen.getByTestId('diff-modified')).toHaveValue('x = 1; extra');
    });
  });

  describe('dirty state', () => {
    it('reports dirty via onDirtyChange after an edit, and clean again once the parent reports a save', async () => {
      const onDirtyChange = vi.fn();
      const { save } = renderWithSave({
        // Same array across renders: a save doesn't change initialFiles.
        initialFiles: [{ name: 'a.gms', kind: 'text', content: 'x = 1;' }],
        onDirtyChange,
      });
      expect(onDirtyChange).toHaveBeenLastCalledWith(false);

      const editor = await screen.findByTestId('monaco-editor');
      await user.type(editor, ' extra');
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

      save();
      await waitFor(() =>
        expect(onDirtyChange).toHaveBeenLastCalledWith(false),
      );
    });

    it('still counts as saved after only switching tabs during the upload', async () => {
      const onDirtyChange = vi.fn();
      const { save, latestFiles } = renderWithSave({
        initialFiles: [
          { name: 'a.gms', kind: 'text', content: 'x = 1;' },
          { name: 'b.gms', kind: 'text', content: '' },
        ],
        onDirtyChange,
      });
      await user.type(await screen.findByTestId('monaco-editor'), ' a');
      const uploaded = latestFiles();
      // Stores a.gms's view state, so the files array changes.
      await user.click(screen.getByTestId('tab-title-b.gms'));
      expect(latestFiles()).not.toBe(uploaded);

      save(uploaded);
      expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    });

    it('compares to the saved files it mounts with', async () => {
      render(
        <ModelFileEditor
          initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 1;' }]}
          savedFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 0;' }]}
          onChange={() => {}}
        />,
      );
      expect(screen.getByRole('tab', { name: /a\.gms/ })).toHaveClass(
        'modified',
      );
      await user.click(
        screen.getByRole('button', { name: /compare to last version/i }),
      );
      expect(screen.getByTestId('diff-original')).toHaveTextContent('x = 0;');
    });

    it('keeps edits made while a save uploaded as unsaved', async () => {
      const onDirtyChange = vi.fn();
      const { save, latestFiles } = renderWithSave({
        initialFiles: [{ name: 'a.gms', kind: 'text', content: 'x = 1;' }],
        onDirtyChange,
      });
      const editor = await screen.findByTestId('monaco-editor');
      await user.type(editor, ' a');
      const uploaded = latestFiles();
      await user.type(editor, ' b');

      save(uploaded);
      expect(onDirtyChange).toHaveBeenLastCalledWith(true);
      const tab = screen.getByRole('tab', { name: /a\.gms/ });
      expect(tab).toHaveClass('modified');
      await user.click(
        screen.getByRole('button', { name: /compare to last version/i }),
      );
      expect(screen.getByTestId('diff-original')).toHaveTextContent('x = 1; a');
    });

    it('only turns dirty when merged job results change an included file', async () => {
      const props = { onChange: () => {}, onDirtyChange: vi.fn() };
      const gms = (content) => ({ name: 'a.gms', kind: 'text', content });
      const lst = { name: 'a.lst', kind: 'text', content: '', excluded: true };
      const { rerender } = render(
        <ModelFileEditor initialFiles={[gms('x = 1;')]} {...props} />,
      );

      rerender(
        <ModelFileEditor initialFiles={[gms('x = 1;'), lst]} {...props} />,
      );
      await screen.findByRole('tab', { name: /a\.lst/ });
      expect(props.onDirtyChange).toHaveBeenLastCalledWith(false);

      rerender(
        <ModelFileEditor initialFiles={[gms('x = 2;'), lst]} {...props} />,
      );
      await waitFor(() =>
        expect(props.onDirtyChange).toHaveBeenLastCalledWith(true),
      );
    });

    it('reports dirty immediately via onDirtyChange when mounted with initialDirty, before any edit happens', () => {
      const onDirtyChange = vi.fn();
      render(
        <ModelFileEditor
          initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 1;' }]}
          onChange={() => {}}
          onDirtyChange={onDirtyChange}
          initialDirty={true}
        />,
      );

      expect(onDirtyChange).toHaveBeenCalledWith(true);
    });

    it('defaults to not dirty when initialDirty is omitted', () => {
      const onDirtyChange = vi.fn();
      render(
        <ModelFileEditor
          initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 1;' }]}
          onChange={() => {}}
          onDirtyChange={onDirtyChange}
        />,
      );

      expect(onDirtyChange).toHaveBeenCalledWith(false);
    });
  });

  describe('modified-tab indicator', () => {
    it("marks a tab italic with a trailing '*' once its content changes, clearing again once saved", async () => {
      const { save } = renderWithSave({
        initialFiles: [{ name: 'a.gms', kind: 'text', content: 'x = 1;' }],
      });
      const tab = screen.getByRole('tab', { name: /a\.gms/ });
      expect(tab).not.toHaveClass('modified');
      expect(
        within(tab).getByText('a.gms', { exact: true }),
      ).toBeInTheDocument();

      const editor = await screen.findByTestId('monaco-editor');
      await user.type(editor, ' extra');

      expect(tab).toHaveClass('modified');
      expect(within(tab).getByText('a.gms*')).toBeInTheDocument();

      save();

      expect(tab).not.toHaveClass('modified');
      expect(
        within(tab).getByText('a.gms', { exact: true }),
      ).toBeInTheDocument();
    });

    it('does not mark a brand new tab as modified just for being unsaved - only once its own content is actually edited', async () => {
      const { container } = render(
        <ModelFileEditor
          initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
          onChange={() => {}}
        />,
      );
      const sidebar = container.querySelector('.model-file-editor-sidebar');
      await user.dblClick(sidebar);
      const newTab = await screen.findByRole('tab', {
        name: /untitled-1\.gms/,
      });
      // Leaves rename mode (started automatically on creation) without
      // changing the name, so the tab shows its plain name span again.
      await user.keyboard('{Escape}');

      expect(newTab).not.toHaveClass('modified');
      expect(
        within(newTab).getByText('untitled-1.gms', { exact: true }),
      ).toBeInTheDocument();
    });

    it("marks a whole group's header italic with a trailing '*' when any file inside it is modified, even while it's collapsed, and leaves an unrelated group alone", async () => {
      render(
        <ModelFileEditor
          initialFiles={[
            { name: 'a/one.gms', kind: 'text', content: 'x = 1;' },
            { name: 'a/two.gms', kind: 'text', content: '' },
            { name: 'b/three.gms', kind: 'text', content: '' },
          ]}
          onChange={() => {}}
          initialActiveName="a/one.gms"
        />,
      );
      const groupA = screen.getByTestId('group-header-a');
      const groupB = screen.getByTestId('group-header-b');
      expect(groupA).not.toHaveClass('modified');

      const editor = await screen.findByTestId('monaco-editor');
      await user.type(editor, ' extra');

      expect(groupA).toHaveClass('modified');
      expect(within(groupA).getByText('a*')).toBeInTheDocument();
      expect(groupB).not.toHaveClass('modified');

      // Still shown even collapsed - the point is to surface a change
      // hidden inside a folder the user isn't currently looking at.
      await user.click(groupA);
      expect(groupA).toHaveClass('collapsed');
      expect(groupA).toHaveClass('modified');
    });
  });

  it('shows a huge file as read-only plain text instead of loading it into Monaco', async () => {
    const hugeContent = 'x'.repeat(3_000_001);
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'main.lst', kind: 'text', content: hugeContent },
        ]}
        onChange={() => {}}
      />,
    );
    expect(
      await screen.findByText(/too large to edit here/i),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('monaco-editor')).not.toBeInTheDocument();
  });

  it('opens on the tab named by initialActiveName and reports tab switches via onActiveNameChange', async () => {
    const onActiveNameChange = vi.fn();
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
        initialActiveName="b.gms"
        onActiveNameChange={onActiveNameChange}
      />,
    );

    expect(screen.getByRole('tab', { name: /b\.gms/ })).toHaveClass('active');
    expect(onActiveNameChange).toHaveBeenCalledWith('b.gms');

    await user.click(screen.getByRole('tab', { name: /a\.gms/ }));
    expect(onActiveNameChange).toHaveBeenLastCalledWith('a.gms');
  });

  it('falls back to the first tab when initialActiveName names a file that no longer exists', async () => {
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={() => {}}
        initialActiveName="deleted.gms"
      />,
    );

    expect(screen.getByRole('tab', { name: /a\.gms/ })).toHaveClass('active');
  });

  it("restores a text file's cursor position (Monaco viewState) after switching tabs away and back", async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: 'x = 1;\ny = 2;' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );

    const editorA = await screen.findByTestId('monaco-editor');
    editorA.selectionStart = 5;

    await user.click(screen.getByRole('tab', { name: /b\.gms/ }));
    await user.click(screen.getByRole('tab', { name: /a\.gms/ }));

    expect(await screen.findByTestId('monaco-editor')).toHaveAttribute(
      'data-restored-cursor',
      '5',
    );
  });

  it("re-selecting the already-active tab is a no-op - it must not dispose that tab's own Monaco model out from under itself", async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: 'x = 1;' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    await screen.findByTestId('monaco-editor');

    // Switching to a *different* tab is expected to dispose the one being
    // left - that's real, correct cleanup, not the bug.
    await user.click(screen.getByRole('tab', { name: /b\.gms/ }));
    expect(disposeModelLog).toEqual(['a.gms']);

    // But re-clicking the tab that's already active must leave its own
    // model alone - see switchActiveTab's no-op guard.
    await user.click(screen.getByRole('tab', { name: /b\.gms/ }));
    expect(disposeModelLog).toEqual(['a.gms']);
    expect(screen.getByTestId('monaco-editor')).toBeInTheDocument();
  });

  it("focuses the active tab's editor as soon as the page loads, ready to type", async () => {
    render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: 'x = 1;' }]}
        onChange={() => {}}
      />,
    );

    expect(await screen.findByTestId('monaco-editor')).toHaveFocus();
  });

  it('moves focus to the editor when switching tabs', async () => {
    render(
      <ModelFileEditor
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
        onChange={() => {}}
      />,
    );
    await screen.findByTestId('monaco-editor');
    screen.getByRole('tab', { name: /a\.gms/ }).focus();

    await user.click(screen.getByRole('tab', { name: /b\.gms/ }));

    expect(await screen.findByTestId('monaco-editor')).toHaveFocus();
  });

  it('does not steal focus from the rename box of a tab just created via double-click', async () => {
    const { container } = render(
      <ModelFileEditor
        initialFiles={[{ name: 'a.gms', kind: 'text', content: '' }]}
        onChange={() => {}}
      />,
    );
    const sidebar = container.querySelector('.model-file-editor-sidebar');
    await user.dblClick(sidebar);

    expect(await screen.findByDisplayValue('untitled-1.gms')).toHaveFocus();
  });

  it("keeps a tab's content after switching away and back, once the parent has echoed edits back down as initialFiles", async () => {
    render(
      <ControlledWrapper
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: '' },
        ]}
      />,
    );

    await user.click(screen.getByRole('tab', { name: /b\.gms/ }));
    await user.type(screen.getByTestId('monaco-editor'), 'hello');
    await waitFor(() =>
      expect(screen.getByTestId('monaco-editor')).toHaveValue('hello'),
    );

    await user.click(screen.getByRole('tab', { name: /a\.gms/ }));
    await user.click(screen.getByRole('tab', { name: /b\.gms/ }));

    expect(await screen.findByTestId('monaco-editor')).toHaveValue('hello');
  });

  it("does not resurrect a closed tab's content (or loop forever) when a new tab is renamed back to that same name", async () => {
    render(
      <ControlledWrapper
        initialFiles={[
          { name: 'a.gms', kind: 'text', content: '' },
          { name: 'b.gms', kind: 'text', content: 'old content' },
        ]}
      />,
    );

    await user.click(screen.getByLabelText('Remove b.gms'));
    await user.click(
      await screen.findByRole('button', { name: 'Remove File' }),
    );
    expect(
      screen.queryByRole('tab', { name: /b\.gms/ }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Please Confirm')).not.toBeInTheDocument(),
    );

    const sidebar = document.querySelector('.model-file-editor-sidebar');
    fireEvent.doubleClick(sidebar);
    const renameInput = await screen.findByDisplayValue(/untitled-\d+\.gms/);
    await user.clear(renameInput);
    await user.type(renameInput, 'b.gms{Enter}');

    const newTab = await screen.findByRole('tab', { name: /^b\.gms/ });
    expect(newTab).toHaveClass('active');
    expect(screen.getByTestId('monaco-editor')).toHaveValue('');
  });
});
