import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { AllProvidersWrapperDefault } from './utils/testUtils';

import Layout from '../components/Layout';
import axios from 'axios';

vi.mock('axios');
vi.mock('../components/ModelFileEditorPage', async () => {
  const { useParams } = await import('react-router');
  const ModelFileEditorPage = () => (
    <div>Model editor {useParams().modelname}</div>
  );
  return { default: ModelFileEditorPage };
});

describe('Layout', () => {
  beforeEach(() => {
    axios.get.mockImplementation((url) => {
      switch (url) {
        case 'testserver/licenses/engine':
          return Promise.resolve({
            status: 200,
            data: {
              license: null,
              expiration_date: null,
              usi: 'usiToken1234',
            },
          });
        default:
          return Promise.reject(new Error('not found'));
      }
    });
  });

  it('renders Layout correctly', async () => {
    render(<Layout />, {
      wrapper: AllProvidersWrapperDefault,
    });
    await waitFor(() => screen.findByText('No license'));
  });

  it('collapses the sidebar only on editor routes', async () => {
    const renderAt = (path) =>
      render(<Layout />, {
        wrapper: ({ children }) => (
          <AllProvidersWrapperDefault options={{ initialEntries: [path] }}>
            {children}
          </AllProvidersWrapperDefault>
        ),
      });
    const sidebar = (container) =>
      container.querySelector('.sidebar-container');

    const editor = renderAt('/models/global/drafts/d1/editor');
    expect(await screen.findByText('Model editor')).toBeInTheDocument();
    expect(sidebar(editor.container)).toHaveClass('collapsed');
    editor.unmount();

    const models = renderAt('/models/global/mymodel');
    expect(sidebar(models.container)).not.toHaveClass('collapsed');
    models.unmount();

    // Not mistaken for the new-model editor.
    renderAt('/models/global/new/editor');
    expect(await screen.findByText('Model editor new')).toBeInTheDocument();
  });
});
