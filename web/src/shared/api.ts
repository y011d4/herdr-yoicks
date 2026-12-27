/** api.ts — the bearer token and the REST calls; a 401 drops the token and calls onUnauthorized (the token screen). */

import type { ApiErrorResponse } from '../types.ts';

const STORAGE_TOKEN = 'herdr_token';

let token: string | null = null;
let unauthorized: () => void = () => {};

/**
 * The token from the connect link's #token= (a fragment never goes to the server) or an older link's ?token=, stored
 * and stripped from the URL without a reload; else the stored one.
 */
export function loadToken(): string | null {
  const params = new URLSearchParams(window.location.search);
  const fromHash = hashToken();
  const urlToken = (fromHash || params.get('token'))?.trim(); // as the token screen's
  if (urlToken) {
    localStorage.setItem(STORAGE_TOKEN, urlToken);
    params.delete('token');
    const newSearch = params.toString();
    const newUrl =
      window.location.pathname + (newSearch ? '?' + newSearch : '') + (fromHash ? '' : window.location.hash);
    history.replaceState(null, '', newUrl);
    token = urlToken;
  } else {
    token = localStorage.getItem(STORAGE_TOKEN);
  }
  return token;
}

/** The connect link's #token= ("": none). */
export const hashToken = (): string => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';

export const getToken = (): string | null => token;

export function setToken(t: string): void {
  token = t;
  localStorage.setItem(STORAGE_TOKEN, t);
}

export function clearToken(): void {
  localStorage.removeItem(STORAGE_TOKEN);
  token = null;
}

/** Called after a 401 has cleared the token. */
export function onUnauthorized(fn: () => void): void {
  unauthorized = fn;
}

async function apiFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const headers: Record<string, string> = {
    'Authorization': `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...((options.headers ?? {}) as Record<string, string>),
  };
  const resp = await fetch(path, { ...options, headers });
  if (resp.status === 401) {
    clearToken();
    unauthorized();
    throw new Error('401');
  }
  return resp;
}

// A failed request's body: the bridge's error envelope, or whatever came back instead ({} when it wasn't JSON).
type ErrorBody = (Partial<ApiErrorResponse> & { step?: number }) | null;

// T: the response type the caller reads (types.ts's REST responses), unchecked at runtime.
export async function apiGet<T = unknown>(path: string): Promise<T> {
  const resp = await apiFetch(path);
  if (!resp.ok) {
    const body = (await resp.json().catch(() => ({}))) as ErrorBody;
    throw new Error(body?.error?.message ?? `HTTP ${resp.status}`);
  }
  return resp.json() as Promise<T>;
}

function apiError(data: ErrorBody, status: number): Error & { code?: string; status?: number; step?: number } {
  const e = new Error(data?.error?.message ?? `HTTP ${status}`) as Error & {
    code?: string;
    status?: number;
    step?: number;
  };
  e.code = data?.error?.code; // callers branch on it ('prompt_changed', 'no_profile'…)
  e.status = status;
  e.step = data?.step; // a pane answer's 409 question_changed: the question it stopped at (types.ts's AnswerConflict)
  return e;
}

export async function apiPost<T = unknown>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const resp = await apiFetch(path, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw apiError((await resp.json().catch(() => ({}))) as ErrorBody, resp.status);
  return resp.json() as Promise<T>;
}

/** A headless orchestrator's name from its pane id (hl:<name>); null for a herdr pane. */
export const headlessName = (paneId: string): string | null => (paneId.startsWith('hl:') ? paneId.slice(3) : null);

/** A Desk's action: it has no herdr pane, so its actions go to POST /api/orchestrators/:name/<action>. */
export const orchestratorPost = <T = unknown>(
  name: string,
  action:
    | 'start'
    | 'send'
    | 'answer'
    | 'interrupt'
    | 'clear'
    | 'stop'
    | 'model'
    | 'compact'
    | 'reload'
    | 'rewind'
    | 'undelivered',
  body: Record<string, unknown> = {},
): Promise<T> => apiPost<T>(`/api/orchestrators/${encodeURIComponent(name)}/${action}`, body);

export async function apiPatch(path: string, body: Record<string, unknown>): Promise<unknown> {
  const resp = await apiFetch(path, { method: 'PATCH', body: JSON.stringify(body) });
  if (!resp.ok) throw apiError((await resp.json().catch(() => ({}))) as ErrorBody, resp.status);
  return resp.json();
}

export async function apiDelete(path: string): Promise<unknown> {
  const resp = await apiFetch(path, { method: 'DELETE' });
  if (!resp.ok) throw apiError((await resp.json().catch(() => ({}))) as ErrorBody, resp.status);
  return resp.json();
}

/** PUT: the answer's JSON whatever its status, with that status (a 409's body says what the save ran into). */
export async function apiPut<T = unknown>(
  path: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: T }> {
  const resp = await apiFetch(path, { method: 'PUT', body: JSON.stringify(body) });
  return { status: resp.status, body: (await resp.json().catch(() => ({}))) as T };
}
