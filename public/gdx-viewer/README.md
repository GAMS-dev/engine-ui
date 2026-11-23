# GDX viewer

`src/components/GdxViewer.jsx` embeds the GDX viewer of the GAMS VS Code
extension (`git@git.gams.com:vscode/gams_extension.git`):

- `gdxViewer.js`, `gdxViewer.css`: the viewer UI, loaded into an iframe
- `gdxWorker.js`: the GDX session (WASM included), run as a Web Worker
- `host.js`: Engine UI's own `acquireVsCodeApi()` for the iframe

The first three come from the extension's `media/` after a production build,
currently of its `src/gdxviewer/` as of 2026-11-23. To update them, in an
extension checkout:

```
deno install && deno task package
cp media/gdxViewer.js media/gdxViewer.css media/gdxWorker.js <engine-ui>/public/gdx-viewer/
```
