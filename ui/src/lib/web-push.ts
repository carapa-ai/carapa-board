import { Capacitor } from '@capacitor/core';
import { apiFetch } from './api';
import { API_BASE_URL } from './api-config';

// Browser Web Push (Home Screen web app on iOS included). Nothing here runs on
// a native platform: the Android app keeps Firebase and never registers the
// worker.

export type WebPushState =
  | { kind: 'server-off' }
  | { kind: 'unsupported'; iosNeedsInstall: boolean }
  | { kind: 'denied' }
  | { kind: 'off' }
  | { kind: 'on' };

interface WebConfig {
  enabled: boolean;
  publicKey: string | null;
}

const TOKEN_URL = API_BASE_URL + '/api/devices/push-token';
const WORKER_URL = '/sw.js';

// Bumped on sign-out so a sync that started under the old session stops.
let generation = 0;
let syncStarted = false;

function isBrowserOnly(): boolean {
  return !Capacitor.isNativePlatform();
}

function hasPushApis(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function isAppleMobile(): boolean {
  const ua = navigator.userAgent;
  // iPadOS 13+ reports itself as a Mac with a touch screen.
  return (
    /iPhone|iPad|iPod/.test(ua) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  );
}

function isHomeScreenApp(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

async function fetchWebConfig(): Promise<WebConfig> {
  const res = await apiFetch(API_BASE_URL + '/api/push/web-config');
  if (!res.ok) throw new Error(`web-config request failed (${res.status})`);
  const body = await res.json();
  const publicKey =
    typeof body?.publicKey === 'string' && body.publicKey
      ? body.publicKey
      : null;
  return { enabled: body?.enabled === true && publicKey !== null, publicKey };
}

function decodeKey(base64url: string): Uint8Array {
  const padded = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function sameKey(sub: PushSubscription, key: Uint8Array): boolean {
  const current = sub.options.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((b, i) => b === key[i]);
}

/** This site's worker registration, without registering one. */
async function getRegistration(): Promise<
  ServiceWorkerRegistration | undefined
> {
  return navigator.serviceWorker.getRegistration('/');
}

async function getSubscription(): Promise<PushSubscription | null> {
  const reg = await getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

async function postSubscription(sub: PushSubscription): Promise<void> {
  const res = await apiFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'web', token: JSON.stringify(sub) }),
  });
  if (res.ok) return;
  const body = await res.json().catch(() => null);
  throw new Error(
    typeof body?.error === 'string' ? body.error : `server error ${res.status}`,
  );
}

async function deleteToken(): Promise<void> {
  const res = await apiFetch(TOKEN_URL, { method: 'DELETE' });
  if (!res.ok) throw new Error(`server error ${res.status}`);
}

/** The state the "Notifications on this device" card shows. */
export async function getWebPushState(): Promise<WebPushState> {
  const config = await fetchWebConfig();
  if (!config.enabled) return { kind: 'server-off' };
  if (!hasPushApis()) {
    return {
      kind: 'unsupported',
      iosNeedsInstall: isAppleMobile() && !isHomeScreenApp(),
    };
  }
  if (Notification.permission === 'denied') return { kind: 'denied' };
  if (Notification.permission !== 'granted') return { kind: 'off' };
  return (await getSubscription()) ? { kind: 'on' } : { kind: 'off' };
}

/**
 * Turn notifications on for this browser. Call from a click. On failure every
 * earlier step is undone and the error message names the reason.
 */
export async function enableWebPush(): Promise<void> {
  if (!isBrowserOnly() || !hasPushApis()) {
    throw new Error('this browser does not support notifications');
  }
  // First await of the click: Safari only shows the prompt while the click
  // still counts as a user gesture, so no network call comes before it.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('permission was not granted');
  }

  const config = await fetchWebConfig();
  if (!config.enabled || !config.publicKey) {
    throw new Error('the server has browser notifications turned off');
  }
  const key = decodeKey(config.publicKey);

  let registration: ServiceWorkerRegistration;
  try {
    registration = await navigator.serviceWorker.register(WORKER_URL, {
      scope: '/',
    });
    await navigator.serviceWorker.ready;
  } catch (err) {
    console.warn('[web-push] service worker registration failed', err);
    throw new Error(
      'the service worker could not be registered; the board needs HTTPS with a certificate this device trusts',
    );
  }

  // A subscription made under another server key cannot be reused.
  const existing = await registration.pushManager.getSubscription();
  if (existing && !sameKey(existing, key)) await existing.unsubscribe();

  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key as BufferSource,
  });
  try {
    await postSubscription(subscription);
  } catch (err) {
    await subscription.unsubscribe().catch(() => undefined);
    throw err;
  }
}

/** Turn notifications off for this browser. */
export async function disableWebPush(): Promise<void> {
  const subscription = await getSubscription();
  await subscription?.unsubscribe();
  await deleteToken();
}

async function syncOnce(started: number): Promise<void> {
  if (!hasPushApis() || Notification.permission !== 'granted') return;
  const subscription = await getSubscription();
  if (!subscription) return;
  const config = await fetchWebConfig();
  if (started !== generation || !config.publicKey) return;
  if (!sameKey(subscription, decodeKey(config.publicKey))) {
    // The server key changed: this subscription can no longer receive pushes.
    await subscription.unsubscribe();
    await deleteToken();
    return;
  }
  await postSubscription(subscription);
}

/**
 * On app start while signed in: re-register an existing subscription (an
 * idempotent upsert) or drop one made under an older server key. At most once
 * per page load; failures are logged.
 */
export async function syncWebPush(): Promise<void> {
  if (!isBrowserOnly() || syncStarted) return;
  syncStarted = true;
  try {
    await syncOnce(generation);
  } catch (err) {
    console.warn('[web-push] subscription sync failed', err);
  }
}

/**
 * Sign-out: drop this browser's subscription so a signed-out browser no
 * longer shows the previous user's notifications. Best effort.
 */
export async function disposeWebPush(): Promise<void> {
  generation++;
  syncStarted = false;
  if (!isBrowserOnly() || !hasPushApis()) return;
  try {
    const subscription = await getSubscription();
    if (!subscription) return;
    await deleteToken().catch((err) =>
      console.warn('[web-push] token deletion failed', err),
    );
    await subscription.unsubscribe();
  } catch (err) {
    console.warn('[web-push] sign-out cleanup failed', err);
  }
}
