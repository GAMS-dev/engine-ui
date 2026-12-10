import {
  render,
  screen,
  waitFor,
  within,
  fireEvent,
  act,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import userEvent from '@testing-library/user-event';
import selectEvent from 'react-select-event';
import JSZip from 'jszip';
import { AllProvidersWrapperDefault } from './utils/testUtils';

import ModelFileEditorPage from '../components/ModelFileEditorPage';
import AlertContext from '../contexts/AlertContext';
import {
  draftScope,
  listDrafts,
  loadDraft,
  saveDraft,
  saveModelState,
  loadModelState,
} from '../util/modelDrafts';
import * as modelDraftBlobs from '../util/modelDraftBlobs';
import { MAX_ENV_VARS } from '../util/envVars';
import axios from 'axios';

vi.mock('axios');

// Longer than the auto-save debounce.
const waitPastAutoSave = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, 800)));

// ModelFileEditor is covered by its own tests.
vi.mock('../components/ModelFileEditor', () => ({
  __esModule: true,
  default: ({
    initialFiles,
    onChange,
    initialActiveName,
    onActiveNameChange,
    onDirtyChange,
    onMinWidthChange,
    gdxSettings,
    onGdxSettingsChange,
    savedFiles,
  }) => (
    <div>
      <span data-testid="saved-files">
        {savedFiles?.map((f) => `${f.name}: ${f.content}`).join(', ')}
      </span>
      <ul>
        {initialFiles.map((f) => (
          <li
            key={f.name}
            data-active={f.name === initialActiveName}
            data-excluded={f.excluded ?? false}
          >
            {f.name}
            <button
              onClick={() =>
                onChange(
                  initialFiles.map((file) =>
                    file.name === f.name
                      ? { ...file, excluded: !file.excluded }
                      : file,
                  ),
                )
              }
            >
              toggle-exclude-{f.name}
            </button>
          </li>
        ))}
      </ul>
      <button
        onClick={() =>
          onChange([
            ...initialFiles,
            { name: 'model.gms', kind: 'text', content: 'x = 1;' },
          ])
        }
      >
        insert-model-gms-file
      </button>
      <button onClick={() => onActiveNameChange?.('main.gms')}>
        switch-to-main-gms
      </button>
      <button
        onClick={() =>
          onChange(
            initialFiles.map((f, i) => (i === 0 ? { ...f, content: 'y' } : f)),
          )
        }
      >
        edit-first-file
      </button>
      <button onClick={() => onDirtyChange?.(true)}>mark-dirty</button>
      <button onClick={() => onDirtyChange?.(false)}>mark-clean</button>
      <button onClick={() => onMinWidthChange?.(600)}>
        report-min-width-600
      </button>
      <span data-testid="gdx-digits">{gdxSettings?.significantDigits}</span>
      <button onClick={() => onGdxSettingsChange?.({ significantDigits: 5 })}>
        report-gdx-digits-5
      </button>
    </div>
  ),
}));

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useParams: vi.fn(),
    useNavigate: vi.fn(),
  };
});

import { Link, useParams, useNavigate } from 'react-router';

// Also answers the model's metadata request, without which a registered
// model can't be run; these models run main.gms.
const withModelMeta =
  (impl) =>
  (url, ...rest) =>
    url === 'testserver/namespaces/global'
      ? Promise.resolve({ data: [{ run: 'main.gms' }] })
      : impl(url, ...rest);

const defaultWrapper = (options = {}) => {
  const Wrapper = ({ children }) => (
    <AllProvidersWrapperDefault options={{ in_kubernetes: false, ...options }}>
      {children}
    </AllProvidersWrapperDefault>
  );
  return Wrapper;
};

const openMoreActions = (user) =>
  user.click(screen.getByRole('button', { name: /more actions/i }));

// The server and user renderWithProviders logs in as by default.
const scope = (namespace) => draftScope('testserver', 'admin', namespace);
describe('ModelFileEditorPage', () => {
  let user;

  let navigateSpy;

  beforeEach(() => {
    user = userEvent.setup();
    axios.get.mockRejectedValue(new Error('not found'));
    localStorage.clear();
    navigateSpy = vi.fn();
    vi.mocked(useNavigate).mockReturnValue(navigateSpy);
  });

  it('loads and unzips the existing model files on mount', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/models/transport'
        ? Promise.resolve({ data: zipBlob })
        : Promise.reject(new Error('not found')),
    );

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });

    expect(await screen.findByText('main.gms')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save Model' }),
    ).toBeInTheDocument();
  });

  describe('title block', () => {
    it("shows a registered model's name prefixed with its namespace, read-only and not italicized, with no 'Editing model:' label", async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('main.gms', 'x = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) =>
        url === 'testserver/namespaces/global/models/transport'
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      );

      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });

      const title = await screen.findByText('global/transport');
      expect(title.tagName).toBe('H5');
      expect(title).not.toHaveClass('fst-italic');
      expect(
        screen.queryByPlaceholderText('Project name'),
      ).not.toBeInTheDocument();
    });

    it("shows an unsaved draft's name prefixed with a read-only namespace, the whole block italicized, with only the name itself editable", async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: undefined,
      });

      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });

      const input = await screen.findByPlaceholderText('Project name');
      expect(input).toHaveValue('New Model');
      const titleBlock = screen.getByText('global/').closest('div');
      expect(titleBlock).toHaveClass('fst-italic');
      expect(titleBlock).toContainElement(input);
    });

    it("shows an asterisk after a registered model's name once it has unsaved changes, and clears it again once saved", async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('main.gms', 'x = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) =>
        url === 'testserver/namespaces/global/models/transport'
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      );
      axios.patch.mockResolvedValue({ data: {} });

      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await screen.findByText('main.gms');
      expect(screen.queryByText('global/transport*')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'mark-dirty' }));
      expect(await screen.findByText('global/transport*')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Save Model' }));
      await waitFor(() => expect(axios.patch).toHaveBeenCalled());
      await user.click(screen.getByRole('button', { name: 'mark-clean' }));

      await waitFor(() =>
        expect(screen.queryByText('global/transport*')).not.toBeInTheDocument(),
      );
      expect(screen.getByText('global/transport')).toBeInTheDocument();

      // The local copy is kept, but no longer flagged dirty.
      await waitFor(async () => {
        const state = await loadModelState(scope('global'), 'transport');
        expect(state?.dirty).toBe(false);
      });
    });

    it('never shows an asterisk for an unsaved draft, even with changes - the italics already mark it as provisional', async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: undefined,
      });

      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await screen.findByPlaceholderText('Project name');
      const titleBlock = screen.getByText('global/').closest('div');

      await user.click(screen.getByRole('button', { name: 'mark-dirty' }));

      expect(titleBlock).toHaveTextContent('global/');
      expect(titleBlock.textContent).not.toContain('*');
    });
  });

  it('starts empty for a new model without fetching any archive', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });

    await waitFor(() =>
      expect(screen.getByPlaceholderText('Project name')).toHaveValue(
        'New Model',
      ),
    );
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(axios.get).toHaveBeenCalledWith(
      'testserver/namespaces/global/user-groups',
    );
  });

  it('shows an alert but starts empty when the existing archive fails to load', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const setAlertMsg = vi.fn();

    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper() },
    );

    await waitFor(() =>
      expect(setAlertMsg).toHaveBeenCalledWith(
        expect.stringContaining("Couldn't load"),
      ),
    );
    expect(
      screen.getByRole('button', { name: 'Save Model' }),
    ).toBeInTheDocument();
  });

  it("doesn't store the empty editor of a model that failed to load, until it's edited", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByRole('button', { name: 'Save Model' });

    await waitPastAutoSave();
    expect(await loadModelState(scope('global'), 'transport')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'mark-dirty' }));
    await waitFor(async () =>
      expect((await loadModelState(scope('global'), 'transport'))?.dirty).toBe(
        true,
      ),
    );
  });

  it('saves files back to the model via PATCH', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/models/transport'
        ? Promise.resolve({ data: zipBlob })
        : Promise.reject(new Error('not found')),
    );
    axios.patch.mockResolvedValue({ data: {} });
    const setAlertMsg = vi.fn();

    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper() },
    );
    await screen.findByText('main.gms');

    await user.click(screen.getByRole('button', { name: 'Save Model' }));

    await waitFor(() => expect(axios.patch).toHaveBeenCalled());
    const [url, formData] = axios.patch.mock.calls[0];
    expect(url).toBe('testserver/namespaces/global/models/transport');
    expect(formData.get('data')).toBeInstanceOf(Blob);
    expect(setAlertMsg).toHaveBeenCalledWith(
      "success:Model files saved - its settings couldn't be loaded, so they weren't changed.",
    );
  });

  it('registers a new model from the editor via Save as New Model', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    axios.post.mockResolvedValue({ data: {} });
    const setAlertMsg = vi.fn();

    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper() },
    );
    await waitFor(() =>
      expect(screen.getByPlaceholderText('Project name')).toHaveValue(
        'New Model',
      ),
    );

    await user.click(
      screen.getByRole('button', { name: /insert-model-gms-file/i }),
    );
    await user.clear(screen.getByPlaceholderText('Project name'));
    await user.type(screen.getByPlaceholderText('Project name'), 'mymodel');
    await user.click(screen.getByRole('button', { name: 'Save as New Model' }));

    await waitFor(() => expect(axios.post).toHaveBeenCalled());
    const [url, formData] = axios.post.mock.calls[0];
    expect(url).toBe('testserver/namespaces/global/models/mymodel');
    expect(formData.get('data')).toBeInstanceOf(Blob);
    expect(setAlertMsg).toHaveBeenCalledWith(
      'success:Model successfully added.',
    );
    expect(navigateSpy).toHaveBeenCalledWith('/models/global/mymodel/editor', {
      replace: true,
    });
    expect(await screen.findByText('global/mymodel')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save Model' }),
    ).toBeInTheDocument();
  });

  describe('once another model was opened while saving', () => {
    let finishUpload;
    const openOther = async (rerender) => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'other',
      });
      rerender(<ModelFileEditorPage />);
      await waitFor(() =>
        expect(axios.get).toHaveBeenCalledWith(
          'testserver/namespaces/global/models/other',
          expect.anything(),
        ),
      );
      await act(async () => finishUpload({ data: {} }));
    };

    beforeEach(async () => {
      const zip = new JSZip();
      zip.file('main.gms', 'x = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) =>
        url.startsWith('testserver/namespaces/global/models/')
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      );
      const upload = () => new Promise((resolve) => (finishUpload = resolve));
      axios.patch.mockImplementation(upload);
      axios.post.mockImplementation(upload);
    });

    it("doesn't take the saved files as that model's", async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const { rerender } = render(<ModelFileEditorPage />, {
        wrapper: defaultWrapper(),
      });
      await screen.findByText('main.gms');
      await user.click(screen.getByRole('button', { name: 'Save Model' }));
      await waitFor(() => expect(axios.patch).toHaveBeenCalled());

      await openOther(rerender);

      expect(await screen.findByTestId('saved-files')).toBeEmptyDOMElement();
    });

    it("removes the saved draft, but doesn't open the new model", async () => {
      await saveDraft(scope('global'), 'd1', {
        name: 'mymodel',
        files: [{ name: 'mymodel.gms', kind: 'text', content: 'x = 1;' }],
      });
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: undefined,
        draftId: 'd1',
      });
      const { rerender } = render(<ModelFileEditorPage />, {
        wrapper: defaultWrapper(),
      });
      await screen.findByText('mymodel.gms');
      await user.click(
        screen.getByRole('button', { name: 'Save as New Model' }),
      );
      await waitFor(() => expect(axios.post).toHaveBeenCalled());

      await openOther(rerender);

      await waitFor(async () =>
        expect(await loadDraft(scope('global'), 'd1')).toBeNull(),
      );
      expect(navigateSpy).not.toHaveBeenCalledWith(
        '/models/global/mymodel/editor',
        expect.anything(),
      );
      expect(screen.getByText('global/other')).toBeInTheDocument();
    });

    it("doesn't leave a draft auto-saved while uploading", async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: undefined,
      });
      const { rerender } = render(<ModelFileEditorPage />, {
        wrapper: defaultWrapper(),
      });
      await user.click(
        await screen.findByRole('button', { name: 'insert-model-gms-file' }),
      );
      await user.click(
        screen.getByRole('button', { name: 'Save as New Model' }),
      );
      await waitFor(() => expect(axios.post).toHaveBeenCalled());
      // Past the draft auto-save's debounce.
      await new Promise((r) => setTimeout(r, 700));

      await openOther(rerender);

      expect(listDrafts(scope('global'))).toHaveLength(0);
    });
  });

  it('downloads every open file as a zip, regardless of the excluded flag', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/models/transport'
        ? Promise.resolve({ data: zipBlob })
        : Promise.reject(new Error('not found')),
    );
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');

    // Adds a second (excluded) file - Download should still include it,
    // unlike Run/Save.
    await user.click(
      screen.getByRole('button', { name: /insert-model-gms-file/i }),
    );

    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-url');
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    await openMoreActions(user);
    await user.click(screen.getByRole('button', { name: /Download/i }));

    await waitFor(() => expect(createObjectURLSpy).toHaveBeenCalled());
    const downloadedBlob = createObjectURLSpy.mock.calls[0][0];
    expect(downloadedBlob).toBeInstanceOf(Blob);
    const downloadedZip = await JSZip.loadAsync(downloadedBlob);
    expect(Object.keys(downloadedZip.files).sort()).toEqual([
      'main.gms',
      'model.gms',
    ]);
    expect(clickSpy).toHaveBeenCalled();

    createObjectURLSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('skips files whose content is not available in this browser when downloading', async () => {
    await saveModelState(scope('global'), 'transport', {
      files: [
        { name: 'main.gms', kind: 'text', content: 'x = 1;' },
        { name: 'data.gdx', kind: 'gdx', size: 2048, omitted: true },
      ],
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const setAlertMsg = vi.fn();
    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-url');
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper() },
    );
    await screen.findByText('data.gdx');
    await openMoreActions(user);
    await user.click(screen.getByRole('button', { name: /Download/i }));

    await waitFor(() => expect(createObjectURLSpy).toHaveBeenCalled());
    const downloadedZip = await JSZip.loadAsync(
      createObjectURLSpy.mock.calls[0][0],
    );
    expect(Object.keys(downloadedZip.files)).toEqual(['main.gms']);
    expect(setAlertMsg).toHaveBeenCalledWith(
      expect.stringContaining('skipped 1 file(s)'),
    );
    createObjectURLSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('runs the model via v2/jobs, streams the log, and merges results as new tabs when it finishes', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const resultZip = new JSZip();
    resultZip.file('main.lst', 'listing output');
    const resultBlob = await resultZip.generateAsync({ type: 'blob' });

    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/tok-1') {
          return Promise.resolve({
            data: { status: 10, process_status: 0, result_exists: true },
          });
        }
        if (url === 'testserver/jobs/tok-1/result') {
          return Promise.resolve({ data: resultBlob });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockResolvedValue({ data: { message: 'solved.\n' } });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
    const setAlertMsg = vi.fn();

    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper({ use_brokerv2: true }) },
    );
    await screen.findByText('main.gms');

    await user.click(screen.getByRole('button', { name: /Run/i }));

    await waitFor(() =>
      expect(axios.post).toHaveBeenCalledWith(
        'testserver/v2/jobs/',
        expect.any(FormData),
        expect.anything(),
      ),
    );
    const postForm = axios.post.mock.calls[0][1];
    expect(postForm.get('namespace')).toBe('global');
    expect(postForm.get('model')).toBe('transport');
    expect(postForm.get('run')).toBeNull();
    expect(postForm.get('model_data')).toBeNull();

    expect(await screen.findByText('main.lst')).toBeInTheDocument();
    expect(
      screen.getByText((content) => content.includes('solved.')),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(setAlertMsg).toHaveBeenCalledWith(
        'success:Job finished - results added to the editor.',
      ),
    );
  });

  it("cancels a finished run's results download when leaving the editor", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url, config) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/tok-1') {
          return Promise.resolve({
            data: { status: 10, process_status: 0, result_exists: true },
          });
        }
        return url === 'testserver/jobs/tok-1/result'
          ? new Promise((resolve, reject) =>
              config.signal.addEventListener('abort', () =>
                reject(new Error('canceled')),
              ),
            )
          : Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockResolvedValue({ data: {} });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
    const setAlertMsg = vi.fn();
    const { unmount } = render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper({ use_brokerv2: true }) },
    );
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /Run/i }));
    const resultRequest = () =>
      axios.get.mock.calls.find(([url]) => url.endsWith('/tok-1/result'));
    await waitFor(() => expect(resultRequest()).toBeDefined());
    const { signal } = resultRequest()[1];
    expect(signal.aborted).toBe(false);

    unmount();

    expect(signal.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve));
    expect(setAlertMsg).not.toHaveBeenCalledWith(
      expect.stringContaining('could not be loaded'),
    );
  });

  it('merges changed results into included files, and leaves unchanged ones as they are', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('transport.gms', 'x = 1;');
    zip.file('data.gdx', new Uint8Array([0xff, 1]));
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const resultZip = new JSZip();
    resultZip.file('transport.gms', 'x = 2;');
    resultZip.file('data.gdx', new Uint8Array([0xff, 1]));
    const resultBlob = await resultZip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/tok-1') {
          return Promise.resolve({
            data: { status: 10, process_status: 0, result_exists: true },
          });
        }
        if (url === 'testserver/jobs/tok-1/result') {
          return Promise.resolve({ data: resultBlob });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockResolvedValue({ data: {} });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
    const putBlob = vi.spyOn(modelDraftBlobs, 'putBlob');
    const setAlertMsg = vi.fn();

    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper({ use_brokerv2: true }) },
    );
    await screen.findByText('data.gdx');
    await waitPastAutoSave();
    await user.click(screen.getByRole('button', { name: /Run/i }));

    await waitFor(async () => {
      const { files } = await loadModelState(scope('global'), 'transport');
      expect(files.find((f) => f.name === 'transport.gms').content).toBe(
        'x = 2;',
      );
    });
    expect(screen.getByText('transport.gms')).toHaveAttribute(
      'data-excluded',
      'false',
    );
    // The unchanged gdx keeps its stored bytes instead of being rewritten.
    expect(putBlob).toHaveBeenCalledTimes(1);
    expect(setAlertMsg).toHaveBeenCalledWith(
      "success:Job finished - results added to the editor. Overwritten by the job's results: transport.gms.",
    );
    putBlob.mockRestore();
  });

  it("drops a job's late output once another model is open", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url.startsWith('testserver/namespaces/global/models/')) {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/tok-1') {
          return Promise.resolve({
            data: { status: 10, process_status: 0, result_exists: false },
          });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    // Log requests stay pending until after the navigation.
    const pendingLogs = [];
    axios.delete.mockImplementation(
      () => new Promise((resolve) => pendingLogs.push(resolve)),
    );
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
    const setAlertMsg = vi.fn();
    const { rerender } = render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper() },
    );
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /Run/i }));
    await waitFor(() => expect(pendingLogs.length).toBeGreaterThan(1));

    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'other',
    });
    rerender(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
    );
    await screen.findByText('main.gms');
    await act(async () =>
      pendingLogs.forEach((resolve) => resolve({ data: { message: 'late' } })),
    );

    expect(screen.queryByText(/late/)).not.toBeInTheDocument();
    expect(screen.queryByText('Job Log')).not.toBeInTheDocument();
    expect(setAlertMsg).not.toHaveBeenCalledWith('success:Job finished.');
  });

  it('drops a run posted just before another model was opened', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) =>
        url.startsWith('testserver/namespaces/global/models/')
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      ),
    );
    let resolvePost;
    axios.post.mockImplementation(
      () => new Promise((resolve) => (resolvePost = resolve)),
    );
    const { rerender } = render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper(),
    });
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /Run/i }));
    await waitFor(() => expect(resolvePost).toBeDefined());

    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'other',
    });
    rerender(<ModelFileEditorPage />);
    await waitFor(() =>
      expect(axios.get).toHaveBeenCalledWith(
        'testserver/namespaces/global/models/other',
        expect.anything(),
      ),
    );
    await act(async () => resolvePost({ data: { token: 'tok-1' } }));

    expect(screen.queryByText('Job Log')).not.toBeInTheDocument();
    expect(axios.get).not.toHaveBeenCalledWith(
      'testserver/jobs/tok-1',
      expect.anything(),
    );
  });

  const renderWithRunningJob = async ({ status }) => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/tok-1') {
          return Promise.resolve({
            data: { status, process_status: null, result_exists: false },
          });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockResolvedValue({ data: { message: '' } });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /Run/i }));
  };

  it('replaces the Run button with an Interrupt/Hard Kill split button while the job is running', async () => {
    await renderWithRunningJob({ status: 1 }); // Running

    const interruptButton = await screen.findByRole('button', {
      name: /Interrupt/i,
    });
    expect(
      screen.queryByRole('button', { name: /Run/i }),
    ).not.toBeInTheDocument();

    await user.click(interruptButton);

    await waitFor(() =>
      expect(axios.delete).toHaveBeenCalledWith(
        'testserver/jobs/tok-1?hard_kill=false',
      ),
    );
  });

  it("sends a hard kill via the split button's dropdown option", async () => {
    await renderWithRunningJob({ status: 1 }); // Running

    await screen.findByRole('button', { name: /Interrupt/i });
    await user.click(screen.getByRole('button', { name: 'More stop options' }));
    await user.click(screen.getByText('Hard Kill'));

    await waitFor(() =>
      expect(axios.delete).toHaveBeenCalledWith(
        'testserver/jobs/tok-1?hard_kill=true',
      ),
    );
  });

  it('offers only Hard Kill, with no dropdown, once the job is already cancelling', async () => {
    await renderWithRunningJob({ status: -2 }); // Cancelling

    const hardKillButton = await screen.findByRole('button', {
      name: /Hard Kill/i,
    });
    expect(
      screen.queryByRole('button', { name: /Interrupt/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'More stop options' }),
    ).not.toBeInTheDocument();

    await user.click(hardKillButton);

    await waitFor(() =>
      expect(axios.delete).toHaveBeenCalledWith(
        'testserver/jobs/tok-1?hard_kill=true',
      ),
    );
  });

  it('resizes the job log panel by dragging its divider to the left', async () => {
    await renderWithRunningJob({ status: 1 }); // Running

    const panel = document.querySelector('.model-editor-log-panel');
    expect(panel).toHaveStyle({ width: '380px' });

    const divider = screen.getByRole('separator', {
      name: /resize job log panel/i,
    });

    fireEvent.mouseDown(divider, { clientX: 500 });
    fireEvent.mouseMove(document, { clientX: 400 });
    fireEvent.mouseUp(document);
    expect(panel).toHaveStyle({ width: '480px' });
  });

  it("reserves ModelFileEditor's reported minimum width when growing the log panel", async () => {
    const rectSpy = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ width: 900 });

    await renderWithRunningJob({ status: 1 }); // Running
    await user.click(screen.getByText('report-min-width-600'));

    const panel = document.querySelector('.model-editor-log-panel');
    const divider = screen.getByRole('separator', {
      name: /resize job log panel/i,
    });

    // 900 - 600 - 9 (divider).
    fireEvent.mouseDown(divider, { clientX: 1000 });
    fireEvent.mouseMove(document, { clientX: 0 });
    fireEvent.mouseUp(document);
    expect(panel).toHaveStyle({ width: '291px' });

    rectSpy.mockRestore();
  });

  it('falls back to the job status when unread-logs is unavailable, and shows why there are no logs', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/status-codes') {
          return Promise.resolve({
            data: [{ status_code: 0, description: 'Queued' }],
          });
        }
        if (url === 'testserver/jobs/tok-1') {
          // Queued (0) - one of the statuses with nothing to fetch logs for.
          return Promise.resolve({
            data: { status: 0, process_status: null, result_exists: false },
          });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockImplementation((url) =>
      url.includes('/unread-logs')
        ? Promise.reject(new Error('not found'))
        : Promise.resolve({ data: {} }),
    );
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /Run/i }));

    expect(
      await screen.findByText('Job Queued - no logs available.'),
    ).toBeInTheDocument();
  });

  it('surfaces unread-logs failures during an active run instead of leaving the log silently stalled', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/status-codes') {
          return Promise.resolve({
            data: [{ status_code: 1, description: 'Running' }],
          });
        }
        if (url === 'testserver/jobs/tok-1') {
          // Running (1) is not one of NO_LOGS_STATUSES - logs are expected to
          // be available, so a fetch failure here is presumably transient.
          return Promise.resolve({
            data: { status: 1, process_status: null, result_exists: false },
          });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockImplementation((url) =>
      url.includes('/unread-logs')
        ? Promise.reject(new Error('not found'))
        : Promise.resolve({ data: {} }),
    );
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /Run/i }));

    expect(
      await screen.findByText(
        'Having trouble fetching new log output - still retrying…',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/no logs available/)).not.toBeInTheDocument();
  });

  it('treats a cancelled job (status -3) as finished, not stuck running forever', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/status-codes') {
          return Promise.resolve({
            data: [{ status_code: -3, description: 'Cancelled' }],
          });
        }
        if (url === 'testserver/jobs/tok-1') {
          return Promise.resolve({
            data: { status: -3, process_status: null, result_exists: false },
          });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockResolvedValue({ data: { message: '' } });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
    const setAlertMsg = vi.fn();

    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper() },
    );
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /Run/i }));

    await waitFor(() =>
      expect(setAlertMsg).toHaveBeenCalledWith('Job Cancelled.'),
    );
    expect(
      await screen.findByRole('button', { name: /Run/i }),
    ).toBeInTheDocument();
  });

  it('shows a clear "Queued" indicator, with a spinner and a reassurance note, while a job is still queued', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/status-codes') {
          return Promise.resolve({
            data: [{ status_code: 0, description: 'Queued' }],
          });
        }
        if (url === 'testserver/jobs/tok-1') {
          return Promise.resolve({
            data: { status: 0, process_status: null, result_exists: false },
          });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockResolvedValue({ data: { message: '' } });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /Run/i }));

    expect(await screen.findByText('Queued')).toBeInTheDocument();
    expect(screen.getByText(/This can take a few minutes/)).toBeInTheDocument();
  });

  it('does not show the "queued" reassurance note once the job starts running', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/status-codes') {
          return Promise.resolve({
            data: [{ status_code: 1, description: 'Running' }],
          });
        }
        if (url === 'testserver/jobs/tok-1') {
          return Promise.resolve({
            data: { status: 1, process_status: null, result_exists: false },
          });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockResolvedValue({ data: { message: '' } });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /Run/i }));

    expect(await screen.findByText('Running')).toBeInTheDocument();
    expect(
      screen.queryByText(/This can take a few minutes/),
    ).not.toBeInTheDocument();
  });

  it("excludes a job's own output files from a later Run/Save upload by default, but keeps the original source files", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const resultZip = new JSZip();
    resultZip.file('main.lst', 'listing output');
    const resultBlob = await resultZip.generateAsync({ type: 'blob' });

    axios.get.mockImplementation(
      withModelMeta((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/jobs/tok-1') {
          return Promise.resolve({
            data: { status: 10, process_status: 0, result_exists: true },
          });
        }
        if (url === 'testserver/jobs/tok-1/result') {
          return Promise.resolve({ data: resultBlob });
        }
        return Promise.reject(new Error('not found'));
      }),
    );
    axios.delete.mockResolvedValue({ data: { message: 'solved.\n' } });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
    axios.patch.mockResolvedValue({ data: {} });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByText('main.gms');

    await user.click(screen.getByRole('button', { name: /Run/i }));
    await screen.findByText('main.lst');

    // Merged in fresh from this job's own results - excluded by default.
    expect(screen.getByText('main.lst').closest('li')).toHaveAttribute(
      'data-excluded',
      'true',
    );
    // The original source file is untouched.
    expect(screen.getByText('main.gms').closest('li')).toHaveAttribute(
      'data-excluded',
      'false',
    );

    await user.click(screen.getByRole('button', { name: 'Save Model' }));
    await waitFor(() => expect(axios.patch).toHaveBeenCalled());
    const savedZip = await JSZip.loadAsync(
      axios.patch.mock.calls[0][1].get('data'),
    );
    expect(Object.keys(savedZip.files).sort()).toEqual(['main.gms']);
  });

  it('shows an error and does not merge results when the job post fails', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) =>
        url === 'testserver/namespaces/global/models/transport'
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      ),
    );
    axios.post.mockRejectedValue(new Error('boom'));

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByText('main.gms');

    await user.click(screen.getByRole('button', { name: /Run/i }));

    expect(
      await screen.findByText(/Problems posting job\. Error message: boom\./i),
    ).toBeInTheDocument();
  });

  it('Run appends gdx=<file>.gdx by default', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) =>
        url === 'testserver/namespaces/global/models/transport'
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      ),
    );
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
    axios.delete.mockResolvedValue({ data: {} });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByText('main.gms');

    await user.click(screen.getByRole('button', { name: /Run/i }));

    await waitFor(() => expect(axios.post).toHaveBeenCalled());
    const formData = axios.post.mock.calls[0][1];
    expect(formData.getAll('arguments')).toEqual(['gdx=main.gdx']);
  });

  it('passes a main file other than <model>.gms as run', async () => {
    await saveDraft(scope('global'), 'd1', {
      name: 'draft',
      files: [{ name: 'Main.GMS', kind: 'text', content: 'x = 1;' }],
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
      draftId: 'd1',
    });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByText('Main.GMS');
    await user.click(screen.getByRole('button', { name: /Run/i }));

    await waitFor(() => expect(axios.post).toHaveBeenCalled());
    const formData = axios.post.mock.calls[0][1];
    expect(formData.get('model')).toBe('Main');
    expect(formData.get('run')).toBe('Main.GMS');
    expect(formData.getAll('arguments')).toEqual(['gdx=Main.gdx']);
  });

  it('prefers a .gms over a .py file as the main file', async () => {
    await saveDraft(scope('global'), 'd1', {
      name: 'draft',
      files: [
        { name: 'helper.py', kind: 'text', content: 'print(1)' },
        { name: 'model.gms', kind: 'text', content: 'x = 1;' },
      ],
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
      draftId: 'd1',
    });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByText('helper.py');
    await user.click(screen.getByRole('button', { name: /^Run$/i }));

    await waitFor(() => expect(axios.post).toHaveBeenCalled());
    const formData = axios.post.mock.calls[0][1];
    expect(formData.get('model')).toBe('model');
    expect(formData.get('job_executable')).toBeNull();
  });

  it('runs a .py main file with python and without gdx=', async () => {
    await saveDraft(scope('global'), 'd1', {
      name: 'draft',
      files: [{ name: 'solve.py', kind: 'text', content: 'print(1)' }],
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
      draftId: 'd1',
    });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByText('solve.py');
    await user.click(screen.getByRole('button', { name: /^Run$/i }));

    await waitFor(() => expect(axios.post).toHaveBeenCalled());
    const formData = axios.post.mock.calls[0][1];
    expect(formData.get('model')).toBe('solve');
    expect(formData.get('run')).toBe('solve.py');
    expect(formData.get('job_executable')).toBe('python');
    expect(formData.getAll('arguments')).toEqual([]);
  });

  it.each([
    ['gams', 'solve.py', 'python', null],
    ['/opt/custom', 'solve.py', '/opt/custom', null],
    ['python', 'transport.gms', null, 'true'],
  ])(
    'saves the job executable stored as %s with main file %s as %s',
    async (stored, mainFile, saved, deleted) => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file(mainFile, 'x');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/namespaces/global') {
          return Promise.resolve({ data: [{ job_executable: stored }] });
        }
        return Promise.reject(new Error('not found'));
      });
      axios.patch.mockResolvedValue({ data: {} });

      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await screen.findByText(mainFile);
      await user.click(screen.getByRole('button', { name: 'Save Model' }));

      await waitFor(() => expect(axios.patch).toHaveBeenCalled());
      const formData = axios.patch.mock.calls[0][1];
      expect(formData.get('run')).toBe(
        mainFile === 'transport.gms' ? null : mainFile,
      );
      expect(formData.get('job_executable')).toBe(saved);
      expect(formData.get('delete_job_executable')).toBe(deleted);
    },
  );

  it("sends a draft's environment variables with its job", async () => {
    await saveDraft(scope('global'), 'd1', {
      name: 'draft',
      env: '{"A":"1"}',
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }],
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
      draftId: 'd1',
    });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /^Run$/i }));

    await waitFor(() => expect(axios.post).toHaveBeenCalled());
    expect(axios.post.mock.calls[0][1].get('env')).toBe('{"A":"1"}');
  });

  it.each([
    [{ A: '1' }, '{"A":"1"}', null],
    [undefined, null, 'true'],
  ])(
    "saves a model's environment variables %j back unchanged",
    async (env, saved, deleted) => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('transport.gms', 'x = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/namespaces/global') {
          return Promise.resolve({ data: [{ env }] });
        }
        return Promise.reject(new Error('not found'));
      });
      axios.patch.mockResolvedValue({ data: {} });

      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await screen.findByText('transport.gms');
      // Seeding the selector must not count as a change.
      await user.click(screen.getByRole('button', { name: /More actions/i }));
      await user.click(screen.getByText('Settings'));
      const closeButtons = screen.getAllByRole('button', { name: 'Close' });
      await user.click(closeButtons[closeButtons.length - 1]);
      expect(screen.queryByText(/transport\*/)).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Save Model' }));

      await waitFor(() => expect(axios.patch).toHaveBeenCalled());
      const formData = axios.patch.mock.calls[0][1];
      expect(formData.get('env')).toBe(saved);
      expect(formData.get('delete_env')).toBe(deleted);
    },
  );

  it('says so when environment variables with errors are left out', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    const setAlertMsg = vi.fn();
    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <ModelFileEditorPage />
      </AlertContext.Provider>,
      { wrapper: defaultWrapper() },
    );
    await openMoreActions(user);
    await user.click(screen.getByRole('button', { name: /Settings/i }));
    await user.click(
      screen.getByRole('button', { name: /Add environment variable/i }),
    );
    await user.type(
      screen.getByLabelText('Environment variable 1 name'),
      'A B',
    );
    const closeButtons = screen.getAllByRole('button', { name: 'Close' });
    await user.click(closeButtons[closeButtons.length - 1]);

    expect(setAlertMsg).toHaveBeenCalledWith(
      `Check the environment variables: rows with errors are left out, and at most ${MAX_ENV_VARS} are allowed.`,
    );
  });

  it('omits the gdx arg when the toggle is switched off, but keeps typed arguments', async () => {
    await saveDraft(scope('global'), 'd1', {
      name: 'draft',
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }],
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
      draftId: 'd1',
    });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByText('main.gms');

    await user.type(
      screen.getByPlaceholderText(/Command line arguments/),
      'lo=3 ,  --extra',
    );
    await user.click(screen.getByRole('button', { name: /More options/i }));
    await user.click(screen.getByLabelText('gdx'));
    await user.click(screen.getByRole('button', { name: /^Run$/i }));

    await waitFor(() => expect(axios.post).toHaveBeenCalled());
    const formData = axios.post.mock.calls[0][1];
    expect(formData.getAll('arguments')).toEqual(['lo=3', '--extra']);
  });

  it('offers an instance selector in the Run options dropdown when running in kubernetes, defaulting to the default instance', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation(
      withModelMeta((url) => {
        switch (url) {
          case 'testserver/namespaces/global/models/transport':
            return Promise.resolve({ data: zipBlob });
          case 'testserver/usage/pools/admin':
            return Promise.resolve({
              status: 200,
              data: { instance_pools_available: [] },
            });
          case 'testserver/usage/instances/admin':
            return Promise.resolve({
              status: 200,
              data: {
                instances_inherited_from: null,
                instances_available: [
                  {
                    label: 'gpu-large',
                    cpu_request: 4,
                    memory_request: 8000,
                    multiplier: 2,
                    multiplier_idle: 1,
                  },
                ],
              },
            });
          case 'testserver/usage/instances/admin/default':
            return Promise.resolve({
              status: 200,
              data: {
                default_instance: { label: 'gpu-large' },
                default_inherited_from: null,
              },
            });
          default:
            return Promise.reject(new Error('not found'));
        }
      }),
    );
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
    axios.delete.mockResolvedValue({ data: {} });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ in_kubernetes: true }),
    });
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: /More options/i }));

    expect(await screen.findByText('Instance')).toBeInTheDocument();
    expect(await screen.findByText(/gpu-large/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Run$/i }));

    await waitFor(() => expect(axios.post).toHaveBeenCalled());
    const formData = axios.post.mock.calls[0][1];
    expect(formData.get('labels')).toBe('instance=gpu-large');
  });

  it('drops an excluded .gms file from the run-selection dropdown', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    zip.file('other.gms', 'y = 1;');
    zip.file('third.gms', 'z = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/models/transport'
        ? Promise.resolve({ data: zipBlob })
        : Promise.reject(new Error('not found')),
    );

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');

    const input = document.querySelector('#mainFile');
    await selectEvent.openMenu(input);
    expect(
      screen.getByRole('option', { name: 'main.gms' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'other.gms' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'third.gms' }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'toggle-exclude-other.gms' }),
    );

    expect(
      screen.queryByRole('option', { name: 'other.gms' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'main.gms' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'third.gms' }),
    ).toBeInTheDocument();
  });

  it('re-derives mainFileName off a fallback .gms file once the selected one is excluded', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    zip.file('other.gms', 'y = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) => {
      if (url === 'testserver/namespaces/global/models/transport') {
        return Promise.resolve({ data: zipBlob });
      }
      if (url === 'testserver/namespaces/global') {
        return Promise.resolve({ data: [{ run: 'main.gms' }] });
      }
      return Promise.reject(new Error('not found'));
    });
    axios.patch.mockResolvedValue({ data: {} });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
    axios.delete.mockResolvedValue({ data: {} });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByRole('button', { name: 'toggle-exclude-main.gms' });

    // The model's run file.
    await user.click(
      screen.getByRole('button', { name: 'toggle-exclude-main.gms' }),
    );
    await waitFor(async () =>
      expect(
        (await loadModelState(scope('global'), 'transport')).mainFileName,
      ).toBe('other.gms'),
    );
  });

  describe('running a registered model with unsaved changes', () => {
    // A namespace `permission` logs in as a non-admin with it.
    const renderRegistered = async (meta = {}, { permission, groups } = {}) => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('transport.gms', 'x = 1;');
      zip.file('Other.GMS', 'y = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/namespaces/global') {
          return Promise.resolve({ data: [{ arguments: ['lo=3'], ...meta }] });
        }
        if (url === 'testserver/namespaces/') {
          return Promise.resolve({
            data: [
              {
                name: 'global',
                permissions: [{ username: 'admin', permission }],
              },
            ],
          });
        }
        if (url === 'testserver/namespaces/global/user-groups' && groups) {
          return Promise.resolve({ data: groups.map((label) => ({ label })) });
        }
        return Promise.reject(new Error('not found'));
      });
      axios.post.mockResolvedValue({ data: { token: 'tok-1' } });
      render(<ModelFileEditorPage />, {
        wrapper: defaultWrapper({
          use_brokerv2: true,
          ...(permission != null && { roles: ['user'] }),
        }),
      });
      await screen.findByText('Other.GMS');
    };

    it('sends changed files and added arguments as job overrides, without saving', async () => {
      await renderRegistered();
      await user.click(screen.getByText('edit-first-file'));
      await user.click(screen.getByText('mark-dirty'));
      await user.type(
        screen.getByPlaceholderText(/Command line arguments/),
        ',pw=2,--x=1',
      );
      await selectEvent.select(
        document.querySelector('#mainFile'),
        'Other.GMS',
        {
          container: document.body,
        },
      );
      await user.click(screen.getByRole('button', { name: /^Run$/i }));

      await waitFor(() => expect(axios.post).toHaveBeenCalled());
      expect(axios.patch).not.toHaveBeenCalled();
      const job = axios.post.mock.calls[0][1];
      expect(job.get('model')).toBe('transport');
      expect(job.get('model_data')).toBeNull();
      expect(
        Object.keys((await JSZip.loadAsync(job.get('data'))).files),
      ).toEqual(['transport.gms']);
      expect(job.get('run')).toBe('Other.GMS');
      expect(job.get('job_executable')).toBe('gams');
      expect(job.getAll('arguments')).toEqual([
        'pw=2',
        '--x=1',
        'gdx=Other.gdx',
      ]);
      expect(screen.getByText(/transport\*/)).toBeInTheDocument();
    });

    const openSettings = async () => {
      await openMoreActions(user);
      await user.click(screen.getByRole('button', { name: /Settings/i }));
    };
    const closeSettings = () =>
      user.click(screen.getAllByRole('button', { name: 'Close' }).at(-1));
    const expectSaveFirst = () => {
      const run = screen.getByRole('button', { name: /^Run$/i });
      expect(run).toBeDisabled();
      expect(run.closest('span[title]')).toHaveAttribute(
        'title',
        expect.stringMatching(/^Save the model first/),
      );
    };

    it('saves changed settings with the model, which clears the asterisk', async () => {
      await renderRegistered({ arguments: ['lo=3', '--title=my model'] });
      axios.patch.mockResolvedValue({ data: {} });
      await user.type(
        screen.getByPlaceholderText(/Command line arguments/),
        ',--x=1',
      );
      expect(screen.getByText(/transport\*/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Save Model' }));

      await waitFor(() =>
        expect(screen.queryByText(/transport\*/)).not.toBeInTheDocument(),
      );
      expect(axios.patch.mock.calls[0][1].getAll('arguments')).toEqual([
        'lo=3',
        '--title=my model',
        '--x=1',
      ]);
    });

    it("doesn't fetch the model's saved files when none changed", async () => {
      await renderRegistered();
      await user.click(screen.getByRole('button', { name: /^Run$/i }));

      await waitFor(() => expect(axios.post).toHaveBeenCalled());
      expect(
        axios.get.mock.calls.filter(
          ([url]) => url === 'testserver/namespaces/global/models/transport',
        ),
      ).toHaveLength(1);
      expect(axios.post.mock.calls[0][1].get('data')).toBeNull();
    });

    it("runs, but doesn't save or delete, a model without write permission", async () => {
      await renderRegistered({}, { permission: 5 });
      const save = screen.getByRole('button', { name: 'Save Model' });
      await waitFor(() => expect(save).toBeDisabled());
      expect(save.closest('span[title]')).toHaveAttribute(
        'title',
        expect.stringMatching(/write permission/),
      );
      await openMoreActions(user);
      const remove = screen.getByRole('button', { name: 'Delete' });
      expect(remove).toHaveClass('disabled');
      expect(remove.closest('[title]')).toHaveAttribute(
        'title',
        expect.stringMatching(/write permission/),
      );

      const args = screen.getByPlaceholderText(/Command line arguments/);
      await user.type(args, ',lo=2');
      const run = screen.getByRole('button', { name: /^Run$/i });
      expect(run).toBeDisabled();
      // Saving isn't an option here.
      expect(run.closest('span[title]')).toHaveAttribute(
        'title',
        expect.stringMatching(/^A job can't/),
      );
      await user.clear(args);
      await user.type(args, 'lo=3,--x=1');
      await user.click(run);

      await waitFor(() => expect(axios.post).toHaveBeenCalled());
      expect(axios.patch).not.toHaveBeenCalled();
      expect(axios.post.mock.calls[0][1].getAll('arguments')).toEqual([
        '--x=1',
        'gdx=transport.gdx',
      ]);
    });

    it('sends the selected access groups with the job', async () => {
      await renderRegistered({}, { groups: ['team-a'] });
      await user.click(screen.getByRole('button', { name: /More options/i }));
      await selectEvent.select(
        await screen.findByLabelText('Select access groups'),
        'team-a',
      );
      await user.click(screen.getByRole('button', { name: /^Run$/i }));

      await waitFor(() => expect(axios.post).toHaveBeenCalled());
      expect(axios.post.mock.calls[0][1].getAll('access_groups')).toEqual([
        'team-a',
      ]);
    });

    it('asks to save first when an environment variable is removed', async () => {
      await renderRegistered({ env: { A: '1' } });
      await openSettings();
      await user.click(screen.getByLabelText('Remove environment variable 1'));
      await closeSettings();
      expectSaveFirst();
    });

    it('asks to save first for a non -- argument to a model with protected files', async () => {
      await renderRegistered({ protect_model_files: true });
      await user.type(
        screen.getByPlaceholderText(/Command line arguments/),
        ',pw=2',
      );
      expectSaveFirst();
    });

    it('asks to save first for any argument to a model with protected files run by python', async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('solve.py', 'print(1)');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) => {
        if (url === 'testserver/namespaces/global/models/transport') {
          return Promise.resolve({ data: zipBlob });
        }
        if (url === 'testserver/namespaces/global') {
          return Promise.resolve({
            data: [{ run: 'solve.py', protect_model_files: true }],
          });
        }
        return Promise.reject(new Error('not found'));
      });
      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await screen.findByText('solve.py');
      await user.type(
        screen.getByPlaceholderText(/Command line arguments/),
        '--x=1',
      );
      expectSaveFirst();
    });

    it('asks to save first when an argument is removed', async () => {
      await renderRegistered();
      await user.clear(screen.getByPlaceholderText(/Command line arguments/));
      expectSaveFirst();
    });

    it("asks to save first when an added argument overrides one of the model's", async () => {
      await renderRegistered();
      const args = screen.getByPlaceholderText(/Command line arguments/);
      await user.type(args, ',LO=2');
      expectSaveFirst();
      await user.clear(args);
      await user.type(args, 'lo=3,-lo 2');
      expectSaveFirst();
    });

    it('asks to save first when its inex filter is changed', async () => {
      await renderRegistered({ inex: { type: 'include', files: ['a'] } });
      await openSettings();
      await user.click(screen.getByLabelText(/Filter results/i));
      await closeSettings();
      expectSaveFirst();
    });

    it('asks to save first when an argument is changed', async () => {
      await renderRegistered();
      await user.clear(screen.getByPlaceholderText(/Command line arguments/));
      await user.type(
        screen.getByPlaceholderText(/Command line arguments/),
        'lo=2',
      );
      expectSaveFirst();
    });

    it('sends added entries and changed environment variables as overrides', async () => {
      await renderRegistered({ env: { A: '1' }, text_entries: ['t1'] });
      await openSettings();
      await user.type(
        screen.getByLabelText('Text Entries (comma-separated)'),
        ',t2',
      );
      await user.type(
        screen.getByLabelText('Environment variable 1 value'),
        '2',
      );
      await closeSettings();
      await user.click(screen.getByRole('button', { name: /^Run$/i }));

      await waitFor(() => expect(axios.post).toHaveBeenCalled());
      const job = axios.post.mock.calls[0][1];
      expect(job.getAll('text_entries')).toEqual(['t2']);
      expect(job.get('env')).toBe('{"A":"12"}');
    });

    it('asks to save first when a model file is excluded', async () => {
      await renderRegistered();
      await user.click(
        screen.getByRole('button', { name: 'toggle-exclude-transport.gms' }),
      );
      await user.click(screen.getByText('mark-dirty'));
      await user.click(screen.getByRole('button', { name: /^Run$/i }));

      expect(
        await screen.findByText(
          /A job can't remove the model's files \(transport\.gms\)/,
        ),
      ).toBeInTheDocument();
      expect(axios.post).not.toHaveBeenCalled();
    });

    it("can't run when the model's settings couldn't be loaded", async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('transport.gms', 'x = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) =>
        url === 'testserver/namespaces/global/models/transport'
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      );
      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await screen.findByText('transport.gms');

      const run = screen.getByRole('button', { name: /^Run$/i });
      expect(run).toBeDisabled();
      // Once the main file is picked.
      await waitFor(() =>
        expect(run.closest('span[title]')).toHaveAttribute(
          'title',
          expect.stringMatching(/settings couldn't be loaded/),
        ),
      );
    });

    it("doesn't overwrite the files of a model with protected files", async () => {
      await renderRegistered({ protect_model_files: true });
      expect(document.querySelector('#mainFile')).toBeDisabled();
      await user.click(screen.getByText('edit-first-file'));
      await user.click(screen.getByText('mark-dirty'));
      await user.click(screen.getByRole('button', { name: /^Run$/i }));

      expect(
        await screen.findByText(/a job can't overwrite transport\.gms/),
      ).toBeInTheDocument();
      expect(axios.post).not.toHaveBeenCalled();
    });
  });

  it("doesn't pass gdx= to a protected model's job", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('transport.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) => {
      if (url === 'testserver/namespaces/global/models/transport') {
        return Promise.resolve({ data: zipBlob });
      }
      if (url === 'testserver/namespaces/global') {
        return Promise.resolve({ data: [{ protect_model_files: true }] });
      }
      return Promise.reject(new Error('not found'));
    });
    axios.post.mockResolvedValue({ data: { token: 'tok-1' } });

    render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper({ use_brokerv2: true }),
    });
    await screen.findByText('transport.gms');
    await user.click(screen.getByRole('button', { name: /More options/i }));
    expect(screen.getByLabelText('gdx')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /^Run$/i }));

    await waitFor(() => expect(axios.post).toHaveBeenCalled());
    expect(axios.patch).not.toHaveBeenCalled();
    expect(axios.post.mock.calls[0][1].getAll('arguments')).toEqual([]);
  });

  it("only saves a model's files when its settings couldn't be loaded", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('transport.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/models/transport'
        ? Promise.resolve({ data: zipBlob })
        : Promise.reject(new Error('not found')),
    );
    axios.patch.mockResolvedValue({ data: {} });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('transport.gms');
    await user.click(screen.getByRole('button', { name: 'Save Model' }));

    await waitFor(() => expect(axios.patch).toHaveBeenCalled());
    const formData = axios.patch.mock.calls[0][1];
    expect(formData.get('data')).toBeInstanceOf(Blob);
    expect([...formData.keys()]).toEqual(['data']);
  });

  it('auto-creates a local draft once a new project is named, and navigates to its draft URL', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await waitFor(() =>
      expect(screen.getByPlaceholderText('Project name')).toHaveValue(
        'New Model',
      ),
    );

    await user.click(
      screen.getByRole('button', { name: /insert-model-gms-file/i }),
    );
    await user.clear(screen.getByPlaceholderText('Project name'));
    await user.type(screen.getByPlaceholderText('Project name'), 'scratch');

    await waitFor(
      () =>
        expect(navigateSpy).toHaveBeenCalledWith(
          expect.stringMatching(/^\/models\/global\/drafts\/.+\/editor$/),
          { replace: true },
        ),
      { timeout: 3000 },
    );

    const draftUrl = navigateSpy.mock.calls[0][0];
    const draftId = draftUrl.split('/').at(-2);
    const stored = JSON.parse(
      localStorage.getItem(
        `engine-ui:model-draft:${scope('global')}:${draftId}`,
      ),
    );
    expect(stored.name).toBe('scratch');
    expect(stored.files.map((f) => f.name)).toContain('model.gms');
  });

  it("doesn't create a draft for a new project without content", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await user.type(screen.getByPlaceholderText('Project name'), ' 2');

    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(listDrafts(scope('global'))).toEqual([]);
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('keeps the open files once the first auto-save has created the draft and the route follows', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    const { rerender } = render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper(),
    });
    await user.click(
      await screen.findByRole('button', { name: /insert-model-gms-file/i }),
    );
    await waitFor(() => expect(navigateSpy).toHaveBeenCalled(), {
      timeout: 3000,
    });
    const draftId = navigateSpy.mock.calls[0][0].split('/').at(-2);
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
      draftId,
    });
    rerender(<ModelFileEditorPage />);

    await user.click(screen.getByText('switch-to-main-gms'));
    await waitFor(
      async () =>
        expect((await loadDraft(scope('global'), draftId)).activeName).toBe(
          'main.gms',
        ),
      { timeout: 3000 },
    );
    expect(screen.getByText('model.gms')).toBeInTheDocument();
    expect(
      (await loadDraft(scope('global'), draftId)).files.map((f) => f.name),
    ).toEqual(['model.gms']);
  });

  it("doesn't take its own draft for a duplicate when edited during the first save", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    // Keeps the first save in progress while the files change.
    const { deleteBlobsForDraft } = modelDraftBlobs;
    const slowCleanup = vi
      .spyOn(modelDraftBlobs, 'deleteBlobsForDraft')
      .mockImplementationOnce(async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return deleteBlobsForDraft(...args);
      });
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await user.click(
      await screen.findByRole('button', { name: /insert-model-gms-file/i }),
    );

    await waitFor(() => expect(slowCleanup).toHaveBeenCalled(), {
      timeout: 3000,
    });
    await user.click(screen.getByText('switch-to-main-gms'));

    await waitFor(() => expect(navigateSpy).toHaveBeenCalled(), {
      timeout: 3000,
    });
    expect(
      screen.queryByText(/Local model already exists/i),
    ).not.toBeInTheDocument();
    expect(listDrafts(scope('global'))).toHaveLength(1);
    slowCleanup.mockRestore();
  });

  it('resumes an existing local draft from its route param', async () => {
    await saveDraft(scope('global'), 'draft-1', {
      name: 'resumed project',
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }],
      clArgs: 'lo=3',
      includeGdx: false,
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
      draftId: 'draft-1',
    });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });

    expect(await screen.findByText('main.gms')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Project name')).toHaveValue(
      'resumed project',
    );
    expect(screen.getByPlaceholderText(/Command line arguments/)).toHaveValue(
      'lo=3',
    );
    await user.click(screen.getByRole('button', { name: /More options/i }));
    expect(screen.getByLabelText('gdx')).not.toBeChecked();
    expect(axios.get).not.toHaveBeenCalledWith(
      expect.stringContaining('/models/'),
      expect.anything(),
    );
  });

  it("resumes an existing local draft's active tab", async () => {
    await saveDraft(scope('global'), 'draft-2', {
      name: 'resumed project',
      files: [
        { name: 'main.gms', kind: 'text', content: 'x = 1;' },
        { name: 'other.gms', kind: 'text', content: '' },
      ],
      activeName: 'other.gms',
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
      draftId: 'draft-2',
    });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });

    const list = await screen.findByRole('list');
    expect(within(list).getByText('other.gms')).toHaveAttribute(
      'data-active',
      'true',
    );
    expect(within(list).getByText('main.gms')).toHaveAttribute(
      'data-active',
      'false',
    );
  });

  it('asks whether to discard or re-open when a local draft with the same name already exists', async () => {
    await saveDraft(scope('global'), 'existing-1', {
      name: 'New Model',
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }],
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await user.click(
      await screen.findByRole('button', { name: /insert-model-gms-file/i }),
    );

    expect(
      await screen.findByText(/Local model already exists/i),
    ).toBeInTheDocument();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('re-opens the existing draft when chosen from the duplicate-name prompt', async () => {
    await saveDraft(scope('global'), 'existing-2', {
      name: 'New Model',
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }],
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await user.click(
      await screen.findByRole('button', { name: /insert-model-gms-file/i }),
    );

    await user.click(
      await screen.findByRole('button', { name: 'Re-open Existing' }),
    );
    expect(navigateSpy).toHaveBeenCalledWith(
      '/models/global/drafts/existing-2/editor',
    );
  });

  it('discards the existing draft and continues creating this one when chosen from the duplicate-name prompt', async () => {
    await saveDraft(scope('global'), 'existing-3', {
      name: 'New Model',
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }],
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await user.click(
      await screen.findByRole('button', { name: /insert-model-gms-file/i }),
    );

    await user.click(
      await screen.findByRole('button', { name: 'Discard Existing' }),
    );

    expect(
      localStorage.getItem(
        `engine-ui:model-draft:${scope('global')}:existing-3`,
      ),
    ).toBeNull();

    await waitFor(
      () =>
        expect(navigateSpy).toHaveBeenCalledWith(
          expect.stringMatching(/^\/models\/global\/drafts\/.+\/editor$/),
          { replace: true },
        ),
      { timeout: 3000 },
    );
  });

  it('persists the active tab name into the local draft', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await user.clear(screen.getByPlaceholderText('Project name'));
    await user.type(screen.getByPlaceholderText('Project name'), 'scratch2');
    await user.click(screen.getByText('insert-model-gms-file'));
    await user.click(screen.getByText('switch-to-main-gms'));

    await waitFor(
      () =>
        expect(navigateSpy).toHaveBeenCalledWith(
          expect.stringMatching(/^\/models\/global\/drafts\/.+\/editor$/),
          { replace: true },
        ),
      { timeout: 3000 },
    );

    const draftUrl = navigateSpy.mock.calls[0][0];
    const draftId = draftUrl.split('/').at(-2);
    await waitFor(() => {
      const stored = JSON.parse(
        localStorage.getItem(
          `engine-ui:model-draft:${scope('global')}:${draftId}`,
        ),
      );
      expect(stored.activeName).toBe('main.gms');
    });
  });

  it("keeps a model's existing results filter when saving without opening the settings", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const inex = { type: 'include', files: ['a.gdx'], globbing_enabled: true };
    axios.get.mockImplementation((url) => {
      if (url === 'testserver/namespaces/global/models/transport') {
        return Promise.resolve({ data: zipBlob });
      }
      if (url === 'testserver/namespaces/global') {
        return Promise.resolve({ data: [{ inex }] });
      }
      return Promise.reject(new Error('not found'));
    });
    axios.patch.mockResolvedValue({ data: {} });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');
    await user.click(screen.getByRole('button', { name: 'Save Model' }));

    await waitFor(() => expect(axios.patch).toHaveBeenCalled());
    const formData = axios.patch.mock.calls[0][1];
    expect(JSON.parse(formData.get('inex_string'))).toEqual(inex);
    expect(formData.get('delete_inex_file')).toBeNull();
  });

  it('offers the namespace user groups for a new model', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/user-groups'
        ? Promise.resolve({ data: [{ label: 'team-a' }] })
        : Promise.reject(new Error('not found')),
    );

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByPlaceholderText('Project name');
    await openMoreActions(user);
    await user.click(screen.getByRole('button', { name: /Settings/i }));

    await selectEvent.select(screen.getByLabelText('User Groups'), 'team-a');
    expect(screen.getByText('team-a')).toBeInTheDocument();
  });

  it("keeps the GDX Viewer's significant digits with the settings, in sync with the viewer", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: undefined,
    });
    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByPlaceholderText('Project name');
    expect(screen.getByTestId('gdx-digits')).toHaveTextContent('6');

    await openMoreActions(user);
    await user.click(screen.getByRole('button', { name: /Settings/i }));
    const digits = screen.getByLabelText('Significant digits');
    await user.selectOptions(digits, '3');
    expect(screen.getByTestId('gdx-digits')).toHaveTextContent('3');

    await user.click(screen.getByText('report-gdx-digits-5'));
    expect(digits).toHaveValue('5');
  });

  it('settings panel fields (text entries) flow into Save to Model', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) => {
      if (url === 'testserver/namespaces/global/models/transport') {
        return Promise.resolve({ data: zipBlob });
      }
      if (url === 'testserver/namespaces/global') {
        return Promise.resolve({ data: [{}] });
      }
      return Promise.reject(new Error('not found'));
    });
    axios.patch.mockResolvedValue({ data: {} });

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');

    await openMoreActions(user);
    await user.click(screen.getByRole('button', { name: /Settings/i }));
    await user.type(
      screen.getByLabelText('Text Entries (comma-separated)'),
      't1,t2',
    );
    const closeButtons = screen.getAllByRole('button', { name: 'Close' });
    await user.click(closeButtons[closeButtons.length - 1]);
    await user.click(screen.getByRole('button', { name: 'Save Model' }));

    await waitFor(() => expect(axios.patch).toHaveBeenCalled());
    const formData = axios.patch.mock.calls[0][1];
    expect(formData.getAll('text_entries')).toEqual(['t1', 't2']);
  });

  it("resumes a registered model's persisted local editor state instead of re-fetching its files from the server", async () => {
    await saveModelState(scope('global'), 'transport', {
      files: [
        { name: 'main.gms', kind: 'text', content: 'x = 2; /* edited */' },
      ],
      activeName: 'main.gms',
      clArgs: 'lo=3',
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/user-groups'
        ? Promise.resolve({ data: [] })
        : Promise.reject(new Error('should not be fetched')),
    );

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });

    expect(await screen.findByText('main.gms')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Command line arguments/)).toHaveValue(
      'lo=3',
    );
    expect(axios.get).not.toHaveBeenCalledWith(
      'testserver/namespaces/global/models/transport',
      expect.anything(),
    );
  });

  it('shows the unsaved-changes asterisk right away when opening a registered model that has local edits', async () => {
    await saveModelState(scope('global'), 'transport', {
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 2;' }],
      dirty: true,
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/user-groups'
        ? Promise.resolve({ data: [] })
        : Promise.reject(new Error('not found')),
    );

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });

    expect(await screen.findByText('global/transport*')).toBeInTheDocument();
  });

  it('does not show the unsaved-changes asterisk when resuming local state that is no longer dirty (already saved last session)', async () => {
    await saveModelState(scope('global'), 'transport', {
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 2;' }],
      dirty: false,
    });
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/user-groups'
        ? Promise.resolve({ data: [] })
        : Promise.reject(new Error('not found')),
    );

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });

    expect(await screen.findByText('global/transport')).toBeInTheDocument();
    expect(screen.queryByText('global/transport*')).not.toBeInTheDocument();
  });

  it("doesn't store one model's files under the next one's name while that loads", async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) => {
      if (url === 'testserver/namespaces/global/models/transport') {
        return Promise.resolve({ data: zipBlob });
      }
      if (url === 'testserver/namespaces/global/models/other') {
        return new Promise(() => {}); // still loading
      }
      return Promise.reject(new Error('not found'));
    });
    const { rerender } = render(<ModelFileEditorPage />, {
      wrapper: defaultWrapper(),
    });
    await screen.findByText('main.gms');

    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'other',
    });
    rerender(<ModelFileEditorPage />);
    await waitPastAutoSave();

    expect(await loadModelState(scope('global'), 'other')).toBeNull();
  });

  it('auto-persists local edits for a registered model, keyed by its model name', async () => {
    vi.mocked(useParams).mockReturnValue({
      namespace: 'global',
      modelname: 'transport',
    });
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    axios.get.mockImplementation((url) =>
      url === 'testserver/namespaces/global/models/transport'
        ? Promise.resolve({ data: zipBlob })
        : Promise.reject(new Error('not found')),
    );

    render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
    await screen.findByText('main.gms');

    await user.click(
      screen.getByRole('button', { name: /insert-model-gms-file/i }),
    );

    await waitFor(async () => {
      const state = await loadModelState(scope('global'), 'transport');
      expect(state?.files.map((f) => f.name)).toContain('model.gms');
    });
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  describe('Delete', () => {
    it('disables the Delete button when there is nothing to delete yet', async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: undefined,
      });
      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await waitFor(() =>
        expect(screen.getByPlaceholderText('Project name')).toHaveValue(
          'New Model',
        ),
      );
      await openMoreActions(user);
      // Dropdown.Item renders an <a>, which toBeDisabled() doesn't support.
      expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass(
        'disabled',
      );
    });

    it('cancelling the confirmation dialog deletes nothing', async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('main.gms', 'x = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) =>
        url === 'testserver/namespaces/global/models/transport'
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      );
      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await screen.findByText('main.gms');

      await openMoreActions(user);
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      expect(
        screen.getByText(/Are you sure you want to delete the model/i),
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      await waitFor(() =>
        expect(
          screen.queryByText(/Are you sure you want to delete the model/i),
        ).not.toBeInTheDocument(),
      );
      expect(axios.delete).not.toHaveBeenCalled();
      expect(navigateSpy).not.toHaveBeenCalled();
    });

    it('deletes a registered model after confirmation, then leaves for the namespace', async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('main.gms', 'x = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) =>
        url === 'testserver/namespaces/global/models/transport'
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      );
      axios.delete.mockResolvedValue({ data: {} });
      const setAlertMsg = vi.fn();

      render(
        <AlertContext.Provider value={['', setAlertMsg]}>
          <ModelFileEditorPage />
        </AlertContext.Provider>,
        { wrapper: defaultWrapper() },
      );
      await screen.findByText('main.gms');

      await openMoreActions(user);
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      const deleteButtons = await screen.findAllByRole('button', {
        name: 'Delete',
      });
      await user.click(deleteButtons[deleteButtons.length - 1]);

      await waitFor(() =>
        expect(axios.delete).toHaveBeenCalledWith(
          'testserver/namespaces/global/models/transport',
        ),
      );
      expect(setAlertMsg).toHaveBeenCalledWith('success:Model deleted.');
      expect(navigateSpy).toHaveBeenCalledWith('/models/global');
    });

    it("also clears the registered model's persisted local editor state when deleted", async () => {
      await saveModelState(scope('global'), 'transport', {
        files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }],
      });
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      axios.get.mockImplementation((url) =>
        url === 'testserver/namespaces/global/user-groups'
          ? Promise.resolve({ data: [] })
          : Promise.reject(new Error('not found')),
      );
      axios.delete.mockResolvedValue({ data: {} });

      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await screen.findByText('main.gms');

      await openMoreActions(user);
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      const deleteButtons = await screen.findAllByRole('button', {
        name: 'Delete',
      });
      await user.click(deleteButtons[deleteButtons.length - 1]);

      await waitFor(async () =>
        expect(await loadModelState(scope('global'), 'transport')).toBeNull(),
      );
    });

    it('deletes a local draft after confirmation, then leaves for the namespace', async () => {
      await saveDraft(scope('global'), 'draft-to-delete', {
        name: 'scratch project',
        files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }],
      });
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: undefined,
        draftId: 'draft-to-delete',
      });
      const setAlertMsg = vi.fn();

      render(
        <AlertContext.Provider value={['', setAlertMsg]}>
          <ModelFileEditorPage />
        </AlertContext.Provider>,
        { wrapper: defaultWrapper() },
      );
      await screen.findByText('main.gms');

      await openMoreActions(user);
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      expect(screen.getByText(/Delete this local draft/i)).toBeInTheDocument();
      const deleteButtons = await screen.findAllByRole('button', {
        name: 'Delete',
      });
      await user.click(deleteButtons[deleteButtons.length - 1]);

      await waitFor(() =>
        expect(
          localStorage.getItem(
            `engine-ui:model-draft:${scope('global')}:draft-to-delete`,
          ),
        ).toBeNull(),
      );
      expect(axios.delete).not.toHaveBeenCalled();
      expect(setAlertMsg).toHaveBeenCalledWith('success:Local draft deleted.');
      expect(navigateSpy).toHaveBeenCalledWith('/models/global');
    });
  });

  describe('Reset to Saved State', () => {
    it('does not offer to reset an unsaved draft - there is nothing on the server to reset to', async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: undefined,
      });
      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await waitFor(() =>
        expect(screen.getByPlaceholderText('Project name')).toHaveValue(
          'New Model',
        ),
      );
      await openMoreActions(user);
      expect(
        screen.queryByRole('button', { name: 'Reset to Saved State' }),
      ).not.toBeInTheDocument();
    });

    it('discards local edits and persisted local state, reloading the files currently on the server after confirmation', async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('main.gms', 'x = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) =>
        url === 'testserver/namespaces/global/models/transport'
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      );
      const setAlertMsg = vi.fn();

      render(
        <AlertContext.Provider value={['', setAlertMsg]}>
          <ModelFileEditorPage />
        </AlertContext.Provider>,
        { wrapper: defaultWrapper() },
      );
      await screen.findByText('main.gms');

      await user.click(
        screen.getByRole('button', { name: /insert-model-gms-file/i }),
      );
      await user.click(screen.getByRole('button', { name: 'mark-dirty' }));
      expect(await screen.findByText('global/transport*')).toBeInTheDocument();
      await waitFor(async () =>
        expect(
          await loadModelState(scope('global'), 'transport'),
        ).not.toBeNull(),
      );

      await openMoreActions(user);
      await user.click(
        screen.getByRole('button', { name: 'Reset to Saved State' }),
      );
      expect(screen.getByText(/latest saved version/i)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Reset' }));
      // Flushes handleConfirmReset's async continuation inside act().
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });

      expect(screen.getByText('main.gms')).toBeInTheDocument();
      expect(screen.queryByText('model.gms')).not.toBeInTheDocument();
      expect(screen.queryByText('global/transport*')).not.toBeInTheDocument();
      expect(await loadModelState(scope('global'), 'transport')).toBeNull();
      expect(setAlertMsg).toHaveBeenCalledWith(
        'success:Editor reset to the latest saved version.',
      );
    });

    it('keeps the local state when the server copy cannot be loaded', async () => {
      await saveModelState(scope('global'), 'transport', {
        files: [{ name: 'main.gms', kind: 'text', content: 'x = 2;' }],
        dirty: true,
      });
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const setAlertMsg = vi.fn();

      render(
        <AlertContext.Provider value={['', setAlertMsg]}>
          <ModelFileEditorPage />
        </AlertContext.Provider>,
        { wrapper: defaultWrapper() },
      );
      await screen.findByText('main.gms');
      await openMoreActions(user);
      await user.click(
        screen.getByRole('button', { name: 'Reset to Saved State' }),
      );
      await user.click(screen.getByRole('button', { name: 'Reset' }));

      await waitFor(() =>
        expect(setAlertMsg).toHaveBeenCalledWith(
          expect.stringContaining("hasn't been reset"),
        ),
      );
      expect(await loadModelState(scope('global'), 'transport')).not.toBeNull();
      expect(screen.getByText('global/transport*')).toBeInTheDocument();
    });

    it('cancelling the reset dialog leaves the current (unsaved) state untouched', async () => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      const zip = new JSZip();
      zip.file('main.gms', 'x = 1;');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      axios.get.mockImplementation((url) =>
        url === 'testserver/namespaces/global/models/transport'
          ? Promise.resolve({ data: zipBlob })
          : Promise.reject(new Error('not found')),
      );

      render(<ModelFileEditorPage />, { wrapper: defaultWrapper() });
      await screen.findByText('main.gms');
      await user.click(
        screen.getByRole('button', { name: /insert-model-gms-file/i }),
      );
      await user.click(screen.getByRole('button', { name: 'mark-dirty' }));
      expect(await screen.findByText('global/transport*')).toBeInTheDocument();

      await openMoreActions(user);
      await user.click(
        screen.getByRole('button', { name: 'Reset to Saved State' }),
      );
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      await waitFor(() =>
        expect(
          screen.queryByText(/latest saved version/i),
        ).not.toBeInTheDocument(),
      );
      expect(screen.getByText('model.gms')).toBeInTheDocument();
      expect(screen.getByText('global/transport*')).toBeInTheDocument();
    });
  });
  describe('downloading archives', () => {
    // Reports `progress`, then resolves with `data`, rejects once aborted,
    // or stays pending.
    const downloadWith = (progress, data) => (url, config) => {
      config.onDownloadProgress(progress);
      if (config.signal.aborted) {
        return Promise.reject(new Error('canceled'));
      }
      return data ? Promise.resolve({ data }) : new Promise(() => {});
    };

    const renderPage = (setAlertMsg, initialEntries, extra) =>
      render(
        <AlertContext.Provider value={['', setAlertMsg]}>
          <ModelFileEditorPage />
          {extra}
        </AlertContext.Provider>,
        { wrapper: defaultWrapper({ initialEntries }) },
      );

    const renderModelDownloading = (progress, setAlertMsg = vi.fn()) => {
      vi.mocked(useParams).mockReturnValue({
        namespace: 'global',
        modelname: 'transport',
      });
      axios.get.mockImplementation((url, config) =>
        url === 'testserver/namespaces/global/models/transport'
          ? downloadWith(progress)(url, config)
          : Promise.reject(new Error('not found')),
      );
      return renderPage(setAlertMsg);
    };

    it('shows the progress as a percentage when the size is known', async () => {
      renderModelDownloading({ loaded: 25e6, total: 100e6 });

      const progress = await screen.findByRole('status');
      expect(progress).toHaveTextContent('Downloading model files');
      expect(progress).toHaveTextContent('25.00MB of 100.00MB');
      expect(within(progress).getByRole('progressbar')).toHaveAttribute(
        'aria-valuenow',
        '25',
      );
    });

    it('shows how much has arrived when the size is unknown', async () => {
      renderModelDownloading({ loaded: 3e6 });

      expect(await screen.findByRole('status')).toHaveTextContent(
        '3.00MB downloaded',
      );
    });

    it('ignores a reported size the download has already passed', async () => {
      renderModelDownloading({ loaded: 3e6, total: 2e6 });

      expect(await screen.findByRole('status')).toHaveTextContent(
        '3.00MB downloaded',
      );
    });

    it('cancels the download when leaving the editor', async () => {
      const { unmount } = renderModelDownloading({ loaded: 1e6 });
      await screen.findByRole('status');
      const { signal } = axios.get.mock.calls.find(([url]) =>
        url.endsWith('/models/transport'),
      )[1];

      unmount();

      expect(signal.aborted).toBe(true);
    });

    it('stops a download once it passes 500MB', async () => {
      const setAlertMsg = vi.fn();
      renderModelDownloading({ loaded: 501e6 }, setAlertMsg);

      await waitFor(() =>
        expect(setAlertMsg).toHaveBeenCalledWith(
          expect.stringMatching(
            /Couldn't load this model's existing files.*over 500\.00MB/,
          ),
        ),
      );
    });

    describe("from a job's results", () => {
      const zipOf = (files) => {
        const zip = new JSZip();
        Object.entries(files).forEach(([name, content]) =>
          zip.file(name, content),
        );
        return zip.generateAsync({ type: 'blob' });
      };

      // Opens the results as a new draft, or with `modelname`'s files;
      // `openJobLater` opens them via a link once the editor is open.
      const renderJobResults = async (
        resultProgress,
        setAlertMsg,
        modelname,
        {
          uploadDate = '2026-01-01T00:00:00Z',
          jobModel = 'transport',
          openJobLater = false,
          resultResponse,
          checkFails = false,
          modelFails = false,
          jobFails = false,
        } = {},
      ) => {
        const resultZip = await zipOf({
          'transport.gms': 'x = 1;',
          'transport.lst': 'listing',
        });
        const modelZip = await zipOf({ 'transport.gms': 'x = 0;' });
        vi.mocked(useParams).mockReturnValue({
          namespace: 'global',
          modelname,
        });
        axios.get.mockImplementation((url, config) => {
          if (url === 'testserver/jobs/abcdef1234') {
            if (jobFails) {
              return Promise.reject(new Error('job gone'));
            }
            return Promise.resolve({
              data: {
                namespace: 'global',
                model: jobModel,
                submitted_at: '2026-01-02T00:00:00Z',
              },
            });
          }
          if (url === 'testserver/namespaces/global') {
            return checkFails
              ? Promise.reject(new Error('unavailable'))
              : Promise.resolve({ data: [{ upload_date: uploadDate }] });
          }
          if (url === 'testserver/namespaces/global/models/transport') {
            return modelFails
              ? Promise.reject(new Error('model gone'))
              : Promise.resolve({ data: modelZip });
          }
          return url === 'testserver/jobs/abcdef1234/result'
            ? (resultResponse?.then(() => ({ data: resultZip })) ??
                downloadWith(resultProgress, resultZip)(url, config))
            : Promise.reject(new Error('not found'));
        });
        const jobUrl = '/?job=abcdef1234';
        if (openJobLater) {
          return renderPage(
            setAlertMsg,
            ['/'],
            <>
              <Link to={jobUrl}>Open job</Link>
              <Link to="/">Drop job</Link>
            </>,
          );
        }
        return renderPage(setAlertMsg, [jobUrl]);
      };

      it('shows no alert once the editor was left before they were added', async () => {
        const setAlertMsg = vi.fn();
        let finishDownload;
        // Ignores the abort, as unzipping an arrived download does.
        const { unmount } = await renderJobResults(
          undefined,
          setAlertMsg,
          'transport',
          { resultResponse: new Promise((r) => (finishDownload = r)) },
        );
        await waitFor(() =>
          expect(axios.get).toHaveBeenCalledWith(
            'testserver/jobs/abcdef1234/result',
            expect.anything(),
          ),
        );

        unmount();
        finishDownload();

        // Time for unzipping.
        await new Promise((r) => setTimeout(r, 50));
        expect(setAlertMsg).not.toHaveBeenCalledWith(
          expect.stringContaining('Job results added'),
        );
      });

      it("merges them into a registered model's files", async () => {
        const setAlertMsg = vi.fn();
        await renderJobResults({ loaded: 100 }, setAlertMsg, 'transport');

        expect(await screen.findByText('transport.lst')).toHaveAttribute(
          'data-excluded',
          'true',
        );
        expect(screen.getByText('transport.gms')).toHaveAttribute(
          'data-excluded',
          'false',
        );
        expect(screen.getByText('global/transport*')).toBeInTheDocument();
        expect(navigateSpy).toHaveBeenCalledWith(
          '/models/global/transport/editor',
          { replace: true },
        );
        expect(setAlertMsg).toHaveBeenCalledWith(
          "success:Job results added to the editor. Overwritten by the job's results: transport.gms.",
        );
        // Compared to the model as on the server.
        expect(screen.getByTestId('saved-files')).toHaveTextContent(
          'transport.gms: x = 0;',
        );
      });

      it('merges them into a model already open in the editor', async () => {
        await renderJobResults({ loaded: 100 }, vi.fn(), 'transport', {
          openJobLater: true,
        });
        expect(await screen.findByText('transport.gms')).toBeInTheDocument();
        expect(screen.queryByText('transport.lst')).not.toBeInTheDocument();

        await user.click(screen.getByRole('link', { name: 'Open job' }));
        expect(await screen.findByText('transport.lst')).toBeInTheDocument();

        // As the editor's redirect after merging does.
        await user.click(screen.getByRole('link', { name: 'Drop job' }));
        expect(screen.getByText('transport.lst')).toBeInTheDocument();
        expect(
          axios.get.mock.calls.filter(([url]) => url.endsWith('/transport')),
        ).toHaveLength(2);
      });

      it.each([
        {
          when: 'was uploaded after the job',
          reason: "This model isn't the version the job ran",
          options: { uploadDate: '2026-01-03T00:00:00Z' },
        },
        {
          when: 'is not the one the job ran',
          reason: "This model isn't the one the job ran",
          options: { jobModel: 'other' },
        },
        {
          when: "version can't be checked",
          reason: "This model's version couldn't be checked",
          options: { checkFails: true },
        },
        {
          when: 'has unsaved changes',
          reason: 'This model has unsaved changes',
          dirty: true,
        },
      ])(
        'opens them as a new draft instead when the model $when',
        async ({ reason, options, dirty }) => {
          if (dirty) {
            await saveModelState(scope('global'), 'transport', {
              files: [{ name: 'transport.gms', kind: 'text', content: 'y' }],
              dirty: true,
            });
          }
          const setAlertMsg = vi.fn();
          await renderJobResults(
            { loaded: 100 },
            setAlertMsg,
            'transport',
            options,
          );

          await waitFor(() =>
            expect(navigateSpy).toHaveBeenCalledWith(
              '/models/global/drafts/new/editor?job=abcdef1234',
              { replace: true },
            ),
          );
          expect(setAlertMsg).toHaveBeenCalledWith(
            `${reason}, so the job's results open as a new draft instead.`,
          );
          // Neither the model nor the results are downloaded for it.
          expect(
            axios.get.mock.calls.filter(([url]) =>
              /\/(models\/transport|result)$/.test(url),
            ),
          ).toEqual([]);
        },
      );

      it("opens them as a new draft when the model's files can't be loaded", async () => {
        const setAlertMsg = vi.fn();
        await renderJobResults({ loaded: 100 }, setAlertMsg, 'transport', {
          modelFails: true,
        });

        await waitFor(() =>
          expect(navigateSpy).toHaveBeenCalledWith(
            '/models/global/drafts/new/editor?job=abcdef1234',
            { replace: true },
          ),
        );
        expect(setAlertMsg).toHaveBeenCalledWith(
          "This model couldn't be loaded, so the job's results open as a new draft instead.",
        );
        expect(axios.get).not.toHaveBeenCalledWith(
          'testserver/jobs/abcdef1234/result',
          expect.anything(),
        );
      });

      it("opens the model alone when the job can't be fetched", async () => {
        const setAlertMsg = vi.fn();
        await renderJobResults({ loaded: 100 }, setAlertMsg, 'transport', {
          jobFails: true,
        });

        expect(await screen.findByText('transport.gms')).toBeInTheDocument();
        expect(screen.queryByText('transport.lst')).not.toBeInTheDocument();
        expect(setAlertMsg).toHaveBeenCalledWith(
          "Couldn't open the job's results in the editor. Error message: job gone.",
        );
        expect(navigateSpy).toHaveBeenCalledWith(
          '/models/global/transport/editor',
          { replace: true },
        );
      });

      it("keeps the local copy's excluded files when merging", async () => {
        await saveModelState(scope('global'), 'transport', {
          files: [
            { name: 'transport.gms', kind: 'text', content: 'x = 0;' },
            {
              name: 'run1.lst',
              kind: 'text',
              content: 'earlier run',
              excluded: true,
            },
          ],
        });
        await renderJobResults({ loaded: 100 }, vi.fn(), 'transport');

        expect(await screen.findByText('transport.lst')).toBeInTheDocument();
        expect(screen.getByText('run1.lst')).toHaveAttribute(
          'data-excluded',
          'true',
        );
        await waitFor(async () => {
          const { files } = await loadModelState(scope('global'), 'transport');
          expect(files.map((f) => f.name)).toEqual(
            expect.arrayContaining(['run1.lst', 'transport.lst']),
          );
        });
      });

      it('merges into the saved model, not an older local copy without edits, keeping its editor settings', async () => {
        await saveModelState(scope('global'), 'transport', {
          files: [{ name: 'old.gms', kind: 'text', content: 'z' }],
          gdxSignificantDigits: 3,
          clArgs: 'old=1',
        });
        await renderJobResults({ loaded: 100 }, vi.fn(), 'transport');

        expect(await screen.findByText('transport.lst')).toBeInTheDocument();
        expect(screen.queryByText('old.gms')).not.toBeInTheDocument();
        await waitFor(async () => {
          const stored = await loadModelState(scope('global'), 'transport');
          expect(stored.files.map((f) => f.name)).toContain('transport.lst');
          expect(stored.gdxSignificantDigits).toBe(3);
          // The model's own settings come from the server.
          expect(stored.clArgs).toBe('');
        });
      });

      it('opens them as a new draft named after the model', async () => {
        await renderJobResults({ loaded: 100 });

        expect(await screen.findByText('transport.gms')).toBeInTheDocument();
        expect(screen.getByText('transport.lst')).toBeInTheDocument();
        await waitFor(
          () =>
            expect(navigateSpy).toHaveBeenCalledWith(
              expect.stringMatching(/^\/models\/global\/drafts\/.+\/editor$/),
              { replace: true },
            ),
          { timeout: 3000 },
        );
        const draftId = navigateSpy.mock.calls[0][0].split('/').at(-2);
        const stored = JSON.parse(
          localStorage.getItem(
            `engine-ui:model-draft:${scope('global')}:${draftId}`,
          ),
        );
        expect(stored.name).toBe('transport (job abcdef12)');
        expect(stored.mainFileName).toBe('transport.gms');
      });

      it('refuses them when they are over 500MB', async () => {
        const setAlertMsg = vi.fn();
        await renderJobResults({ loaded: 1e6, total: 600e6 }, setAlertMsg);

        await waitFor(() =>
          expect(setAlertMsg).toHaveBeenCalledWith(
            expect.stringMatching(
              /Couldn't open the job's results.*600\.00MB, but the editor opens at most 500\.00MB/,
            ),
          ),
        );
        expect(screen.queryByText('transport.gms')).not.toBeInTheDocument();
      });
    });
  });
});
