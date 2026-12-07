import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('sonner')>()),
  toast: { error: toastError, success: vi.fn(), info: vi.fn() },
}));

import { logout, useAuth } from './auth';
import { useStore } from '@/store';
import {
  dispatchAppNavigateEvent,
  peekPendingAppNavigateEvent,
  peekPendingAppTabNavigation,
  requestAppTabNavigation,
} from './app-navigation';

const fetchMock = vi.fn();

beforeEach(() => {
  toastError.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  useAuth.getState().setAuth(true, true, null);
  useStore.setState({ lastProjectId: null, lastProjectUserId: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
  useStore.setState({ lastProjectId: null, lastProjectUserId: null });
});

describe('logout server-session warning', () => {
  it('clears local state and warns once when the server returns 503', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
    await logout();
    expect(useAuth.getState().authenticated).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it('clears local state and warns when the request rejects', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    await logout();
    expect(useAuth.getState().authenticated).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it('does not warn when the server ends the session', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    await logout();
    expect(useAuth.getState().authenticated).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('clears queued App tab navigation so the next account cannot inherit it', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    dispatchAppNavigateEvent({
      project_id: 'p1',
      conversation_id: 'c1',
      url: 'https://app.example.test/x',
      request_id: 'r1',
      user_id: 'u1',
    });
    requestAppTabNavigation('p1', 'c1', 'https://app.example.test/x', 'u1');
    expect(peekPendingAppNavigateEvent('p1', 'c1', 'u1')).toBeTruthy();
    expect(peekPendingAppTabNavigation('p1', 'c1', 'u1')).toBeTruthy();
    await logout();
    expect(peekPendingAppNavigateEvent('p1', 'c1', 'u1')).toBeUndefined();
    expect(peekPendingAppTabNavigation('p1', 'c1', 'u1')).toBeUndefined();
  });
});

describe('logout and the remembered start project', () => {
  it('keeps the last project owned by the signing-out user so their next sign-in finds it', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    useAuth.getState().setAuth(true, true, {
      id: 'u1',
      username: 'u1',
      role: 'user',
    });
    useStore.setState({ lastProjectId: 'p1', lastProjectUserId: 'u1' });
    await logout();
    expect(useStore.getState().lastProjectId).toBe('p1');
    expect(useStore.getState().lastProjectUserId).toBe('u1');
  });

  it('drops a remembered project owned by a different user', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    useAuth.getState().setAuth(true, true, {
      id: 'u1',
      username: 'u1',
      role: 'user',
    });
    useStore.setState({ lastProjectId: 'p1', lastProjectUserId: 'u-other' });
    await logout();
    expect(useStore.getState().lastProjectId).toBeNull();
    expect(useStore.getState().lastProjectUserId).toBeNull();
  });
});
