import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { BrowserRouter, Routes, Route } from 'react-router';

const loadWithBaseUrl = async (baseUrl) => {
  window.__RUNTIME_CONFIG__ = { BASE_URL: baseUrl };
  vi.resetModules();
  return import('../util/runtimeConfig');
};

describe('getRouterBasename', () => {
  afterEach(() => {
    delete window.__RUNTIME_CONFIG__;
    window.history.replaceState(null, '', '/');
  });

  it.each([
    ['/engine/', '/engine'],
    ['/', '/'],
    [undefined, '/'],
  ])('turns BASE_URL %s into %s', async (baseUrl, basename) => {
    const { getRouterBasename } = await loadWithBaseUrl(baseUrl);
    expect(getRouterBasename()).toBe(basename);
  });

  it.each(['/engine', '/engine/', '/engine/models'])(
    'lets the router match %s when mounted at /engine/',
    async (path) => {
      const { getRouterBasename } = await loadWithBaseUrl('/engine/');
      window.history.replaceState(null, '', path);
      render(
        <BrowserRouter basename={getRouterBasename()}>
          <Routes>
            <Route path="*" element={<p>rendered</p>} />
          </Routes>
        </BrowserRouter>,
      );
      expect(screen.getByText('rendered')).toBeInTheDocument();
    },
  );
});
