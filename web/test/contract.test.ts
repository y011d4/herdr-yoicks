// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { dashboardCards } from '../src/shared/dashboard-group.ts';
import { conversationItems } from '../src/transcript/conversation.ts';
import type { TimelineItem } from '../src/transcript.ts';
import type { AppState } from '../src/types.ts';
import { chatDom } from './render.ts';

// The Go bridge's JSON (testdata/contract, written by internal/app/contract_test.go)
// fed through the web's renderers: the types agree (pnpm run check:contract), and so
// does what the code does with the values.
// (under happy-dom, for the chat's DOM, the module's URL is Vite's /@fs/<path>)
const load = <T>(name: string): T =>
  JSON.parse(
    readFileSync(
      decodeURIComponent(new URL(`../../testdata/contract/${name}`, import.meta.url).pathname).replace(/^\/@fs/, ''),
      'utf8',
    ),
  ) as T;

describe('the Go bridge contract fixtures', () => {
  it('render as chat items, and the desk chat keeps only the dialogue', () => {
    const items = load<TimelineItem[]>('timeline-items.json');
    const log = chatDom(items); // what the chat log draws (chat/ChatLog.tsx)
    const html = log.innerHTML;
    assert.match(html, /fix the bug/);
    assert.match(html, /<strong>fixed<\/strong>/);
    assert.match(html, /cherry/); // the AskUserQuestion option
    assert.equal(
      log.querySelector('img.chat-image')?.getAttribute('src'),
      'data:image/png;base64,iVBORw0KGgo=',
      "a user turn's image",
    );
    // the first assistant turn is a sidechain; the question (AskUserQuestion) stays, its answer isn't among them
    assert.deepEqual(
      conversationItems(items).map((i) => i.kind),
      ['user', 'user', 'tool_use', 'assistant'],
    );
  });

  it('give the dashboard a card per agent, shells left out', () => {
    const state = load<AppState>('client-state.json');
    const cards = dashboardCards(state.workspaces);
    assert.deepEqual(cards.map((c) => c.pane.paneId).sort(), ['p1', 'p3', 'p4', 'p6', 'p7']);
    const p3 = cards.find((c) => c.pane.paneId === 'p3')!;
    assert.equal(p3.branch, null); // a detached linked worktree
    assert.equal(p3.pane.agent?.completionSeq, 4);
    assert.deepEqual(
      state.orchestrators.map((o) => [o.paneId, o.agents]),
      [
        ['hl:personal', ['p1', 'p3', 'p4']],
        [null, []],
      ],
    );
  });
});
