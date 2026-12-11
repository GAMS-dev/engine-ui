const runtimeConfig = window.__RUNTIME_CONFIG__ ?? {};

export function getEngineUrl() {
  return runtimeConfig.ENGINE_URL || import.meta.env.VITE_ENGINE_URL || '/api';
}

export function getBaseUrl() {
  return runtimeConfig.BASE_URL || '/';
}

// Without the trailing slash, so the router also matches the mount path
// without it (e.g. /engine for /engine/).
export function getRouterBasename() {
  return getBaseUrl().replace(/\/+$/, '') || '/';
}
