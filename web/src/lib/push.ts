import { api } from './api';
import { t } from './i18n';

// Bazaar alerts for a closed app: the phone's own push service, asked only after the person taps "yes".
export const pushSupported = () =>
  typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  && window.isSecureContext && Notification.permission !== 'denied';

const keyBytes = (b64url: string) => {
  const s = atob(b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

export async function enablePush(): Promise<string> {
  if (!pushSupported()) throw new Error(t('Notifications do not work in this phone\'s browser.'));
  if ((await Notification.requestPermission()) !== 'granted') throw new Error(t('Notification permission was not given.'));
  const { key } = await api<{ key: string | null }>('/api/push/key');
  if (!key) throw new Error(t('Notifications are not on yet.'));
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const subscription = (await reg.pushManager.getSubscription())
    || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  const out = await api<{ ok: boolean; message?: string; error?: string }>('/api/push/subscribe', { method: 'POST', body: { subscription: subscription.toJSON() } });
  if (!out.ok) throw new Error(out.error || t('Could not turn on notifications.'));
  return out.message || t('Notifications on.');
}

// On sign-out: this phone stops getting the business's alerts.
export async function disablePush() {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration('/sw.js').catch(() => undefined);
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  if (!sub) return;
  await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}
