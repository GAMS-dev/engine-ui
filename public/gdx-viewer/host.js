// acquireVsCodeApi() for the GDX viewer iframe: messages go to the parent
// (src/components/GdxViewer.jsx), which also persists the state.
(() => {
  let state = JSON.parse(
    document.getElementById('gdx-viewer-state').textContent,
  );
  window.acquireVsCodeApi = () => ({
    postMessage: (msg) => parent.postMessage(msg, '*'),
    getState: () => state,
    setState: (next) => {
      state = next;
      parent.postMessage({ type: '__gdxSetState', state: next }, '*');
    },
  });
})();
