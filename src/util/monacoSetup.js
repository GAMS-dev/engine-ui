// Bundles Monaco instead of @monaco-editor/react's default CDN copy, which
// the app's CSP blocks (and offline installations can't reach).
import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';

// Monaco would otherwise start this worker from a blob: URL, which the CSP
// also blocks. Other workers (e.g. JSON's) are already same-origin.
self.MonacoEnvironment = {
  getWorker: (_, label) =>
    label === 'editorWorkerService' ? new EditorWorker() : undefined,
};
loader.config({ monaco });
