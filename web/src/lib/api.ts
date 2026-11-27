import { storage } from './format';

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'content-type': 'application/json', 'x-operator': storage.get('operator') || 'Family' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  // 409 carries conflicts the family must decide on; it is not an error to show raw.
  if (!res.ok && res.status !== 409) throw new Error((data as { error?: string }).error || `Server error ${res.status}`);
  return data as T;
}
