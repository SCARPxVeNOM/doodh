import { storage } from './format';
import { getLang, t } from './i18n';

let businessId: string | undefined;
export const privateBusinessActive = () => Boolean(businessId);
export function setBusinessContext(value?: string) { businessId = value; }

// The request may have reached the server even though no answer came back.
export class NoAnswer extends Error {
  constructor() { super(t('No answer from the server. Please try again.')); }
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    cache: 'no-store',
    // x-lang: the server says its read-backs and questions in the app's language.
    headers: { 'content-type': 'application/json', 'x-operator': storage.get('operator') || 'Family', 'x-lang': getLang(),
      ...(businessId && { 'x-dairy-business': businessId }) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  }).catch(() => { throw new NoAnswer(); });
  if (res.status >= 502 && res.status <= 504) throw new NoAnswer();
  const data = await res.json().catch(() => {
    if (res.ok) throw new NoAnswer(); // the reply was cut off on the way
    return {};
  });
  if (res.status === 401 && businessId) window.dispatchEvent(new Event('dairy-session-expired'));
  // Voice routes return structured conflicts the family can resolve in the app.
  if (!res.ok && !(res.status === 409 && !path.startsWith('/api/auth/') && !path.endsWith('/share'))) {
    throw new Error((data as { error?: string }).error || `Server error ${res.status}`);
  }
  return data as T;
}
