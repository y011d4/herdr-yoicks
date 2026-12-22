// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { afterEach, describe, it, vi } from 'vitest';
import { said, user } from '../../test/chat.ts';
import { chatDom } from '../../test/render.ts';

// a reader of a message's text that throws on one message (a bug in it): the one that starts with BAD
vi.mock('../transcript/markdown.ts', async (actual) => {
  const m = await actual<typeof import('../transcript/markdown.ts')>();
  return {
    ...m,
    renderMarkdown: (s: string) => {
      if (s.startsWith('BAD')) throw new RangeError('too deep');
      return m.renderMarkdown(s);
    },
  };
});

describe('a message that fails to draw', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([false, true])('is its text as written, the chat around it drawn (a Desk: %s)', (desk) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = chatDom([said('**ok**'), said('BAD **x**\n> y'), user('BAD `z`'), user('fine')], desk);
    assert.deepEqual(
      [...log.querySelectorAll('[data-failed]')].map((e) => e.textContent),
      ['BAD **x**\n> y', 'BAD `z`'],
    );
    assert.equal(log.querySelector('.chat-assistant strong')?.textContent, 'ok');
    assert.equal(log.querySelectorAll('.chat-md').length, 2, 'the others drawn as ever');
    assert.ok(logged.mock.calls.length > 0, 'the error is still told');
  });
});
