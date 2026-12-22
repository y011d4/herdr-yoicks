// The shell's tests (app/App.test.tsx, app/App.token.test.tsx): the started app's requests, held by bridge.ts.
import assert from 'node:assert/strict';
import { act } from 'react';
import type { Req } from './bridge.ts';
import { settle } from './render.ts';

/** Answers every open request whose `METHOD url` holds `match` (StrictMode starts a pane's view twice), then lets the
 *  app go on (a hash it set routes on the next task). */
export async function answerAll(reqs: Req[], match: string, body: unknown, status = 200): Promise<void> {
  const open = reqs.filter((q) => !q.answered && `${q.method} ${q.url}`.includes(match));
  assert.ok(open.length, `no open request ${match}`);
  await act(async () => {
    for (const r of open) {
      r.answered = true;
      r.answer(status, body);
    }
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
  await settle();
}
