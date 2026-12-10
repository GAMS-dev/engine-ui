import '@testing-library/jest-dom';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import axios from 'axios';
import { AllProvidersWrapperDefault } from './utils/testUtils';
import AlertContext from '../contexts/AlertContext';

import InstancePoolsActionsButtonGroup from '../components/InstancePoolsActionsButtonGroup';

vi.mock('axios');

describe('InstancePoolsActionsButtonGroup', () => {
  it('renders InstancePoolsActionsButtonGroup correctly', async () => {
    render(<InstancePoolsActionsButtonGroup />, {
      wrapper: AllProvidersWrapperDefault,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(
      screen.getByText(/Are you sure you want to remove the instance/),
    ).toBeInTheDocument();
  });

  it('shows "Shutting down..." and hides actions while a pool is canceling', () => {
    render(
      <InstancePoolsActionsButtonGroup
        isPool={true}
        poolIsCanceling={true}
        hasPoolWritePerm={true}
        instancePoolsEnabled={true}
        poolSettings={{ size: 2, min_size: 2, max_size: 2 }}
      />,
      {
        wrapper: AllProvidersWrapperDefault,
      },
    );
    expect(screen.getByText('Shutting down...')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Edit' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Delete' }),
    ).not.toBeInTheDocument();
  });

  it('does not show Edit or Delete without write permission', () => {
    render(
      <InstancePoolsActionsButtonGroup
        isPool={true}
        poolIsCanceling={false}
        instancePoolsEnabled={true}
        hasPoolWritePerm={false}
        poolSettings={{ size: 2, min_size: 2, max_size: 2 }}
      />,
      {
        wrapper: AllProvidersWrapperDefault,
      },
    );
    expect(
      screen.queryByRole('button', { name: 'Edit' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Delete' }),
    ).not.toBeInTheDocument();
  });

  it('opens the Edit dialog with the current settings prefilled, then updates the pool successfully', async () => {
    axios.put.mockResolvedValueOnce({ status: 200 });
    const setRefresh = vi.fn();
    const setAlertMsg = vi.fn();

    render(
      <AlertContext.Provider value={['', setAlertMsg]}>
        <InstancePoolsActionsButtonGroup
          label="pool-1"
          server="testserver"
          isPool={true}
          poolIsCanceling={false}
          instancePoolsEnabled={true}
          hasPoolWritePerm={true}
          poolSettings={{
            size: 2,
            min_size: 0,
            max_size: 4,
            idle_timeout: 10,
            scale_up_queue_length: 0,
            scale_up_delay: 1,
          }}
          setRefresh={setRefresh}
        />
      </AlertContext.Provider>,
      {
        wrapper: AllProvidersWrapperDefault,
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('Update Instance Pool')).toBeInTheDocument();
    expect(screen.getByLabelText('Smart pool')).toBeChecked();
    expect(screen.getByLabelText('Size').value).toEqual('2');
    expect(screen.getByLabelText('Maximum Size').value).toEqual('4');

    fireEvent.change(screen.getByLabelText('Maximum Size'), {
      target: { value: '7' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() =>
      expect(axios.put).toHaveBeenCalledWith('testserver/usage/pools', {
        label: 'pool-1',
        max_size: '7',
      }),
    );
    expect(setAlertMsg).toHaveBeenCalledWith(
      'success:Instance pool updated successfully.',
    );
    expect(setRefresh.mock.calls[0][0](1)).toBe(2);
    await waitFor(() =>
      expect(
        screen.queryByText('Update Instance Pool'),
      ).not.toBeInTheDocument(),
    );
  });

  it('pins a pool to its size when Smart pool is turned off', async () => {
    axios.put.mockResolvedValueOnce({ status: 200 });

    render(
      <InstancePoolsActionsButtonGroup
        label="pool-1"
        server="testserver"
        isPool={true}
        poolIsCanceling={false}
        instancePoolsEnabled={true}
        hasPoolWritePerm={true}
        poolSettings={{
          size: 2,
          min_size: 0,
          max_size: 4,
          idle_timeout: 10,
          scale_up_queue_length: 0,
          scale_up_delay: 1,
        }}
        setRefresh={vi.fn()}
      />,
      {
        wrapper: AllProvidersWrapperDefault,
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByLabelText('Smart pool'));
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() =>
      expect(axios.put).toHaveBeenCalledWith('testserver/usage/pools', {
        label: 'pool-1',
        min_size: 2,
        max_size: 2,
        idle_timeout: 0,
        scale_up_delay: 0,
      }),
    );
  });

  describe('editing a smart pool', () => {
    const smartPool = {
      size: 2,
      min_size: 1,
      max_size: 4,
      idle_timeout: 10,
      scale_up_queue_length: 0,
      scale_up_delay: 1,
    };
    const renderSmartPool = (poolSettings = smartPool) => (
      <InstancePoolsActionsButtonGroup
        label="pool-1"
        server="testserver"
        isPool={true}
        poolIsCanceling={false}
        instancePoolsEnabled={true}
        hasPoolWritePerm={true}
        poolSettings={poolSettings}
        setRefresh={vi.fn()}
      />
    );

    it('closes without a request when nothing changed', async () => {
      render(renderSmartPool(), { wrapper: AllProvidersWrapperDefault });
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      fireEvent.click(screen.getByRole('button', { name: 'Update' }));

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(axios.put).not.toHaveBeenCalled();
    });

    it("doesn't send back values refreshed while the dialog was open", async () => {
      axios.put.mockResolvedValueOnce({ status: 200 });
      const { rerender } = render(renderSmartPool(), {
        wrapper: AllProvidersWrapperDefault,
      });
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      // The pool scaled itself meanwhile.
      rerender(renderSmartPool({ ...smartPool, size: 3 }));
      fireEvent.click(
        screen.getByRole('button', { name: /Advanced Settings/i }),
      );
      fireEvent.change(screen.getByLabelText(/Idle Timeout/i), {
        target: { value: '30' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Update' }));

      await waitFor(() =>
        expect(axios.put).toHaveBeenCalledWith('testserver/usage/pools', {
          label: 'pool-1',
          idle_timeout: '30',
        }),
      );
    });
  });

  it('turns a pinned pool smart with the defaults for its size', async () => {
    axios.put.mockResolvedValueOnce({ status: 200 });
    render(
      <InstancePoolsActionsButtonGroup
        label="pool-1"
        server="testserver"
        isPool={true}
        poolIsCanceling={false}
        instancePoolsEnabled={true}
        hasPoolWritePerm={true}
        poolSettings={{
          size: 2,
          min_size: 2,
          max_size: 2,
          idle_timeout: 0,
          scale_up_queue_length: 0,
          scale_up_delay: 0,
        }}
        setRefresh={vi.fn()}
      />,
      { wrapper: AllProvidersWrapperDefault },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByLabelText('Smart pool'));

    expect(screen.getByLabelText('Minimum Size')).toHaveValue(null);
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() =>
      expect(axios.put).toHaveBeenCalledWith('testserver/usage/pools', {
        label: 'pool-1',
        min_size: 1,
        max_size: 4,
        idle_timeout: 10,
        scale_up_delay: 1,
      }),
    );
  });

  it("doesn't send a maximum size smaller than the size", async () => {
    render(
      <InstancePoolsActionsButtonGroup
        label="pool-1"
        server="testserver"
        isPool={true}
        poolIsCanceling={false}
        instancePoolsEnabled={true}
        hasPoolWritePerm={true}
        poolSettings={{ size: 2, min_size: 1, max_size: 4 }}
      />,
      { wrapper: AllProvidersWrapperDefault },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Size'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    expect(
      await screen.findByText("Maximum Size can't be smaller than Size."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Maximum Size').className).toContain(
      'is-invalid',
    );
    expect(axios.put).not.toHaveBeenCalled();
  });

  it('marks the fields the API rejects when updating a pool', async () => {
    axios.put.mockRejectedValueOnce({
      response: {
        data: {
          message: 'Input payload validation failed',
          errors: { size: 'out of range', min_size: 'too large' },
        },
      },
    });

    render(
      <InstancePoolsActionsButtonGroup
        label="pool-1"
        server="testserver"
        isPool={true}
        poolIsCanceling={false}
        instancePoolsEnabled={true}
        hasPoolWritePerm={true}
        poolSettings={{ size: 1, min_size: 1, max_size: 2 }}
      />,
      { wrapper: AllProvidersWrapperDefault },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() =>
      expect(
        screen.getByText('Problems updating instance pool.'),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText('out of range')).toBeInTheDocument();
    expect(screen.getByText('too large')).toBeInTheDocument();
    expect(screen.getByLabelText('Size').className).toContain('is-invalid');
    expect(screen.getByLabelText('Minimum Size').className).toContain(
      'is-invalid',
    );
  });

  it('shows update error messages, including the 403/404-specific one, and keeps the dialog open', async () => {
    axios.put.mockRejectedValueOnce(
      Object.assign(new Error('forbidden'), { response: { status: 404 } }),
    );

    render(
      <InstancePoolsActionsButtonGroup
        label="pool-1"
        server="testserver"
        isPool={true}
        poolIsCanceling={false}
        instancePoolsEnabled={true}
        hasPoolWritePerm={true}
        poolSettings={{ size: 2, min_size: 2, max_size: 2 }}
      />,
      {
        wrapper: AllProvidersWrapperDefault,
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() =>
      expect(
        screen.getByText(
          'Problems updating instance pool. Error message: You are not allowed to update this instance pool.',
        ),
      ).toBeInTheDocument(),
    );

    // The dialog stayed open on error, so a second, non-404 failure can be
    // exercised against the very same modal instance without another render.
    axios.put.mockRejectedValueOnce(
      Object.assign(new Error('Test error'), { response: { status: 500 } }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() =>
      expect(
        screen.getByText(
          'Problems updating instance pool. Error message: Test error.',
        ),
      ).toBeInTheDocument(),
    );
  });

  it('removes a plain instance (not a pool) using the instances endpoint', async () => {
    axios.delete.mockResolvedValueOnce({ status: 200 });
    const setRefresh = vi.fn();

    render(
      <InstancePoolsActionsButtonGroup
        label="instance-1"
        server="testserver"
        isPool={false}
        setRefresh={setRefresh}
      />,
      {
        wrapper: AllProvidersWrapperDefault,
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: /Remove Instance/ }));

    await waitFor(() =>
      expect(axios.delete).toHaveBeenCalledWith('testserver/usage/instances', {
        params: { label: 'instance-1' },
      }),
    );
    expect(setRefresh).toHaveBeenCalled();
  });

  it('shows a generic error message when removing a plain instance fails', async () => {
    axios.delete.mockRejectedValueOnce(new Error('Test error'));

    render(
      <InstancePoolsActionsButtonGroup
        label="instance-1"
        server="testserver"
        isPool={false}
        setRefresh={vi.fn()}
      />,
      {
        wrapper: AllProvidersWrapperDefault,
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: /Remove Instance/ }));

    await waitFor(() =>
      expect(
        screen.getByText(
          'Problems deleting instance. Error message: Test error.',
        ),
      ).toBeInTheDocument(),
    );
  });

  it('removes an instance pool using the pools endpoint', async () => {
    axios.delete.mockResolvedValueOnce({ status: 200 });
    const setRefresh = vi.fn();

    render(
      <InstancePoolsActionsButtonGroup
        label="pool-1"
        server="testserver"
        isPool={true}
        poolIsCanceling={false}
        hasPoolWritePerm={true}
        setRefresh={setRefresh}
      />,
      {
        wrapper: AllProvidersWrapperDefault,
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove Instance Pool' }),
    );

    await waitFor(() =>
      expect(axios.delete).toHaveBeenCalledWith('testserver/usage/pools', {
        params: { label: 'pool-1' },
      }),
    );
    expect(setRefresh).toHaveBeenCalled();
  });

  it('shows deletion error messages, including the 403/404-specific one, and keeps the dialog open', async () => {
    axios.delete.mockRejectedValueOnce(
      Object.assign(new Error('forbidden'), { response: { status: 404 } }),
    );

    render(
      <InstancePoolsActionsButtonGroup
        label="pool-1"
        server="testserver"
        isPool={true}
        poolIsCanceling={false}
        hasPoolWritePerm={true}
        setRefresh={vi.fn()}
      />,
      {
        wrapper: AllProvidersWrapperDefault,
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove Instance Pool' }),
    );

    await waitFor(() =>
      expect(
        screen.getByText(
          'Problems deleting instance pool. Error message: You are not allowed to delete this instance pool.',
        ),
      ).toBeInTheDocument(),
    );

    // Same modal instance, second failure without the 404 special-case.
    axios.delete.mockRejectedValueOnce(
      Object.assign(new Error('Test error'), { response: { status: 500 } }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove Instance Pool' }),
    );

    await waitFor(() =>
      expect(
        screen.getByText(
          'Problems deleting instance pool. Error message: Test error.',
        ),
      ).toBeInTheDocument(),
    );
  });
});
