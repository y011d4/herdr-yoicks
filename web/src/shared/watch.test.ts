import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import type { WatchMessage } from './watch.ts';
import { watchMessages } from './watch.ts';

// What the bridge ends up watching for one socket (internal/app/ws.go semantics:
// watch_* replaces that watch, unwatch_* clears it). A reconnect is a fresh socket.
type Watches = { pane: string | null; transcript: string | null };
const fresh = (): Watches => ({ pane: null, transcript: null });
function apply(w: Watches, msgs: WatchMessage[]): Watches {
  for (const m of msgs) {
    if (m.type === 'watch_pane') w.pane = m.paneId;
    else if (m.type === 'unwatch_pane') w.pane = null;
    else if (m.type === 'watch_transcript') w.transcript = m.paneId;
    else w.transcript = null;
  }
  return w;
}

describe('watchMessages', () => {
  it("pauses a terminal view's pane watch while hidden and resumes it when shown", () => {
    const w = apply(fresh(), watchMessages('p1', 'terminal', false));
    assert.deepEqual(w, { pane: 'p1', transcript: null });
    apply(w, watchMessages('p1', 'terminal', true));
    assert.deepEqual(w, { pane: null, transcript: null });
    apply(w, watchMessages('p1', 'terminal', false));
    assert.deepEqual(w, { pane: 'p1', transcript: null });
  });

  it('starts no pane watch for a terminal view on a reconnect while hidden', () =>
    assert.equal(apply(fresh(), watchMessages('p1', 'terminal', true)).pane, null));

  it.each([false, true])("keeps a chat view's transcript watch, so no tail is resent on return (hidden %s)", (hidden) =>
    assert.deepEqual(apply(fresh(), watchMessages('p1', 'chat', hidden)), { pane: null, transcript: 'p1' }),
  );

  it('clears both watches with no active pane', () =>
    assert.deepEqual(apply({ pane: 'p1', transcript: 'p2' }, watchMessages(null, 'terminal', false)), fresh()));
});
