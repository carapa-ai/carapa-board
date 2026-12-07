import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType } from 'react';
import { Route } from './index';
import { useStore } from '@/store';
import type { Project } from '@/types';

const fetchProjects = vi.hoisted(() => vi.fn());
const fetchConfig = vi.hoisted(() => vi.fn());
const navigateCalls = vi.hoisted(
  () => [] as { to: string; params: Record<string, string> }[],
);
const authState = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
}));

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => options,
  Navigate: (props: { to: string; params: Record<string, string> }) => {
    navigateCalls.push(props);
    return null;
  },
}));
vi.mock('@/lib/api', () => ({
  fetchProjects,
  fetchConfig,
  cachedProjects: () => undefined,
}));
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (state: { user: { id: string } | null }) => unknown) =>
    select(authState),
}));

const IndexPage = (Route as unknown as { component: ComponentType }).component;

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <IndexPage />
    </QueryClientProvider>,
  );
}

function proj(id: string, extra: Partial<Project> = {}): Project {
  return { id, name: id, folder: id, ...extra };
}

/** Render the page and resolve with the project id the index route redirects to. */
async function renderForRedirect(projects: Project[]): Promise<string> {
  fetchProjects.mockResolvedValue(projects);
  fetchConfig.mockResolvedValue({ enableKanban: true, enableChat: true });
  renderPage();
  await vi.waitFor(() => expect(navigateCalls.length).toBeGreaterThan(0));
  return navigateCalls[navigateCalls.length - 1].params.projectId;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  navigateCalls.length = 0;
  authState.user = { id: 'u1' };
  useStore.setState({ lastProjectId: null, lastProjectUserId: null });
});

describe('index page query errors', () => {
  it('shows the config error with Retry instead of the loading spinner', async () => {
    fetchProjects.mockResolvedValue([]);
    fetchConfig.mockRejectedValueOnce(new Error('config boom'));
    renderPage();
    expect(await screen.findByText('config boom')).toBeTruthy();
    expect(screen.queryByText('Loading projects...')).toBeNull();
    fetchConfig.mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No projects found')).toBeTruthy();
    expect(fetchConfig).toHaveBeenCalledTimes(2);
  });

  it('shows the projects error with Retry instead of "No projects found"', async () => {
    fetchConfig.mockResolvedValue({});
    fetchProjects.mockRejectedValueOnce(new Error('projects boom'));
    renderPage();
    expect(await screen.findByText('projects boom')).toBeTruthy();
    expect(screen.queryByText('No projects found')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

describe('index page start project selection', () => {
  it('opens the remembered last project of the signed-in user', async () => {
    useStore.setState({ lastProjectId: 'beta', lastProjectUserId: 'u1' });
    const target = await renderForRedirect([proj('alpha'), proj('beta')]);
    expect(target).toBe('beta');
  });

  it('ignores a remembered project owned by a different user', async () => {
    useStore.setState({
      lastProjectId: 'secret',
      lastProjectUserId: 'u-other',
    });
    const target = await renderForRedirect([
      proj('alpha', { order: 0 }),
      proj('secret', { order: 1 }),
    ]);
    expect(target).toBe('alpha');
  });

  it('ignores a remembered project that is no longer accessible', async () => {
    useStore.setState({ lastProjectId: 'gone', lastProjectUserId: 'u1' });
    const target = await renderForRedirect([proj('alpha')]);
    expect(target).toBe('alpha');
  });

  it("opens the current user's own main project when there is no last project", async () => {
    const target = await renderForRedirect([
      proj('zeta', { order: 0 }),
      proj('alpha', { order: 1 }),
      proj('main', { order: 5, isMain: true, userId: 'u1' }),
    ]);
    expect(target).toBe('main');
  });

  it("does not open another user's main project", async () => {
    // other-main is isMain but belongs to u2; it must not be preferred over
    // the first running project in tree order.
    const target = await renderForRedirect([
      proj('mine', { order: 1 }),
      proj('other-main', { order: 5, isMain: true, userId: 'u2' }),
    ]);
    expect(target).toBe('mine');
  });

  it('opens the first running project in tree order, not a child with a lower order', async () => {
    // The flat server sort would put admin-backend (order 0) first; tree
    // order lists the roots before their children.
    const target = await renderForRedirect([
      proj('admin-backend', { parentId: 'payments', order: 0 }),
      proj('payments', { order: 3 }),
      proj('zeta', { order: 1 }),
    ]);
    expect(target).toBe('zeta');
  });

  it('skips paused and stopped projects earlier in tree order', async () => {
    const target = await renderForRedirect([
      proj('paused-root', { order: 0, settings: { status: 'paused' } }),
      proj('stopped-root', { order: 1, settings: { status: 'stopped' } }),
      proj('live-root', { order: 2 }),
    ]);
    expect(target).toBe('live-root');
  });

  it('falls back to the first project in tree order when none is running', async () => {
    const target = await renderForRedirect([
      proj('b-root', { order: 1, settings: { status: 'paused' } }),
      proj('a-root', { order: 0, settings: { status: 'stopped' } }),
      proj('a-child', {
        parentId: 'a-root',
        order: 0,
        settings: { status: 'paused' },
      }),
    ]);
    expect(target).toBe('a-root');
  });
});

describe('last project across re-login (resetForLogout)', () => {
  // finishLogin and logout both call resetForLogout with the acting user's
  // id: the same user keeps the remembered project across sign-out and
  // re-login, any other account drops it.
  it('keeps the last project when the same user signs back in', () => {
    useStore.setState({ lastProjectId: 'p1', lastProjectUserId: 'u1' });
    useStore.getState().resetForLogout('u1');
    expect(useStore.getState().lastProjectId).toBe('p1');
    expect(useStore.getState().lastProjectUserId).toBe('u1');
  });

  it('clears the last project when a different user signs in', () => {
    useStore.setState({ lastProjectId: 'p1', lastProjectUserId: 'u1' });
    useStore.getState().resetForLogout('u2');
    expect(useStore.getState().lastProjectId).toBeNull();
    expect(useStore.getState().lastProjectUserId).toBeNull();
  });

  it('clears the last project when no acting user id is passed', () => {
    useStore.setState({ lastProjectId: 'p1', lastProjectUserId: 'u1' });
    useStore.getState().resetForLogout();
    expect(useStore.getState().lastProjectId).toBeNull();
    expect(useStore.getState().lastProjectUserId).toBeNull();
  });
});
