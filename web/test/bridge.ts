// The bridge's HTTP API as a test holds it: every request waits until the test answers it.
import { vi } from 'vitest';

export interface Req {
  method: string;
  url: string;
  /** the JSON it sent, parsed (undefined: none) */
  // biome-ignore lint/suspicious/noExplicitAny: each test reads its own shape
  body?: any;
  answered: boolean;
  answer: (status: number, body?: unknown) => void;
}

/** Stubs fetch with the held bridge; the requests it gets, in order. */
export function holdBridge(): Req[] {
  const reqs: Req[] = [];
  vi.stubGlobal(
    'fetch',
    (url: string, init: RequestInit = {}) =>
      new Promise((res) => {
        reqs.push({
          method: init.method ?? 'GET',
          url,
          body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
          answered: false,
          answer: (status, body) => res({ ok: status < 400, status, json: async () => body }),
        });
      }),
  );
  return reqs;
}

/** Each request as `METHOD url`. */
export const sent = (reqs: Req[]): string[] => reqs.map((r) => `${r.method} ${r.url}`);
