import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { McpConnectionsPage } from './admin.mcp-connections';
import type { McpConnectionsView } from '@/lib/api';

const api = vi.hoisted(() => ({
  fetchMcpConnections: vi.fn(),
  fetchProjects: vi.fn(),
  saveMcpService: vi.fn(),
  deleteMcpService: vi.fn(),
  startMcpLogin: vi.fn(),
  completeMcpLogin: vi.fn(),
  cancelMcpLogin: vi.fn(),
  revokeMcpConnection: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api', () => api);
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: unknown) => unknown) =>
    select({ user: { role: 'admin' } }),
}));
vi.mock('@/components/layout/page-header', () => ({
  PageHeader: ({
    title,
    children,
  }: {
    title: string;
    children?: ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      {children}
    </div>
  ),
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  createFileRoute: () => (options: Record<string, unknown>) => options,
}));

const service = (
  projects: McpConnectionsView['services'][number]['projects'],
) => ({ service: 'cloudinary', host: 'asset.example.com', projects });
const view = (
  projects: McpConnectionsView['services'][number]['projects'],
  logins: McpConnectionsView['logins'] = [],
): McpConnectionsView => ({ services: [service(projects)], logins });

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <McpConnectionsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.fetchProjects.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  Object.values(api).forEach((fn) => fn.mockReset());
});

describe('MCP connections page', () => {
  it('keeps a failed load on screen without polling until Retry', async () => {
    vi.useFakeTimers();
    try {
      api.fetchMcpConnections.mockRejectedValueOnce(new Error('relay down'));
      render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <McpConnectionsPage />
        </QueryClientProvider>,
      );
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByRole('alert').textContent).toBe('relay down');

      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(screen.getByRole('alert').textContent).toBe('relay down');
      expect(screen.queryByRole('status')).toBeNull();
      expect(api.fetchMcpConnections).toHaveBeenCalledTimes(1);

      api.fetchMcpConnections.mockResolvedValue(view([]));
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(api.fetchMcpConnections).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();

      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(api.fetchMcpConnections).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders states, failed login error codes and the empty state', async () => {
    api.fetchMcpConnections.mockResolvedValue(
      view(
        [
          { project: 'carapa', state: 'connected' },
          { project: 'other', state: 'loginRequired' },
          { project: 'broken', state: 'refreshFailed' },
        ],
        [
          {
            id: 'login-1',
            service: 'cloudinary',
            project: 'other',
            state: 'failed',
            expiresAt: 1,
            error: 'resource_mismatch',
          },
        ],
      ),
    );
    renderPage();

    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(screen.getByText('Login required')).toBeTruthy();
    expect(screen.getByText('Refresh failed')).toBeTruthy();
    expect(screen.getByText('resource_mismatch')).toBeTruthy();

    cleanup();
    api.fetchMcpConnections.mockResolvedValue({ services: [], logins: [] });
    renderPage();
    expect(
      await screen.findByText(
        'No mcp-oauth services configured in CarapaBox relay-clients.',
      ),
    ).toBeTruthy();
  });

  it('connects: polls for the sign-in link, then completes with the pasted URL', async () => {
    const pending = (state: 'starting' | 'awaitingCallback') => ({
      id: 'login-1',
      service: 'cloudinary',
      project: 'other',
      state,
      expiresAt: Date.now() + 60_000,
      ...(state === 'awaitingCallback'
        ? { authorizationUrl: 'https://auth.example.com/authorize?x=1' }
        : {}),
    });
    const rows = [{ project: 'other', state: 'loginRequired' as const }];
    api.fetchMcpConnections
      .mockResolvedValueOnce(view(rows))
      .mockResolvedValueOnce(view(rows, [pending('starting')]))
      .mockResolvedValue(view(rows, [pending('awaitingCallback')]));
    api.startMcpLogin.mockResolvedValue({ id: 'login-1' });
    api.completeMcpLogin.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(api.startMcpLogin).toHaveBeenCalledWith({
      service: 'cloudinary',
      project: 'other',
    });

    const link = await screen.findByRole(
      'link',
      { name: 'Open sign-in' },
      { timeout: 5000 },
    );
    expect(link.getAttribute('href')).toBe(
      'https://auth.example.com/authorize?x=1',
    );
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');

    const callback = 'http://127.0.0.1:33418/callback?code=abc&state=def';
    await user.type(screen.getByLabelText('Callback URL'), callback);
    await user.click(screen.getByRole('button', { name: 'Complete login' }));
    await waitFor(() =>
      expect(api.completeMcpLogin).toHaveBeenCalledWith('login-1', callback),
    );
  });

  it('token service: login card shows a token field without a sign-in link and submits the value', async () => {
    const rows = [{ project: 'other', state: 'loginRequired' as const }];
    api.fetchMcpConnections.mockResolvedValue({
      services: [{ ...service(rows), login: 'token' as const }],
      logins: [
        {
          id: 'login-1',
          service: 'cloudinary',
          project: 'other',
          state: 'awaitingCallback' as const,
          expiresAt: Date.now() + 60_000,
        },
      ],
    });
    api.completeMcpLogin.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderPage();

    const field = await screen.findByLabelText('Access token');
    expect(field.getAttribute('type')).toBe('password');
    expect(screen.queryByRole('link', { name: 'Open sign-in' })).toBeNull();
    expect(screen.queryByLabelText('Callback URL')).toBeNull();
    await user.type(field, 'secret-token');
    await user.click(screen.getByRole('button', { name: 'Save token' }));
    await waitFor(() =>
      expect(api.completeMcpLogin).toHaveBeenCalledWith(
        'login-1',
        'secret-token',
      ),
    );
    await waitFor(() => expect((field as HTMLInputElement).value).toBe(''));
  });

  it('saves a token service without OAuth fields', async () => {
    api.fetchProjects.mockResolvedValue([
      { id: 'carapa', name: 'Carapa', folder: 'carapa' },
    ]);
    api.fetchMcpConnections.mockResolvedValue({ services: [], logins: [] });
    api.saveMcpService.mockResolvedValue({ service: 'brain' });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Add service' }),
    );
    await user.type(screen.getByLabelText('Name'), 'brain');
    await user.type(screen.getByLabelText('URL'), 'https://brain.test/mcp');
    await user.click(screen.getByRole('button', { name: 'Select projects' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Carapa' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    await user.type(screen.getByLabelText('Client ID'), 'cid-1');
    await user.click(screen.getByRole('combobox', { name: 'Sign-in method' }));
    await user.click(screen.getByRole('option', { name: 'Access token' }));
    expect(screen.queryByLabelText('Client ID')).toBeNull();
    expect(
      screen.getByRole('checkbox', {
        name: 'Ask the user to confirm actions this service requests',
      }),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveMcpService).toHaveBeenCalledWith(
        'brain',
        {
          url: 'https://brain.test/mcp',
          projects: ['carapa'],
          mediateElicitation: false,
          login: 'token',
        },
        { createOnly: true },
      ),
    );
  });

  it('revokes only after confirmation and cancels a pending login', async () => {
    api.fetchMcpConnections.mockResolvedValue(
      view(
        [
          { project: 'carapa', state: 'connected' },
          { project: 'other', state: 'loginRequired' },
        ],
        [
          {
            id: 'login-2',
            service: 'cloudinary',
            project: 'other',
            state: 'starting',
            expiresAt: Date.now() + 60_000,
          },
        ],
      ),
    );
    api.revokeMcpConnection.mockResolvedValue({ ok: true });
    api.cancelMcpLogin.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(api.revokeMcpConnection).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm revoke' }));
    await waitFor(() =>
      expect(api.revokeMcpConnection).toHaveBeenCalledWith({
        service: 'cloudinary',
        project: 'carapa',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Cancel login' }));
    await waitFor(() =>
      expect(api.cancelMcpLogin).toHaveBeenCalledWith('login-2'),
    );
  });

  it('shows Edit/Remove for admin services, host label for operator services, and supports edit/remove', async () => {
    api.fetchProjects.mockResolvedValue([
      { id: 'carapa', name: 'Carapa', folder: 'carapa' },
      { id: 'other', name: 'Other', folder: 'other' },
    ]);
    api.fetchMcpConnections.mockResolvedValue({
      services: [
        {
          service: 'linear',
          host: 'mcp.linear.app',
          source: 'admin',
          url: 'https://mcp.linear.app/mcp',
          authHosts: ['auth.linear.app'],
          clientId: 'cid-1',
          scopes: ['read', 'write'],
          projects: [{ project: 'carapa', state: 'connected' }],
        },
        {
          service: 'host_svc',
          host: 'host.example.com',
          source: 'operator',
          mediateElicitation: true,
          projects: [{ project: 'carapa', state: 'loginRequired' }],
        },
        {
          service: 'host_disabled',
          host: 'disabled.example.com',
          source: 'operator',
          mediateElicitation: false,
          projects: [],
        },
      ],
      logins: [],
    });
    api.deleteMcpService.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderPage();

    const adminCard = (await screen.findByText('linear')).closest(
      '[data-ui="mcp-service"]',
    ) as HTMLElement;
    const operatorCard = screen
      .getByText('host_svc')
      .closest('[data-ui="mcp-service"]') as HTMLElement;

    expect(
      within(adminCard).getByRole('button', { name: 'Edit' }),
    ).toBeTruthy();
    expect(
      within(adminCard).getByRole('button', { name: 'Remove' }),
    ).toBeTruthy();
    expect(within(adminCard).queryByText('Configured on the host')).toBeNull();

    expect(
      within(operatorCard).getByText('Configured on the host'),
    ).toBeTruthy();
    const operatorSwitch = within(operatorCard).getByRole('checkbox', {
      name: 'Ask the user to confirm actions this service requests',
    });
    expect(operatorSwitch.getAttribute('aria-checked')).toBe('true');
    expect(operatorSwitch.hasAttribute('disabled')).toBe(true);
    const disabledOperatorCard = screen
      .getByText('host_disabled')
      .closest('[data-ui="mcp-service"]') as HTMLElement;
    const disabledOperatorSwitch = within(disabledOperatorCard).getByRole(
      'checkbox',
      { name: 'Ask the user to confirm actions this service requests' },
    );
    expect(disabledOperatorSwitch.getAttribute('aria-checked')).toBe('false');
    expect(disabledOperatorSwitch.hasAttribute('disabled')).toBe(true);
    await user.click(operatorSwitch);
    await user.click(disabledOperatorSwitch);
    expect(operatorSwitch.getAttribute('aria-checked')).toBe('true');
    expect(disabledOperatorSwitch.getAttribute('aria-checked')).toBe('false');
    expect(api.saveMcpService).not.toHaveBeenCalled();
    expect(
      within(operatorCard).queryByRole('button', { name: 'Edit' }),
    ).toBeNull();
    expect(
      within(operatorCard).queryByRole('button', { name: 'Remove' }),
    ).toBeNull();

    // Edit opens dialog with read-only name and prefilled values
    await user.click(within(adminCard).getByRole('button', { name: 'Edit' }));
    const nameInput = screen.getByLabelText('Name') as HTMLInputElement;
    expect(nameInput.value).toBe('linear');
    expect(nameInput.readOnly).toBe(true);
    expect((screen.getByLabelText('URL') as HTMLInputElement).value).toBe(
      'https://mcp.linear.app/mcp',
    );
    expect((screen.getByLabelText('Client ID') as HTMLInputElement).value).toBe(
      'cid-1',
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    // Remove asks for confirmation then calls DELETE
    await user.click(within(adminCard).getByRole('button', { name: 'Remove' }));
    expect(api.deleteMcpService).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Remove service' }));
    await waitFor(() =>
      expect(api.deleteMcpService).toHaveBeenCalledWith('linear'),
    );
  });

  it('adds a service via the dialog and submits PUT with entered fields', async () => {
    api.fetchProjects.mockResolvedValue([
      { id: 'carapa', name: 'Carapa', folder: 'carapa' },
      { id: 'docs', name: 'Docs', folder: 'docs' },
    ]);
    api.fetchMcpConnections.mockResolvedValue({ services: [], logins: [] });
    api.saveMcpService
      .mockRejectedValueOnce(new Error('Service already exists'))
      .mockResolvedValueOnce({ service: 'linear' });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Add service' }),
    );
    await user.type(screen.getByLabelText('Name'), 'linear');
    await user.type(screen.getByLabelText('URL'), 'https://mcp.linear.app/mcp');
    await user.click(screen.getByRole('button', { name: 'Select projects' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Carapa' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Ask the user to confirm actions this service requests',
      }),
    );
    await user.type(screen.getByLabelText('Auth hosts'), 'auth.linear.app');
    await user.type(screen.getByLabelText('Client ID'), 'cid-1');
    await user.type(
      screen.getByLabelText('Scopes'),
      'records:read,export write',
    );

    // First save fails → error shown inline
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(
      'Service already exists',
    );

    // Retry succeeds → calls PUT with entered fields (preserving commas in scopes)
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveMcpService).toHaveBeenLastCalledWith(
        'linear',
        {
          url: 'https://mcp.linear.app/mcp',
          projects: ['carapa'],
          mediateElicitation: true,
          authHosts: ['auth.linear.app'],
          clientId: 'cid-1',
          scopes: ['records:read,export', 'write'],
        },
        { createOnly: true },
      ),
    );
  });

  it('blocks silent replacement in Add on name collision and blocks Edit if the service was removed', async () => {
    api.fetchProjects.mockResolvedValue([
      { id: 'carapa', name: 'Carapa', folder: 'carapa' },
      { id: 'docs', name: 'Docs', folder: 'docs' },
    ]);
    const existingLinear = {
      service: 'linear',
      host: 'mcp.linear.app',
      source: 'admin' as const,
      url: 'https://mcp.linear.app/mcp',
      scopes: ['records:read,export'],
      projects: [{ project: 'carapa', state: 'connected' as const }],
    };
    const withLinear: McpConnectionsView = {
      services: [existingLinear],
      logins: [],
    };
    api.fetchMcpConnections.mockResolvedValue(withLinear);
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('linear');

    // Add with an existing admin service name warns and blocks Save
    await user.click(screen.getByRole('button', { name: 'Add service' }));
    await user.type(screen.getByLabelText('Name'), 'linear');
    await user.type(
      screen.getByLabelText('URL'),
      'https://other.example.com/mcp',
    );
    await user.click(screen.getByRole('button', { name: 'Select projects' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Docs' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alert').textContent).toContain('already exists');
    expect(
      (screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(api.saveMcpService).not.toHaveBeenCalled();

    // Clicking "Edit linear" switches to Edit with prefilled values
    await user.click(screen.getByRole('button', { name: 'Edit linear' }));
    expect((screen.getByLabelText('URL') as HTMLInputElement).value).toBe(
      'https://mcp.linear.app/mcp',
    );
    expect((screen.getByLabelText('Scopes') as HTMLInputElement).value).toBe(
      'records:read,export',
    );

    // Next poll reports the service was removed → Save is blocked with alert
    api.fetchMcpConnections.mockResolvedValue({ services: [], logins: [] });
    await waitFor(
      () => {
        expect(screen.getByRole('alert').textContent).toContain('was removed');
        expect(
          (screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement)
            .disabled,
        ).toBe(true);
      },
      { timeout: 5000 },
    );
    expect(api.saveMcpService).not.toHaveBeenCalled();
  });

  it('keeps Add Save blocked while the service list is loading or failed and retries inside the dialog', async () => {
    api.fetchProjects.mockResolvedValue([
      { id: 'carapa', name: 'Carapa', folder: 'carapa' },
    ]);
    let resolveInitial!: (v: McpConnectionsView) => void;
    api.fetchMcpConnections.mockImplementationOnce(
      () =>
        new Promise<McpConnectionsView>((resolve) => {
          resolveInitial = resolve;
        }),
    );
    const user = userEvent.setup();
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <McpConnectionsPage />
      </QueryClientProvider>,
    );

    // Open Add while service list is still loading → Save stays blocked
    await user.click(screen.getByRole('button', { name: 'Add service' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'linear');
    await user.type(
      within(dialog).getByLabelText('URL'),
      'https://other.example.com/mcp',
    );
    await user.click(
      within(dialog).getByRole('button', { name: 'Select projects' }),
    );
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Carapa' }));
    await user.keyboard('{Escape}');
    expect(within(dialog).getByRole('status').textContent).toContain(
      'Checking existing services',
    );
    expect(
      (
        within(dialog).getByRole('button', {
          name: 'Save',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    // Resolve initial load with existing `linear` → collision warning blocks Save
    await act(async () => {
      resolveInitial({
        services: [
          {
            service: 'linear',
            host: 'mcp.linear.app',
            source: 'admin',
            url: 'https://mcp.linear.app/mcp',
            projects: [{ project: 'carapa', state: 'connected' }],
          },
        ],
        logins: [],
      });
    });
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'already exists',
    );
    expect(
      (
        within(dialog).getByRole('button', {
          name: 'Save',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(api.saveMcpService).not.toHaveBeenCalled();

    // Initial load failure → Save stays blocked and dialog offers Retry
    cleanup();
    api.fetchMcpConnections.mockRejectedValueOnce(new Error('relay down'));
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <McpConnectionsPage />
      </QueryClientProvider>,
    );
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Add service' }));
    const failDialog = screen.getByRole('dialog');
    await user.type(within(failDialog).getByLabelText('Name'), 'newsvc');
    await user.type(
      within(failDialog).getByLabelText('URL'),
      'https://new.example.com/mcp',
    );
    await user.click(
      within(failDialog).getByRole('button', { name: 'Select projects' }),
    );
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Carapa' }));
    await user.keyboard('{Escape}');
    expect(within(failDialog).getByRole('alert').textContent).toContain(
      'Could not verify existing services',
    );
    expect(
      (
        within(failDialog).getByRole('button', {
          name: 'Save',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    // Retry inside dialog succeeds → Save unlocks and submits PUT
    api.fetchMcpConnections.mockResolvedValue({ services: [], logins: [] });
    api.saveMcpService.mockResolvedValue({ service: 'newsvc' });
    await user.click(within(failDialog).getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(
        (
          within(failDialog).getByRole('button', {
            name: 'Save',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    await user.click(within(failDialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveMcpService).toHaveBeenCalledWith(
        'newsvc',
        {
          url: 'https://new.example.com/mcp',
          projects: ['carapa'],
          mediateElicitation: false,
        },
        { createOnly: true },
      ),
    );
  });
});
