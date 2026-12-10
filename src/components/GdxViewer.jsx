import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { downloadBlob, errorMessage } from '../util/util';
import { getBaseUrl } from '../util/runtimeConfig';

// The --vscode-* variables gdxViewer.css relies on, set to the app's
// Bootstrap light/dark palette.
const IFRAME_THEME_CSS = `
:root {
  color-scheme: light dark;
  --vscode-font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', 'Noto Sans', 'Liberation Sans', Arial, sans-serif;
  --vscode-font-size: 13px;
  --vscode-editor-font-family: SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace;
  --vscode-foreground: #212529;
  --vscode-descriptionForeground: #6c757d;
  --vscode-editor-background: #ffffff;
  --vscode-focusBorder: #f39619;
  --vscode-panel-border: #dee1e6;
  --vscode-input-background: #ffffff;
  --vscode-input-foreground: #212529;
  --vscode-input-border: #dee1e6;
  --vscode-dropdown-background: #ffffff;
  --vscode-dropdown-foreground: #212529;
  --vscode-dropdown-border: #dee1e6;
  --vscode-inputValidation-warningBackground: #fff3cd;
  --vscode-inputValidation-warningBorder: #ffc107;
  --vscode-inputValidation-warningForeground: #212529;
  --vscode-list-hoverBackground: #f3f4f6;
  --vscode-list-activeSelectionBackground: #fdefdd;
  --vscode-list-activeSelectionForeground: #212529;
  --vscode-list-dropBackground: #fde3bf;
  --vscode-button-background: #f39619;
  --vscode-button-foreground: #212529;
  --vscode-button-secondaryBackground: #6c757d;
  --vscode-button-secondaryForeground: #ffffff;
  --vscode-button-secondaryHoverBackground: #5c636a;
  --vscode-badge-background: #e9ecef;
  --vscode-badge-foreground: #495057;
}
@media (prefers-color-scheme: dark) {
  :root {
    --vscode-foreground: #dee2e6;
    --vscode-descriptionForeground: #adb5bd;
    --vscode-editor-background: #212529;
    --vscode-panel-border: #495057;
    --vscode-input-background: #2b3035;
    --vscode-input-foreground: #dee2e6;
    --vscode-input-border: #495057;
    --vscode-dropdown-background: #2b3035;
    --vscode-dropdown-foreground: #dee2e6;
    --vscode-dropdown-border: #495057;
    --vscode-inputValidation-warningBackground: #332701;
    --vscode-inputValidation-warningBorder: #997404;
    --vscode-inputValidation-warningForeground: #dee2e6;
    --vscode-list-hoverBackground: #2b3035;
    --vscode-list-activeSelectionBackground: #4b3c26;
    --vscode-list-activeSelectionForeground: #ffffff;
    --vscode-list-dropBackground: #5a4626;
    --vscode-badge-background: #495057;
    --vscode-badge-foreground: #dee2e6;
  }
}
*, *::before, *::after { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { background: var(--vscode-editor-background); color: var(--vscode-foreground); }
`;

const SET_STATE_MSG_TYPE = '__gdxSetState'; // sent by public/gdx-viewer/host.js

const assetUrl = (file) => `${getBaseUrl()}gdx-viewer/${file}`;

// No inline script (the CSP forbids it): host.js reads the initial state
// from a JSON block, which isn't executed.
function buildIframeSrcDoc(initialViewState) {
  const state = JSON.stringify(initialViewState ?? null).replace(
    /</g,
    '\\u003c',
  );
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${assetUrl('gdxViewer.css')}">
<style>${IFRAME_THEME_CSS}</style>
<title>GDX Viewer</title>
</head>
<body>
<div id="root">Loading GDX file…</div>
<script type="application/json" id="gdx-viewer-state">${state}</script>
<script src="${assetUrl('host.js')}"></script>
<script src="${assetUrl('gdxViewer.js')}"></script>
</body>
</html>`;
}

// The VS Code extension's GDX viewer (public/gdx-viewer/), with this component
// standing in for VS Code. New `bytes` raise its "file changed" banner.
function GdxViewer({
  bytes,
  viewState,
  onViewStateChange,
  settings,
  onSettingsChange,
}) {
  const iframeRef = useRef(null);
  const openedBytesRef = useRef(bytes);
  const pendingBytesRef = useRef(null);
  const [srcDoc] = useState(() => buildIframeSrcDoc(viewState));
  const [failure, setFailure] = useState(null);

  const toWebview = (msg) =>
    iframeRef.current?.contentWindow?.postMessage(msg, '*');
  const reportViewState = useEffectEvent((state) => onViewStateChange?.(state));
  const reportSettings = useEffectEvent((patch) => onSettingsChange?.(patch));
  const sendSettings = useEffectEvent(() => {
    if (settings) {
      toWebview({ type: 'settings', hideSingleElementDims: true, ...settings });
    }
  });

  useEffect(() => {
    const worker = new Worker(assetUrl('gdxWorker.js'));
    let queued = []; // messages for the worker until the file is open
    const exports = new Map(); // requestId -> { fileName, chunks }
    const post = (message) =>
      queued ? queued.push(message) : worker.postMessage(message);
    const toWorker = (msg) => post({ kind: 'msg', msg });

    worker.onmessage = ({ data }) => {
      if (data.kind === 'opened') {
        queued.forEach((message) => worker.postMessage(message));
        queued = null;
      } else if (data.kind === 'open-failed') {
        worker.terminate();
        setFailure(`Couldn't open this GDX file: ${errorMessage(data)}.`);
      } else if (data.kind === 'msg') {
        const { msg } = data;
        const active = exports.get(msg.requestId);
        if (active && msg.type === 'export-chunk') {
          active.chunks.push(msg.text);
          return;
        }
        if (active && (msg.type === 'export-done' || msg.type === 'error')) {
          exports.delete(msg.requestId);
          if (msg.type === 'export-done') {
            downloadBlob(
              new Blob(active.chunks, { type: 'text/csv' }),
              active.fileName,
            );
          }
        }
        toWebview(msg);
      }
    };
    worker.onerror = () => {
      worker.terminate();
      setFailure(
        'The GDX viewer stopped unexpectedly. Reopen the file to retry.',
      );
    };
    worker.postMessage({ kind: 'open', bytes: openedBytesRef.current });
    pendingBytesRef.current = null;

    const onMessage = (event) => {
      if (event.source !== iframeRef.current?.contentWindow) {
        return;
      }
      const msg = event.data;
      switch (msg?.type) {
        case SET_STATE_MSG_TYPE:
          reportViewState(msg.state);
          return;
        case 'set-significant-digits':
          reportSettings({ significantDigits: msg.value });
          return;
        case 'export-csv':
          exports.set(msg.requestId, { fileName: msg.fileName, chunks: [] });
          toWorker({
            type: 'export-rows',
            requestId: msg.requestId,
            view: msg.view,
          });
          return;
        case 'reload':
          if (pendingBytesRef.current) {
            post({ kind: 'reload', bytes: pendingBytesRef.current });
            pendingBytesRef.current = null;
          } else {
            toWebview({
              type: 'reload-failed',
              message: 'No newer version of this file is available.',
            });
          }
          return;
        case 'ready': {
          sendSettings();
          if (pendingBytesRef.current) {
            toWebview({ type: 'file-changed' });
          }
          break;
        }
      }
      toWorker(msg);
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      worker.terminate();
    };
  }, []);

  useEffect(() => {
    sendSettings();
  }, [settings]);

  useEffect(() => {
    if (bytes === openedBytesRef.current) {
      return;
    }
    openedBytesRef.current = bytes;
    pendingBytesRef.current = bytes;
    toWebview({ type: 'file-changed' });
  }, [bytes]);

  if (failure) {
    return <div className="alert alert-danger m-3">{failure}</div>;
  }
  return (
    <iframe
      ref={iframeRef}
      title="GDX Viewer"
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      style={{ width: '100%', height: '100%', border: 'none' }}
    />
  );
}

export default GdxViewer;
