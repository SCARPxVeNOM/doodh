import { storage } from './format';

let businessId: string | undefined;
export const privateBusinessActive = () => Boolean(businessId);
export function setBusinessContext(value?: string) { businessId = value; }

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-operator': storage.get('operator') || 'Family',
      ...(businessId && { 'x-dairy-business': businessId }) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && businessId) window.dispatchEvent(new Event('dairy-session-expired'));
  // Voice routes return structured conflicts the family can resolve in the app.
  if (!res.ok && !(res.status === 409 && !path.startsWith('/api/auth/') && !path.endsWith('/share'))) {
    throw new Error((data as { error?: string }).error || `Server error ${res.status}`);
  }
  return data as T;
}
