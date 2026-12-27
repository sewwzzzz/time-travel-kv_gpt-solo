export interface Change {
  version: number;
  key: string;
  operation: 'put' | 'delete';
  timestamp: string;
}

export interface Entry extends Change {
  value: string;
}

export interface Snapshot {
  version: number;
  items: Entry[];
  changes: Change[];
}

export class ApiError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      cache: 'no-store',
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError('NETWORK', '无法连接本地服务，请检查后端并刷新。');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    throw new ApiError(result?.error?.code ?? 'NETWORK',
      result?.error?.message ?? '本地服务没有响应，请检查后端并刷新。');
  }
  return result as T;
}

const query = (key: string) => new URLSearchParams({ key }).toString();

export const api = {
  snapshot: () => request<Snapshot>('/api/store'),
  read: (key: string) => request<Entry>('/api/keys?' + query(key)),
  write: (key: string, value: string) => request<Entry>('/api/keys', 'POST', { key, value }),
  remove: (key: string) => request<Entry>('/api/keys?' + query(key), 'DELETE'),
  history: (key: string) => request<{ entries: Entry[] }>('/api/history?' + query(key)),
  rollback: (version: number, expected_version: number) =>
    request<{ version: number }>('/api/rollback', 'POST', { version, expected_version }),
};
