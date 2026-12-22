// What the tests of a Desk's own orchestrator, of the answer panel and of crit reviews share: the held bridge
// (bridge.ts) answered.
import assert from 'node:assert/strict';
import { act } from 'react';
import { type Req, sent } from './bridge.ts';

/** Answers the first open request whose `METHOD url` includes `match`, then lets what it set off run. */
export async function respond(reqs: Req[], match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}`.includes(match));
  assert.ok(r, `no open request ${match} (open: ${sent(reqs.filter((q) => !q.answered)).join(', ')})`);
  r.answered = true;
  await act(async () => {
    r.answer(status, body);
    for (let i = 0; i < 50; i++) await Promise.resolve();
  });
}

/** The bodies of the POSTs to `url`, in order. */
// biome-ignore lint/suspicious/noExplicitAny: Req.body's, each test reads its own shape
export const posted = (reqs: Req[], url: string): any[] =>
  reqs.filter((q) => q.method === 'POST' && q.url === url).map((q) => q.body);
