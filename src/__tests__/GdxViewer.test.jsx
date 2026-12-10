import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GdxViewer from '../components/GdxViewer';
import { downloadBlob } from '../util/util';

vi.mock('../util/util', async (importOriginal) => ({
  ...(await importOriginal()),
  downloadBlob: vi.fn(),
}));

let worker;
class FakeWorker {
  constructor(url) {
    this.url = url;
    this.posted = [];
    worker = this;
  }
  postMessage(msg) {
    this.posted.push(msg);
  }
  terminate() {
    this.terminated = true;
  }
  emit(data) {
    act(() => this.onmessage({ data }));
  }
}

const bytes = new Uint8Array([1, 2, 3]);

const renderViewer = (props = {}) => {
  const view = render(<GdxViewer bytes={bytes} {...props} />);
  const frame = screen.getByTitle('GDX Viewer').contentWindow;
  const toWebview = vi.spyOn(frame, 'postMessage');
  const fromWebview = (data, source = frame) =>
    act(() =>
      window.dispatchEvent(new MessageEvent('message', { data, source })),
    );
  const sentToWorker = () =>
    worker.posted.filter((m) => m.kind === 'msg').map((m) => m.msg);
  const rerenderWith = (newProps) =>
    view.rerender(<GdxViewer bytes={bytes} {...props} {...newProps} />);
  return { ...view, toWebview, fromWebview, sentToWorker, rerenderWith };
};

describe('GdxViewer', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', FakeWorker);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('opens the file in a worker and relays messages once it is open', () => {
    const { toWebview, fromWebview, sentToWorker, unmount } = renderViewer();
    expect(worker.url).toBe('/gdx-viewer/gdxWorker.js');
    expect(worker.posted[0]).toEqual({ kind: 'open', bytes });

    fromWebview({ type: 'ready' });
    expect(sentToWorker()).toEqual([]);
    worker.emit({ kind: 'opened' });
    expect(sentToWorker()).toEqual([{ type: 'ready' }]);

    const symbols = { type: 'symbols', symbols: [], acronyms: [] };
    worker.emit({ kind: 'msg', msg: symbols });
    expect(toWebview).toHaveBeenCalledWith(symbols, '*');

    unmount();
    expect(worker.terminated).toBe(true);
  });

  it('exports CSV as a download', () => {
    const { toWebview, fromWebview, sentToWorker } = renderViewer();
    worker.emit({ kind: 'opened' });
    const view = { kind: 'flat', symNr: 1 };
    fromWebview({ type: 'export-csv', requestId: 7, fileName: 'x.csv', view });
    expect(sentToWorker()).toEqual([
      { type: 'export-rows', requestId: 7, view },
    ]);

    worker.emit({
      kind: 'msg',
      msg: { type: 'export-chunk', requestId: 7, text: 'a,' },
    });
    const progress = { type: 'progress', requestId: 7, fraction: 0.5 };
    worker.emit({ kind: 'msg', msg: progress });
    worker.emit({
      kind: 'msg',
      msg: { type: 'export-chunk', requestId: 7, text: '1\n' },
    });
    const done = { type: 'export-done', requestId: 7, rows: 1 };
    worker.emit({ kind: 'msg', msg: done });

    expect(toWebview.mock.calls).toEqual([
      [progress, '*'],
      [done, '*'],
    ]);
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'x.csv');
  });

  it('passes a failed export on without downloading anything', () => {
    const { toWebview, fromWebview } = renderViewer();
    worker.emit({ kind: 'opened' });
    fromWebview({ type: 'export-csv', requestId: 7, fileName: 'x.csv' });
    const error = { type: 'error', requestId: 7, cancelled: true };
    worker.emit({ kind: 'msg', msg: error });

    expect(toWebview).toHaveBeenCalledWith(error, '*');
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it('passes its settings to the viewer when it is ready and when they change', () => {
    const { toWebview, fromWebview, rerenderWith } = renderViewer({
      settings: { significantDigits: 3 },
    });
    toWebview.mockClear();
    fromWebview({ type: 'ready' });
    expect(toWebview).toHaveBeenCalledWith(
      { type: 'settings', significantDigits: 3, hideSingleElementDims: true },
      '*',
    );

    rerenderWith({
      settings: { significantDigits: 5, hideSingleElementDims: false },
    });
    expect(toWebview).toHaveBeenLastCalledWith(
      { type: 'settings', significantDigits: 5, hideSingleElementDims: false },
      '*',
    );
  });

  it("reports the viewer's own settings changes", () => {
    const onSettingsChange = vi.fn();
    const { fromWebview, sentToWorker } = renderViewer({ onSettingsChange });
    fromWebview({ type: 'set-significant-digits', value: 4 });
    expect(onSettingsChange).toHaveBeenCalledWith({ significantDigits: 4 });
    expect(sentToWorker()).toEqual([]);
  });

  it('offers new bytes as a reload rather than replacing the view', () => {
    const { toWebview, fromWebview, rerenderWith } = renderViewer();
    fromWebview({ type: 'reload' });
    expect(toWebview).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'reload-failed' }),
      '*',
    );

    const newer = new Uint8Array([4]);
    rerenderWith({ bytes: newer });
    expect(toWebview).toHaveBeenCalledWith({ type: 'file-changed' }, '*');
    fromWebview({ type: 'reload' });
    expect(worker.posted).toHaveLength(1); // waits until the file is open
    worker.emit({ kind: 'opened' });
    expect(worker.posted.at(-1)).toEqual({ kind: 'reload', bytes: newer });

    const newest = new Uint8Array([5]);
    rerenderWith({ bytes: newest });
    fromWebview({ type: 'reload' });
    expect(worker.posted.at(-1)).toEqual({ kind: 'reload', bytes: newest });
  });

  it('repeats a file-changed that came before the viewer was ready', () => {
    const { toWebview, fromWebview, rerenderWith } = renderViewer();
    rerenderWith({ bytes: new Uint8Array([4]) });
    toWebview.mockClear();
    fromWebview({ type: 'ready' });
    expect(toWebview).toHaveBeenCalledWith({ type: 'file-changed' }, '*');
  });

  it('ignores messages from other windows', () => {
    const onViewStateChange = vi.fn();
    const { fromWebview } = renderViewer({ onViewStateChange });
    fromWebview({ type: '__gdxSetState', state: {} }, window);
    expect(onViewStateChange).not.toHaveBeenCalled();
    expect(worker.posted).toHaveLength(1);
  });

  it('embeds the initial view state as escaped JSON, not as a script', () => {
    renderViewer({ viewState: { label: '</script>' } });
    const srcDoc = screen.getByTitle('GDX Viewer').getAttribute('srcdoc');
    expect(srcDoc).toContain(
      '<script type="application/json" id="gdx-viewer-state">{"label":"\\u003c/script>"}</script>',
    );
    expect(srcDoc).not.toMatch(/<script>/);
  });

  it('reports view state changes', () => {
    const onViewStateChange = vi.fn();
    const { fromWebview } = renderViewer({ onViewStateChange });
    fromWebview({ type: '__gdxSetState', state: { view: 1 } });
    expect(onViewStateChange).toHaveBeenCalledWith({ view: 1 });
  });

  it('shows why a file could not be opened', () => {
    renderViewer();
    worker.emit({ kind: 'open-failed', message: 'not a GDX file' });
    expect(screen.getByText(/not a GDX file/)).toBeInTheDocument();
    expect(worker.terminated).toBe(true);
  });

  it('shows that the worker crashed', () => {
    renderViewer();
    act(() => worker.onerror(new Event('error')));
    expect(screen.getByText(/stopped unexpectedly/)).toBeInTheDocument();
    expect(worker.terminated).toBe(true);
  });
});
