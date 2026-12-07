// @vitest-environment happy-dom
import { afterEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askAnswer, cuts, lastBlocked, renderMarkdown, conversationItems, splitPosts, splitNotices, splitThread, tagWorkers, threadItems, threadReplies, topicItems, latestActivity, latestSuggestions, originalLine, parseQuote, parseRepo, parseTopic, quoteLine, repoLine, topicLine, splitSuggestions, todoQuote, agentQuote, alsoLine, quotedWorker, todoSource, WORKER_NOTICE, type TimelineItem } from '../src/transcript.ts';
import { act, createElement } from 'react';
import { getToasts } from '../src/notify.ts';
import { ChatItem, createChatLog, Notice } from '../src/ui/ChatLog.tsx';
import { chatDom, drawn, fire, render } from './render.ts';

// what ui/ChatLog.tsx draws for an item, or a notice line
const item = (it: TimelineItem): HTMLElement => chatDom([it]);
const notice = (line: string): HTMLElement => drawn(createElement(Notice, { line }));

// renderMarkdown is the chat prose renderer used for user + assistant turns.
// It must be XSS-safe (all text escaped before formatting) and dependency-free.
describe('renderMarkdown — inline', () => {
  it('renders bold, italic (* and _), and strikethrough', () => {
    const h = renderMarkdown('**b** *i* _u_ ~~s~~');
    assert.match(h, /<strong>b<\/strong>/);
    assert.match(h, /<em>i<\/em>/);
    assert.match(h, /<em>u<\/em>/);
    assert.match(h, /<del>s<\/del>/);
  });

  it('renders inline code and does not format inside it', () => {
    const h = renderMarkdown('call `run(**x**)` now');
    assert.match(h, /<code>run\(\*\*x\*\*\)<\/code>/);
    assert.doesNotMatch(h, /<strong>/);
  });

  it('does not italicize snake_case identifiers', () => {
    const h = renderMarkdown('the foo_bar_baz value');
    assert.doesNotMatch(h, /<em>/);
    assert.match(h, /foo_bar_baz/);
  });

  it('keeps ordinary spaced digits intact (placeholder-collision guard)', () => {
    // Regression: a bad placeholder scheme once ate " N " sequences.
    const h = renderMarkdown('done in 5 minutes and 3 seconds');
    assert.match(h, /done in 5 minutes and 3 seconds/);
  });
});

describe('renderMarkdown — links', () => {
  it('linkifies http(s) with safe rel/target, and nothing else', () => {
    const h = renderMarkdown('see [docs](https://example.com/a?b=1&c=2)');
    assert.match(h, /<a class="chat-link" href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/);
    assert.doesNotMatch(renderMarkdown('[mail](mailto:a@b.com)'), /<a /);
  });

  // The bare URL a transcript line links, or null for none.
  const bare = (md: string): string | null => /<a class="chat-link" href="([^"]*)"[^>]*>\1<\/a>/.exec(renderMarkdown(md))?.[1] ?? null;

  it('links bare http(s) URLs, with the same safe rel/target', () => {
    assert.match(renderMarkdown('PR: https://github.com/o/r/pull/1'),
      /PR: <a class="chat-link" href="https:\/\/github\.com\/o\/r\/pull\/1" target="_blank" rel="noopener noreferrer">https:\/\/github\.com\/o\/r\/pull\/1<\/a>/);
    assert.equal(bare('HTTP://EXAMPLE.COM/x'), 'HTTP://EXAMPLE.COM/x');
    assert.equal(bare('http://127.0.0.1:8392/?token=ab&x=1#y'), 'http://127.0.0.1:8392/?token=ab&amp;x=1#y');
  });

  it('cuts a bare URL before Japanese text and punctuation around it', () => {
    assert.equal(bare('詳細はhttps://example.com/docsを見て'), 'https://example.com/docs');
    for (const tail of ['。', '、', '」', '）', '』', '】', ' です']) {
      assert.equal(bare(`「https://example.com/a${tail}`), 'https://example.com/a', tail);
    }
    assert.match(renderMarkdown('見て:https://a.example/b。'), /見て:<a [^>]*>https:\/\/a\.example\/b<\/a>。/);
  });

  it('cuts trailing ASCII punctuation, emphasis markers and unopened brackets', () => {
    for (const s of ['https://a.example/b.', 'https://a.example/b,', '(see https://a.example/b)', '(see https://a.example/b).',
      '[https://a.example/b]', "'https://a.example/b'", '"https://a.example/b"', '<https://a.example/b>', 'https://a.example/b?!',
      'https://a.example/b:', 'https://a.example/b;', 'https://a.example/b&']) {
      assert.equal(bare(s), 'https://a.example/b', s);
    }
    assert.equal(bare('https://en.wikipedia.org/wiki/Foo_(bar)'), 'https://en.wikipedia.org/wiki/Foo_(bar)');
    assert.equal(bare('https://a.example/x_y_z/'), 'https://a.example/x_y_z/', 'underscores inside stay (no <em>)');
    assert.match(renderMarkdown('**https://a.example/b**'), /<strong><a [^>]*>https:\/\/a\.example\/b<\/a><\/strong>/);
  });

  it('leaves code, markdown link text and non-http schemes alone', () => {
    assert.doesNotMatch(renderMarkdown('`https://a.example/b`'), /<a /);
    assert.doesNotMatch(renderMarkdown('```\nhttps://a.example/b\n```'), /<a /);
    assert.equal((renderMarkdown('[https://a.example](https://b.example)').match(/<a /g) ?? []).length, 1, 'no anchor inside an anchor');
    for (const s of ['javascript:alert(1)', 'data:text/html,x', 'ftp://a.example', 'https://', 'see http:// then']) {
      assert.doesNotMatch(renderMarkdown(s), /<a /, s);
    }
  });

  it('keeps a bare URL from breaking out of its href', () => {
    const h = renderMarkdown('https://a.example/"onmouseover="alert(1) https://a.example/<img src=x onerror=alert(1)>');
    assert.doesNotMatch(h, /<img|" ?onmouseover=/);
    assert.equal(bare('https://a.example/"x'), 'https://a.example/');
  });

  it('resolves inline code nested inside link text (no leaked placeholder)', () => {
    const h = renderMarkdown('run [`ls -la`](https://example.com)');
    assert.match(h, /<a class="chat-link" href="https:\/\/example\.com"[^>]*><code>ls -la<\/code><\/a>/);
    assert.doesNotMatch(h, /u0000/); // the internal sentinel must never leak to output
  });

  it('refuses javascript:/data: URLs — leaves literal text, no href', () => {
    const h = renderMarkdown('[x](javascript:alert(1))');
    assert.doesNotMatch(h, /href=/);
    assert.doesNotMatch(h, /<a /);
    assert.match(h, /\[x\]\(javascript:alert\(1\)\)/);
  });
});

describe('renderMarkdown — blocks', () => {
  it('renders ATX headings h1–h6', () => {
    assert.match(renderMarkdown('# Title'), /<h1 class="chat-h chat-h1">Title<\/h1>/);
    assert.match(renderMarkdown('### Sub'), /<h3 class="chat-h chat-h3">Sub<\/h3>/);
  });

  it('renders unordered and ordered lists', () => {
    assert.match(renderMarkdown('- a\n- b'), /<ul class="chat-ul"><li>a<\/li><li>b<\/li><\/ul>/);
    assert.match(renderMarkdown('1. a\n2. b'), /<ol class="chat-ol"><li>a<\/li><li>b<\/li><\/ol>/);
  });

  it('nests lists by indentation inside the parent li', () => {
    const h = renderMarkdown('- a\n  - a1\n  - a2\n- b');
    assert.match(h, /<li>a<ul class="chat-ul"><li>a1<\/li><li>a2<\/li><\/ul><\/li>/);
    assert.match(h, /<li>b<\/li>/);
  });

  it('does not drop list items when a leading-indented item later dedents', () => {
    const h = renderMarkdown('  - a\n- b');
    assert.match(h, /<li>a<\/li>/);
    assert.match(h, /<li>b<\/li>/); // must not be swallowed when buildList stops early
  });

  it('renders blockquotes (recursively) and horizontal rules', () => {
    assert.match(renderMarkdown('> quoted **b**'), /<blockquote class="chat-quote"><p class="chat-p">quoted <strong>b<\/strong><\/p><\/blockquote>/);
    assert.match(renderMarkdown('---'), /<hr class="chat-hr">/);
  });

  it('keeps fenced code blocks verbatim and escaped, dropping the lang line', () => {
    const h = renderMarkdown('text\n```js\nconst a = 1 < 2;\n```');
    assert.match(h, /<div class="chat-code-box group\/code"><pre class="chat-code" data-lang="js"><code>const a = 1 &lt; 2;<\/code><\/pre><\/div>/);
    assert.match(h, /<p class="chat-p">text<\/p>/);
  });

  it('takes an indented fence\'s indent (a list item\'s) off its code, the closing fence\'s line included', () => {
    const code = (md: string): string => /<code>([^]*?)<\/code>/.exec(renderMarkdown(md))![1];
    assert.equal(code('- run:\n  ```\n  herdr plugin list\n  ```\n  then'), 'herdr plugin list', 'one line, not two');
    assert.equal(code('1. a\n   ```sh\n   if x; then\n     y\n   fi\n   ```'), 'if x; then\n  y\nfi', 'its own indent kept');
    assert.equal(code('- a\n  ```\n x\n  ```'), 'x', 'a line indented less: all of it off');
    assert.equal(code('say ```a b``` now'), 'a b', 'an inline one: as written');
  });

  it('closes a fence only with a line of its own character, at least as many and nothing else (CommonMark)', () => {
    const codes = (md: string): string[] => [...renderMarkdown(md).matchAll(/<code>([^]*?)<\/code>/g)].map((m) => m[1]);
    const inner = 'before\n```python\nx = 1\n```\nafter';
    const repro = `\`\`\`\`\n${inner}\n\`\`\`\``;
    assert.deepEqual(codes(repro), [inner], 'one block, the fences in it as text');
    assert.doesNotMatch(renderMarkdown(repro), /chat-p/, 'nothing outside it');
    assert.deepEqual(codes('~~~python\nbefore\n```\nx\n```\n~~~'), ['before\n```\nx\n```'], 'tildes around backticks');
    assert.match(renderMarkdown('~~~python\nx\n~~~'), /data-lang="python"/);
    assert.deepEqual(codes('```\na\n~~~\nb\n```'), ['a\n~~~\nb'], 'backticks around tildes');
    assert.deepEqual(codes('```sh\na\n```sh\nb\n```'), ['a\n```sh\nb'], 'a fence with an info string closes nothing');
    assert.deepEqual(codes('````\na\n```\nb\n`````\nc'), ['a\n```\nb'], 'a longer one closes it');
    assert.deepEqual(codes('```\na\n---'), ['a\n---'], 'never closed: to the end');
    assert.deepEqual(codes('~~~\na\n    ~~~\nb\n~~~'), ['a\n    ~~~\nb'], 'one indented 4 more is the code\'s');
    const item = renderMarkdown('- ```sh\n  x\n  ```\n- next');
    assert.deepEqual(codes('- ```sh\n  x\n  ```\n- next'), ['x'], 'one on a list item\'s line: its indent off');
    assert.match(item, /^<ul class="chat-ul"><li><\/li><\/ul><div class="chat-code-box[^"]*"><pre class="chat-code" data-lang="sh">.*<li>next<\/li>/, 'its bullet, as before');
    assert.match(renderMarkdown('1. a\n2. ```\n   x\n   ```'), /^<ol class="chat-ol"><li>a<\/li><li><\/li><\/ol><div/, 'in its list');
    assert.match(renderMarkdown('> ```\n> a\n> ```'), /<blockquote class="chat-quote"><div class="chat-code-box[^"]*"><pre class="chat-code"><code>a<\/code>/, 'in a quote');
    assert.match(renderMarkdown('a `b` ``c`d`` e'), /a <code>b<\/code> <code>c`d<\/code> e/, 'inline code as before, a longer run around a backtick');
    assert.match(renderMarkdown('`a\u2028b`'), /<code>a\u2028b<\/code>/, 'a line separator in it, as before');
    assert.match(renderMarkdown('| A | B |\n|---|---|\n| `x` | 2 |'), /<table class="chat-table"><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td><code>x<\/code><\/td><td>2<\/td><\/tr><\/tbody><\/table>/, 'a table as before');
  });

  it('renders GFM tables with alignment', () => {
    const h = renderMarkdown('| A | B |\n|:--|--:|\n| 1 | 2 |');
    assert.match(h, /<table class="chat-table">/);
    assert.match(h, /<th style="text-align:left">A<\/th>/);
    assert.match(h, /<th style="text-align:right">B<\/th>/);
    assert.match(h, /<td style="text-align:right">2<\/td>/);
  });

  it('joins wrapped paragraph lines with <br>', () => {
    assert.match(renderMarkdown('line one\nline two'), /<p class="chat-p">line one<br>line two<\/p>/);
  });
});

describe('renderMarkdown — safety', () => {
  it('ends on a line that only looks like a block\'s start (a heading with a line separator in it)', () => {
    // the heading's pattern doesn't take a U+2028, the block-start test does: the paragraph takes the line
    const h = renderMarkdown('# a\u2028b\n\nnext');
    assert.match(h, /^<p class="chat-p"># a\u2028b<\/p><p class="chat-p">next<\/p>$/);
  });

  it('escapes raw HTML so transcripts cannot inject markup', () => {
    const h = renderMarkdown('<script>alert(1)</script> & "quote"');
    assert.doesNotMatch(h, /<script>/);
    assert.match(h, /&lt;script&gt;/);
    assert.match(h, /&amp; &quot;quote&quot;/);
  });

  it('drops a literal \\u0000 sentinel from input rather than corrupting output', () => {
    const h = renderMarkdown('x\\u0000y'); // 6-char literal that mimics the internal placeholder
    assert.match(h, /xy/);
    assert.doesNotMatch(h, /undefined/);
  });
});

describe('the chat log (ui/ChatLog.tsx): assistant + user turns use the markdown renderer', () => {
  it("draws the assistant's prose as renderMarkdown's HTML in Typography (.chat-md)", () => {
    const d = item({ kind: 'assistant', text: '# Hi\n\n- one', sidechain: false, ts: null });
    const md = d.querySelector('.chat-item.chat-assistant .chat-md')!;
    assert.equal(md.innerHTML, '<h1 class="chat-h chat-h1">Hi</h1><ul class="chat-ul"><li>one</li></ul>');
    assert.ok(md.classList.contains('mantine-Typography-root'));
  });

  it("draws a user's markdown in the bubble", () => {
    const d = item({ kind: 'user', text: 'run `ls` please', sidechain: false, ts: null });
    assert.equal(d.querySelector('.chat-item.chat-user .chat-bubble .chat-md code')!.textContent, 'ls');
  });

  describe("a code block's Copy", () => {
    const text = 'run:\n\n```sh\nls -a\necho "<x>"\n```\n\nthen\n\n```\ntwo\n```';
    const drawCode = (desk: boolean) => render(createElement(ChatItem, { item: { kind: 'assistant', text, sidechain: false, ts: null }, desk, today: 0 }));
    const copies = (d: HTMLElement): HTMLButtonElement[] => [...d.querySelectorAll<HTMLButtonElement>('.chat-code-box > button.chat-code-copy')];
    afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); delete (document as { execCommand?: unknown }).execCommand; });

    it("is a button over each block, copying the block's text without its ```lang line, then saying Copied for a moment", async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const copied: string[] = [];
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied.push(t); } } });
      for (const desk of [true, false]) {
        const { container, unmount } = await drawCode(desk);
        const [first, second] = copies(container);
        assert.deepEqual(copies(container).map((b) => b.getAttribute('aria-label')), ['Copy code', 'Copy code'], 'one per block');
        assert.equal(container.querySelector('.chat-md')!.textContent, 'run:ls -a\necho "<x>"thentwo', 'no text of its own in the message');
        await fire(() => first.click());
        await fire(() => second.click());
        assert.deepEqual(copied.splice(0), ['ls -a\necho "<x>"', 'two']);
        assert.equal(first.getAttribute('aria-label'), 'Copied');
        await act(async () => { vi.advanceTimersByTime(1500); });
        assert.equal(first.getAttribute('aria-label'), 'Copy code');
        await unmount();
      }
      const empty = chatDom([{ kind: 'assistant', text: 'none:\n\n```sh\n \n```', sidechain: false, ts: null }]);
      assert.deepEqual([empty.querySelectorAll('.chat-code-box').length, copies(empty).length], [1, 0], 'an empty block: nothing to copy');
    });

    it('copies over plain HTTP too (no navigator.clipboard): a hidden textarea selected and the copy command; a refusal is told', async () => {
      vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
      let allow = true;
      const copied: string[] = [];
      (document as { execCommand?: unknown }).execCommand = (cmd: string): boolean => {
        const ta = document.activeElement as HTMLTextAreaElement;
        copied.push(`${cmd}: ${ta.value.slice(ta.selectionStart, ta.selectionEnd)}`);
        return allow;
      };
      const { container, unmount } = await drawCode(true);
      const [first] = copies(container);
      first.focus();
      await fire(() => first.click());
      assert.deepEqual(copied, ['copy: ls -a\necho "<x>"']);
      assert.equal(first.getAttribute('aria-label'), 'Copied');
      assert.ok(document.querySelector('textarea') === null, 'the textarea gone');
      assert.ok(document.activeElement === first, 'the focus back where it was');
      allow = false;
      const toasts = getToasts().length;
      await fire(() => copies(container)[1].click());
      assert.deepEqual(getToasts().slice(toasts).map((t) => t.title), ['Not copied']);
      assert.equal(copies(container)[1].getAttribute('aria-label'), 'Copy code');
      await unmount();
    });

    it('copies a block holding a shorter fence as written, that fence included', async () => {
      const copied: string[] = [];
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied.push(t); } } });
      const inner = 'before\n```python\nx = 1\n```\nafter';
      const { container, unmount } = await render(createElement(ChatItem, { item: { kind: 'assistant', text: `\`\`\`\`\n${inner}\n\`\`\`\``, sidechain: false, ts: null }, desk: true, today: 0 }));
      assert.equal(copies(container).length, 1);
      await fire(() => copies(container)[0].click());
      assert.deepEqual(copied, [inner]);
      await unmount();
    });
  });

  it("draws a Desk's replies as bubbles, another pane's as prose", () => {
    const a: TimelineItem = { kind: 'assistant', text: 'ok', sidechain: false, ts: null };
    assert.ok(chatDom([a], true).querySelector('.chat-assistant > .mantine-Paper-root > .chat-md'), 'a Desk: a bubble');
    assert.ok(chatDom([a]).querySelector('.chat-assistant > .chat-md'), 'a pane: the prose alone');
  });

  it("shows when each of a Desk's messages was sent (its transcript line's time, local), another pane's not", () => {
    const at = (d: string): number => new Date(d).getTime(); // local time, as the labels are
    const today = at('2026-11-28T00:00:00');
    const said = (ts: number | null): TimelineItem => ({ kind: 'assistant', text: 'ok', sidechain: false, ts });
    const ask: TimelineItem = { kind: 'tool_use', id: 'q1', name: 'AskUserQuestion', summary: '', todos: null, sidechain: false, ts: at('2026-11-28T09:06:00'),
      ask: [{ question: 'Which?', header: '', multiSelect: false, options: [{ label: 'a', description: '' }] }] };
    // the element that has it, and its time
    const times = (d: HTMLElement): string[] => [...d.querySelectorAll<HTMLElement>('[data-time]')]
      .map((e) => `${[...e.closest('.chat-item')!.classList].filter((c) => /^chat-(?:assistant|notice|images|user|ask)$/.test(c)).join(' ')}: ${e.dataset.time}`);
    assert.deepEqual(times(chatDom([said(at('2026-11-28T09:05:00')), ask, said(at('2026-11-27T23:50:00')), said(at('2026-11-20T08:00:00')), said(null)], true, today)),
      ['chat-assistant: 09:05', 'chat-ask: 09:06', 'chat-assistant: yesterday 23:50', 'chat-assistant: 11/20 08:00']);
    assert.deepEqual(times(chatDom([said(at('2026-11-28T09:05:00')), ask], false, today)), [], 'a pane: none');
    // a user turn: each notice its own, the user's words theirs, or with images under the images
    const user = (text: string, images?: string[]): TimelineItem => ({ kind: 'user', text, ...(images ? { images } : {}), sidechain: false, ts: at('2026-11-28T10:00:00') });
    assert.deepEqual(times(chatDom([user('[yoicks] w-a: working → done\n\nlook'), user('see', ['data:image/png;base64,AA==']), user('', ['data:image/png;base64,AA=='])], true, today)),
      ['chat-notice: 10:00', 'chat-user: 10:00', 'chat-user chat-images: 10:00', 'chat-user chat-images: 10:00']);
    // as CSS content: the message's text stays its words
    assert.equal(chatDom([user('look')], true, today).querySelector('.chat-user')!.textContent, 'look');
  });

  it("draws a Desk's outbox after its items, each message until the transcript has it, an undelivered one with its actions", async () => {
    const at = new Date('2026-11-28T10:00:00').getTime();
    const user = (text: string, id?: string): TimelineItem => ({ kind: 'user', text, ...(id ? { id } : {}), sidechain: false, ts: at });
    const acted: string[] = [];
    const el = document.createElement('div');
    document.body.append(el);
    const log = createChatLog(el, { desk: true, undelivered: (id, resend) => acted.push(`${id} ${resend}`) });
    // a message sent mid-turn shows at once, before Claude Code has taken it in (so before the transcript has it)
    log.outbox([{ id: 'b', text: 'second', images: 0, at, state: 'queued' }]);
    // each message, ' @' where it shows its time, its mark (data-time, data-mark: CSS), then, in words, what became of an outbox entry
    const shown = (): string[] => [...el.querySelectorAll<HTMLElement>('.chat-user, .chat-assistant')].map((e) => {
      const box = e.closest<HTMLElement>('[data-outbox]');
      const note = box?.querySelector('[data-note]')?.textContent;
      return `${e.textContent}${e.dataset.time ? ' @' : ''}${e.dataset.mark ? `|${e.dataset.mark}` : ''}${box ? ` (outbox${note ? `: ${note}` : ''})` : ''}`;
    });
    const WAITING = 'Waiting — the Desk reads it after its current step';
    const said = (): string => el.querySelector('[role="status"]')!.textContent!;
    assert.deepEqual(shown(), [`second (outbox: ${WAITING})`], 'drawn alone: no "No messages yet."; no time while it waits');
    assert.equal(el.querySelector('.chat-empty'), null);
    assert.equal(said(), '', 'nothing said as it starts waiting');
    log.reset([user('first', 'a'), { kind: 'assistant', text: 'ok', sidechain: false, ts: at }]);
    log.outbox([{ id: 'b', text: 'second', images: 0, at, state: 'queued' }, { id: 'c', text: 'third', images: 1, at, state: 'queued' }]);
    assert.deepEqual(shown(), ['first @', 'ok @', `second (outbox: ${WAITING})`, `third|1 image (outbox: ${WAITING})`], 'after the items, in the order sent');
    assert.equal(el.querySelector('[data-outbox="queued"] [data-action]'), null, 'a queued one: nothing to do');
    // its child ended holding it: not sent, its time and images back, its actions beside it, said once
    log.outbox([{ id: 'b', text: 'second', images: 0, at, state: 'queued' }, { id: 'c', text: 'third', images: 1, at, state: 'undelivered' }]);
    assert.deepEqual(shown(), ['first @', 'ok @', `second (outbox: ${WAITING})`, 'third @| · 1 image (outbox: Not sent)']);
    assert.equal(said(), 'Not sent: third');
    for (const action of ['resend', 'dismiss']) await fire(() => el.querySelector<HTMLElement>(`[data-outbox="undelivered"] [data-action="${action}"]`)!.click());
    assert.deepEqual(acted, ['c true', 'c false']);
    // taken in: the transcript's item, by its id, takes the entry's place (never twice), whatever the outbox still says
    log.outbox([{ id: 'b', text: 'second', images: 0, at, state: 'taken' }, { id: 'c', text: 'third', images: 1, at, state: 'undelivered' }]);
    assert.deepEqual(shown(), ['first @', 'ok @', 'second @ (outbox)', 'third @| · 1 image (outbox: Not sent)'], 'taken: a message as any other until its item comes');
    assert.equal(said(), 'Read by the Desk: second', 'said once it is read');
    log.append([user('second', 'b')]);
    assert.deepEqual(shown(), ['first @', 'ok @', 'second @', 'third @| · 1 image (outbox: Not sent)']);
    assert.equal(said(), 'Read by the Desk: second', 'not said again');
    // a reset whose capped tail no longer holds its item (a long turn since, then a reconnect): not drawn again
    log.reset([{ kind: 'assistant', text: 'later', sidechain: false, ts: at }]);
    assert.deepEqual(shown(), ['later @', 'third @| · 1 image (outbox: Not sent)']);
    // one whose line a Desk's chat hides (a local command's): its items, told, have it
    log.outbox([{ id: 'd', text: '/cost', images: 0, at, state: 'taken' }]);
    assert.deepEqual(shown(), ['later @', '/cost @ (outbox)']);
    log.taken([user('<command-name>/cost</command-name>', 'd')]);
    assert.deepEqual(shown(), ['later @']);
    // waiting, then its item in the transcript before the State says taken: read
    log.outbox([{ id: 'e', text: 'fifth', images: 0, at, state: 'queued' }]);
    log.append([user('fifth', 'e')]);
    assert.equal(said(), 'Read by the Desk: fifth');
    // several in one State, said together; one that only left the outbox (given back by an interrupt): nothing
    const q = (id: string, text: string, state: 'queued' | 'undelivered' = 'queued') => ({ id, text, images: 0, at, state });
    log.outbox([q('f', 'sixth'), q('g', 'seventh'), q('h', 'eighth')]);
    log.outbox([q('f', 'sixth', 'undelivered'), q('g', 'seventh', 'undelivered')]);
    assert.equal(said(), 'Not sent: sixth. Not sent: seventh');
    log.outbox([q('f', 'sixth', 'undelivered'), q('i', 'ninth')]);
    log.outbox([q('f', 'sixth', 'undelivered')]);
    assert.equal(said(), 'Not sent: sixth. Not sent: seventh', 'ninth left unread: not said');
    // the same words read again: a new node in the region, so they are said again; a redraw keeps it
    const node = (): Element => el.querySelector('[role="status"] > span')!;
    log.outbox([q('j', 'fifth')]);
    log.append([user('fifth', 'j')]);
    const first = node();
    log.outbox([q('k', 'fifth')]);
    assert.ok(node() === first, 'a redraw: the same node');
    log.append([user('fifth', 'k')]);
    assert.equal(said(), 'Read by the Desk: fifth');
    assert.ok(node() !== first, 'a new one');
    // a reset (a Clear's new session) empties it: the log's text is its items alone
    log.reset([]);
    assert.equal(said(), '');
    log.destroy();
    el.remove();
  });

  it("draws a Desk's times again at midnight, so yesterday's say so", () => {
    const at = (d: string): number => new Date(d).getTime();
    vi.useFakeTimers({ now: at('2026-11-28T23:59:00'), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const el = document.createElement('div');
      const log = createChatLog(el, { desk: true });
      log.reset([{ kind: 'assistant', text: 'ok', sidechain: false, ts: at('2026-11-28T10:00:00') }]);
      const time = (): string | undefined => el.querySelector<HTMLElement>('[data-time]')?.dataset.time;
      assert.equal(time(), '10:00');
      vi.advanceTimersByTime(60_000);
      assert.equal(time(), 'yesterday 10:00');
      log.destroy();
      assert.equal(vi.getTimerCount(), 0, 'destroy: no timer left');
    } finally {
      vi.useRealTimers();
    }
  });

  it("splits the bridge's [yoicks] lines at either end of a user turn from the user's own words", () => {
    const user = (text: string): HTMLElement => item({ kind: 'user', text, sidechain: false, ts: null });
    const shown = (d: HTMLElement): string[] => [...d.querySelectorAll('.chat-notice, .chat-user')]
      .map((e) => `${e.classList.contains('chat-notice') ? 'chat-notice' : 'chat-user'}: ${e.textContent}`);
    assert.deepEqual(shown(user('[yoicks] w-a: working → done')), ['chat-notice: [yoicks] w-a: working → done']);
    assert.deepEqual(shown(user('[yoicks] w-a: working → done\n[yoicks] w-b: working → blocked')),
      ['chat-notice: [yoicks] w-a: working → done', 'chat-notice: [yoicks] w-b: working → blocked']);
    // one turn as Claude Code stores it (one string): the notice, then the user's own question
    assert.deepEqual(shown(user('[yoicks] w-a: working → done\n\nこんな感じの表示が出ますが')),
      ['chat-notice: [yoicks] w-a: working → done', 'chat-user: こんな感じの表示が出ますが']);
    assert.deepEqual(shown(user('見て\n\n[yoicks] w-a: working → done')), ['chat-user: 見て', 'chat-notice: [yoicks] w-a: working → done']);
    // only the ends: one in the middle, or not at a line's start, stays the user's
    assert.deepEqual(shown(user('a\n[yoicks] x\nb')), ['chat-user: a[yoicks] xb']);
    assert.deepEqual(shown(user('see [yoicks] x')), ['chat-user: see [yoicks] x']);
    assert.equal(user('- this:\n  [yoicks] w-a: done').querySelector('.chat-notice'), null); // indented: a list item's line
  });

  it("shows Claude Code's own turn where one was interrupted as a dim \"interrupted\", not as the user's words", () => {
    const user = (text: string, desk = false): HTMLElement => chatDom([{ kind: 'user', text, sidechain: false, ts: new Date('2026-11-28T10:00:00').getTime() }],
      desk, new Date('2026-11-28T00:00:00').getTime());
    for (const text of ['[Request interrupted by user]', '[Request interrupted by user for tool use]']) {
      const d = user(text, true);
      const mark = d.querySelector<HTMLElement>('.chat-item[data-interrupted]')!;
      assert.deepEqual([mark.textContent, mark.dataset.time], ['interrupted', '10:00'], text);
      assert.ok(d.querySelector('.chat-user, .chat-notice') === null, 'no bubble, no notice');
    }
    assert.equal(user('[Request interrupted by user]').querySelector('[data-interrupted]')!.textContent, 'interrupted', "a pane's chat too");
    // the user's own words about it stay theirs, and so does an image sent with that very caption
    assert.equal(user('why "[Request interrupted by user]"?').querySelector('.chat-user')!.textContent, 'why "[Request interrupted by user]"?');
    const captioned = chatDom([{ kind: 'user', text: '[Request interrupted by user]', images: ['data:image/png;base64,AA=='], sidechain: false, ts: null }]);
    assert.ok(captioned.querySelector('[data-interrupted]') === null && captioned.querySelector('.chat-images img') !== null, 'the image shows');
  });

  describe('what an interrupt cut short (cuts)', () => {
    const STOP = '[Request interrupted by user]';
    const user = (text: string, images?: string[]): TimelineItem => ({ kind: 'user', text, ...(images ? { images } : {}), sidechain: false, ts: null });
    const said = (text: string, sidechain = false): TimelineItem => ({ kind: 'assistant', text, sidechain, ts: null });
    const call = (id: string, name: string, summary = ''): TimelineItem => ({ kind: 'tool_use', id, name, summary, todos: null, ask: null, sidechain: false, ts: null });
    const result = (forId: string, text: string): TimelineItem => ({ kind: 'tool_result', forId, text, truncated: false, isError: false, sidechain: false, ts: null });
    /** each item's mark, '-' for none */
    const marks = (items: TimelineItem[]): string => { const c = cuts(items); return items.map((_, i) => c.get(i) ?? '-').join(' '); };

    it("marks the user's message before it, and its own line as said by that message", () => {
      assert.equal(marks([user('old'), said('done'), user('merge #19'), user(STOP), user('merge #109')]), '- - sent mark -');
      assert.equal(marks([user('', ['data:image/png;base64,AA==']), user(STOP)]), 'sent mark', 'an image alone');
      assert.equal(marks([user('[yoicks] w-a: working → done\n\nand look'), user(STOP)]), 'sent mark', 'its own words after a notice');
    });

    it('marks the last thing said in reply, not what was said before it in that turn', () => {
      assert.equal(marks([user('go'), said('first'), said('then this'), user(STOP)]), 'sent - reply mark');
      assert.equal(marks([user('go'), said('a subagent', true), user(STOP)]), 'sent - -', "a subagent's words aren't the reply (a pane's chat: the line stays under them)");
    });

    it('keeps its own line where the item over it carries no mark: tools between, or nothing of the user', () => {
      assert.equal(marks([user('go'), said('on it'), call('t1', 'Bash'), result('t1', 'ok'), user(STOP)]), 'sent reply - - -');
      assert.equal(marks([user(STOP)]), '-');
      assert.equal(marks([user('go'), user(STOP), user(STOP)]), 'sent mark -', 'a second interrupt has nothing left to mark');
    });

    it('a turn a [yoicks] line began has no message of the user: only its reply, and nothing of the turn before', () => {
      assert.equal(marks([user('old'), said('done'), user('[yoicks] w-a: working → done'), said('it is done, so'), user(STOP)]), '- - - reply mark');
      assert.equal(marks([user('old'), said('done'), user('[yoicks] w-a: working → done'), user(STOP)]), '- - - -');
    });

    it("a turn Claude Code wrote itself has no message either; a compaction's line mid-turn is no turn's start", () => {
      assert.equal(marks([user('go'), said('done'), user('<task-notification>the build ended</task-notification>'), said('so now'), user(STOP)]), '- - - reply mark');
      assert.equal(marks([user('go'), said('first'), user('[yoicks] compacted automatically'), said('and then'), user(STOP)]), 'sent - - reply mark');
      assert.equal(marks([user('go'), user('[yoicks] compaction failed: Compaction canceled.'), user(STOP)]), 'sent - -', 'nor one that failed');
      // an image's caption is the user's, whatever it says
      const png = ['data:image/png;base64,AA=='];
      assert.equal(marks([user('go'), said('done'), user('[yoicks] compacted automatically', png), user(STOP)]), '- - sent mark');
      assert.equal(marks([user('go'), said('done'), user('<task-notification>x</task-notification>', png), user(STOP)]), '- - sent mark');
      assert.equal(marks(conversationItems([user('go'), said('done'), user('<task-notification>x</task-notification>', png), user(STOP)])), '- - sent mark', 'a Desk shows it too');
    });

    it("those very words as a question's answer are the user's: nothing is marked, and it is their bubble", () => {
      const ask: TimelineItem = { kind: 'tool_use', id: 'q1', name: 'AskUserQuestion', summary: '', todos: null, sidechain: false, ts: null,
        ask: [{ question: 'What did it say?', header: '', multiSelect: false, options: [{ label: 'a', description: '' }] }] };
      const shown = conversationItems([user('go'), ask, result('q1', `User has answered your questions: "What did it say?"="${STOP}".`)]);
      assert.equal((shown.at(-1) as { text: string }).text, STOP);
      assert.equal(marks(shown), '- - -');
      const d = chatDom(shown, true);
      assert.ok(d.querySelector('[data-interrupted], [data-cut]') === null && d.querySelectorAll('.chat-user').length === 2);
    });

    it('a message written into the turn is the one interrupted, not the one that began it', () => {
      assert.equal(marks([user('go'), said('on it'), user('no, wait'), said('ok'), user(STOP)]), '- - sent reply mark');
    });

    it("goes past a line made from a tool's result (a worker's start, an answer) to the message that began the turn", () => {
      const calls = new Map();
      const shown = conversationItems([user('start one'), call('a1', 'mcp__yoicks__agent_start', 'w-a'), result('a1', 'started w-a (pane p1)'), user(STOP)], calls);
      assert.deepEqual(shown.map((i) => (i as { text: string }).text), ['start one', '[yoicks] started w-a (pane p1)', STOP]);
      assert.equal(marks(shown), 'sent - -', 'the notice is no turn of its own; the line stays under it');
      // the same words as a real turn (a wake-up) end the search
      assert.equal(marks([user('start one'), user('[yoicks] started w-a (pane p1)'), user(STOP)]), '- - -');
    });

    it('a Desk says it after the message\'s time, as quietly as the time: "interrupted", the reply\'s "cut off"; and no line', () => {
      const at = (d: string): number => new Date(d).getTime();
      const d = chatDom([{ ...user('merge #19'), ts: at('2026-11-28T10:00:00') }, { ...said('There is no'), ts: at('2026-11-28T10:01:00') }, user(STOP)], true, at('2026-11-28T00:00:00'));
      // the time's own element and CSS content (its data-time, then its data-mark): nothing new is drawn
      const shown = (sel: string): Array<string | undefined> => { const e = d.querySelector<HTMLElement>(sel)!; return [e.dataset.cut, e.dataset.time, e.dataset.mark]; };
      assert.deepEqual(shown('.chat-user'), ['sent', '10:00', ' · interrupted']);
      assert.deepEqual(shown('.chat-assistant'), ['reply', '10:01', ' · cut off']);
      assert.ok(d.querySelector('.chat-user')!.className.includes('after:content-[attr(data-time)_attr(data-mark)]'), 'in the time\'s letters');
      assert.deepEqual([...d.querySelectorAll<HTMLElement>('[data-time]')].map((e) => e.dataset.time), ['10:00', '10:01'], 'each time once');
      assert.ok(d.querySelector('[data-interrupted]') === null, 'no line: the messages say it');
      assert.deepEqual([d.querySelector('.chat-user')!.textContent, d.querySelector('.chat-assistant')!.textContent], ['merge #19', 'There is no'], 'their words alone: no badge, no label');
      assert.ok(d.querySelector('.chat-user .chat-bubble')!.classList.contains('opacity-80') && d.querySelector('.chat-assistant .mantine-Paper-root')!.classList.contains('opacity-80'), 'a shade lighter');
      // a message no interrupt touched has no mark: its time alone
      const plain = chatDom([{ ...user('merge #109'), ts: at('2026-11-28T10:02:00') }], true, at('2026-11-28T00:00:00')).querySelector<HTMLElement>('.chat-user')!;
      assert.deepEqual([plain.dataset.time, plain.dataset.mark, plain.dataset.cut], ['10:02', undefined, undefined]);
    });

    it("a message with images has the mark under them; a pane's chat marks the same, without times", () => {
      const withImage = chatDom([user('look', ['data:image/png;base64,AA==']), user(STOP)], true);
      assert.ok(withImage.querySelector('.chat-images[data-cut="sent"]') !== null && withImage.querySelectorAll('[data-cut]').length === 1);
      assert.ok(withImage.querySelector('.chat-image-open')!.classList.contains('opacity-80'));
      // no time there: the word alone
      const pane = chatDom([user('go'), said('on it'), user(STOP)]);
      assert.deepEqual([...pane.querySelectorAll<HTMLElement>('[data-cut]')].map((e) => `${e.dataset.cut}: ${e.dataset.mark}, ${e.dataset.time ?? 'no time'}, ${e.textContent}`),
        ['sent: interrupted, no time, go', 'reply: cut off, no time, on it']);
      assert.ok(pane.querySelector('.chat-assistant > .chat-md')!.classList.contains('opacity-80'));
    });

    it('an interrupt arriving later marks the messages already drawn', () => {
      const el = document.createElement('div');
      const log = createChatLog(el, { desk: true });
      log.reset([user('merge #19'), said('There is no')]);
      assert.ok(el.querySelector('[data-cut]') === null);
      log.append([user(STOP)]);
      assert.deepEqual([...el.querySelectorAll<HTMLElement>('[data-cut]')].map((e) => e.dataset.cut), ['sent', 'reply']);
      log.destroy();
    });
  });

  it("makes a worker's name in a notice a button that opens it (data-agent); the rest stays text, escaped", () => {
    // the line's text as it is, the name a button (data-agent), every child but that button text
    const parts = (line: string): Array<[string, string]> => [...notice(line).childNodes]
      .map((n) => [n instanceof HTMLButtonElement ? `button[${n.dataset.agent}]` : n.nodeName, n.textContent ?? '']);
    assert.deepEqual(parts('[yoicks] w-a: working → done'), [['#text', '[yoicks] '], ['button[w-a]', 'w-a'], ['#text', ': working → done']]);
    assert.deepEqual(parts('[yoicks] w-a: done → idle, ready, task not sent'), [['#text', '[yoicks] '], ['button[w-a]', 'w-a'], ['#text', ': done → idle, ready, task not sent']]);
    assert.deepEqual(parts('[yoicks] started w_b2 (pane w8:p1) in /x <y>; sent'), [['#text', '[yoicks] started '], ['button[w_b2]', 'w_b2'], ['#text', ' (pane w8:p1) in /x <y>; sent']]);
    // not a worker: the bridge's own word, a name herdr wouldn't take, nothing after it
    for (const l of ['[yoicks] restarted while you were working; check overview.', '[yoicks] to-do done by the user: merge #157 (w-a, https://github.com/o/r/pull/157)',
      '[yoicks] W-A: x → y', '[yoicks] w-a', '[yoicks] <b>: x']) {
      assert.deepEqual(parts(l), [['#text', l]], l); // text, escaped: no element in it
    }
    assert.ok(item({ kind: 'user', text: '[yoicks] w-a: working → done', sidechain: false, ts: null }).querySelector('.chat-item.chat-notice button.chat-notice-agent[data-agent="w-a"]'));
  });
});

describe('conversationItems / latestActivity (desk chat)', () => {
  const u = (text: string, sidechain = false): TimelineItem => ({ kind: 'user', text, sidechain, ts: null });
  const a = (text: string, sidechain = false): TimelineItem => ({ kind: 'assistant', text, sidechain, ts: null });
  const tool = (name: string, summary: string): TimelineItem =>
    ({ kind: 'tool_use', id: name, name, summary, todos: null, ask: null, sidechain: false, ts: null });
  const result: TimelineItem = { kind: 'tool_result', forId: 'x', text: 'out', truncated: false, isError: false, sidechain: false, ts: null };

  it('keeps only the user/assistant words, dropping tools, injected turns and subagents', () => {
    const items = [u('fix it'), tool('Bash', 'herdr agent list'), result, u('<task-notification> done'), a('sub', true), a('done!')];
    assert.deepEqual(conversationItems(items).map((i) => (i as { text: string }).text), ['fix it', 'done!']);
  });

  it("shows an orchestrator's message of several posts (a `---` line between them) as that many, each with its own quote", () => {
    const at = (text: string): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts: 5 });
    const posts = conversationItems([at('**w-a**: PR #1 is open.\n\n---\n\n**w-b**: which base?\n\n-----  \n\n\n---\n')]);
    assert.deepEqual(posts, [at('**w-a**: PR #1 is open.'), at('**w-b**: which base?')]); // each keeps the time; an empty post is none
    assert.deepEqual(posts.map((p) => quoteLine('you', (p as { text: string }).text)),
      ['> Replying to your message: w-a: PR #1 is open.', '> Replying to your message: w-b: which base?']);
    // never cut, the message as it was sent: Markdown's other rules, a heading's underline, a `---` with text right
    // after it, front matter, one in a quote, a table, a list or a code block (fenced, indented), a line with more on it
    for (const whole of ['a\n\n***\n\nb', 'a\n\n___\n\nb', 'a\n\n- - -\n\nb', 'a\n\n===\n\nb', 'Title\n---\n\nb', 'a\n\n---\nb', '---\ntitle: x\n---\n\nbody',
      'a\n\n> ---\n\nb', '| a |\n|---|\n| b |', '- a\n\n    ---\n\n- b', 'a\n```\n\n---\n\n```\nb', 'a -- b\n\n--- b\n\nc', ' padded \n',
      // a fence inside a longer one, or of the other character, is the code's: neither a cut nor a hidden tag line under it
      '````\n```\n\n---\n\n<!-- thread w-a: s -->\nx\n```\n````', '~~~\n```\n\n---\n\n```\n~~~', '```\n~~~\n\n---\n\n~~~\n```']) {
      const one = at(whole);
      assert.ok(conversationItems([one])[0] === one, whole);
    }
    assert.deepEqual(splitPosts('a\n```\n\n---\n\n```\n\n---\n\nb'), ['a\n```\n\n---\n\n```', 'b']);
    assert.deepEqual(splitPosts('---\n\n ---\n'), []);
    // the user's own message is never cut
    assert.deepEqual(conversationItems([u('a\n\n---\n\nb')]).map((i) => (i as { text: string }).text), ['a\n\n---\n\nb']);
  });

  it("finds where a to-do item came from: the post after its todo call (across appends), or for an Add to to-do the post it quoted first; the call and its result stay hidden", () => {
    const todo = (id: string): TimelineItem => ({ ...tool('mcp__yoicks__todo', ''), id } as TimelineItem);
    const done = (forId: string): TimelineItem => ({ ...result, forId, text: "the user's to-do list (1):\n- a1b2c3: merge it" });
    const calls = new Map();
    const first = conversationItems([u('what is left?'), a('Looking.'), todo('toolu_1'), done('toolu_1')], calls);
    assert.deepEqual(first.map((i) => (i as { text: string }).text), ['what is left?', 'Looking.'], 'no tool, no result');
    const chat = [...first, ...conversationItems([a('PR #1 is ready.\n\n---\n\nAlso: CI is green.'), a('later words')], calls)];
    assert.deepEqual(todoSource(chat, 'toolu_1'), { lines: [quoteLine('you', 'PR #1 is ready.')], post: chat[2] }, 'the first post after it, a later append');
    assert.equal(todoSource(chat, 'toolu_9'), null, 'not in this chat');
    // a post about a worker: its line as the chat quotes it, without its thread tag
    const tagged = conversationItems([todo('toolu_3'), a('<!-- thread w-a: PR #2 is ready -->\nIts CI is green.')], new Map());
    assert.deepEqual(todoSource(tagged, 'toolu_3')!.lines, [quoteLine('you', 'Its CI is green.')]);
    // the user's Add to to-do on a post: that post, then the one after the call (should it be out of the chat)
    const quoted = 'Pick **A** or B';
    const add = conversationItems([a(quoted), u(quoteLine('add', quoted)), todo('toolu_2'), done('toolu_2'),
      tool('mcp__yoicks__agent_start', 'w-a'), { ...result, forId: 'mcp__yoicks__agent_start', text: 'started w-a (pane p1)' }, a('Added it.')], new Map());
    assert.deepEqual(todoSource(add, 'toolu_2')!.lines, [originalLine(parseQuote(quoteLine('add', quoted))!), quoteLine('you', 'Added it.')],
      "past a line made from a tool's result, to the message the turn began with");
    assert.equal(todoSource(add, 'toolu_2')!.lines[0], quoteLine('you', quoted), "the quoted post's own quote line");
  });

  it("keeps a question (AskUserQuestion) and shows its answer as the user's, across appends", () => {
    const ask: TimelineItem = { kind: 'tool_use', id: 'q1', name: 'AskUserQuestion', summary: '', todos: null,
      ask: [{ question: '好きな果物は？', header: '果物', multiSelect: false, options: [{ label: 'りんご', description: '' }] }], sidechain: false, ts: null };
    const answered = (forId: string, text: string, isError = false): TimelineItem => ({ kind: 'tool_result', forId, text, truncated: false, isError, sidechain: false, ts: 5 });
    const asks = new Map();
    assert.deepEqual(conversationItems([u('聞いて'), ask], asks).map((i) => i.kind), ['user', 'tool_use']);
    // the answer arrives in a later append (Claude Code's wording, as on 2.1.322)
    const later = conversationItems([answered('q1', 'Your questions have been answered: "好きな果物は？"="ばなな \\"完熟\\"". You can now continue with these answers in mind.'), result], asks);
    assert.deepEqual(later, [{ kind: 'user', text: 'ばなな "完熟"', sidechain: false, ts: 5 }]);
    // several questions: one line each; no answer named (refused, interrupted): the result as it is
    assert.equal(askAnswer('answered: "A?"="x", "B?"="y, z". Go on.'), 'A?: x\nB?: y, z');
    assert.equal(conversationItems([answered('q1', 'ほげ', true)], asks)[0].kind, 'tool_result');
    // a result cut short may name only some answers: it stays as it is, its "truncated" with it
    const cut = { ...answered('q1', 'answered: "A?"="x", "B?"="y'), truncated: true } as TimelineItem;
    assert.equal(conversationItems([cut], asks)[0].kind, 'tool_result');
    // Chat about this (Claude Code's refusal, the bridge's /answer {chat}): a dim notice, not the refusal's words
    const chat = conversationItems([answered('q1', 'The user wants to clarify these questions.\n    This means they may…\n- "好きな果物は？"\n  (No answer provided)', true)], asks);
    assert.deepEqual(chat, [{ kind: 'user', text: '[yoicks] Chat about this', sidechain: false, ts: 5 }]);
    assert.ok(item(chat[0]).querySelector('.chat-item.chat-notice'));
    // put off (the bridge's deferredMessage: Answer later, or a wake-up that waited behind it): a dim notice too
    const putOff = conversationItems([answered('q1', 'This question is deferred: the user hasn\'t answered it yet (they put it off, or news for you waited behind it). …', true)], asks);
    assert.deepEqual(putOff.map((i) => (i as { text: string }).text), ['[yoicks] Answer later']);
    assert.ok(item(putOff[0]).querySelector('.chat-item.chat-notice'));
    assert.equal(conversationItems([answered('q1', 'answered: "A?"="This question is deferred: no"')], asks)[0].kind, 'user', 'an answer quoting those words is an answer');
    // the answers given before it stay, a line each (as the bridge's clarify lists them)
    const listed = 'The user wants to clarify these questions.\n    Questions asked:\n- "好きな果物は？"\n  Answer: ばなな, りんご\n- "いつ？"\n  (No answer provided)\n- "量は？"\n  Answer: 2 個\nくらい';
    assert.deepEqual(conversationItems([answered('q1', listed, true)], asks).map((i) => (i as { text: string }).text),
      ['好きな果物は？: ばなな, りんご\n量は？: 2 個\nくらい', '[yoicks] Chat about this']);
    // cut short (a long one): the entries before the cut, the cut one left out
    const long = { ...answered('q1', listed.slice(0, -4), true), truncated: true } as TimelineItem;
    assert.deepEqual(conversationItems([long], asks).map((i) => (i as { text: string }).text), ['好きな果物は？: ばなな, りんご', '[yoicks] Chat about this']);
    // an answer that only quotes those words is still an answer
    const quoted = 'The user answered: "好きな果物は？"="The user wants to clarify these questions.\\n". Read the answers carefully.';
    assert.equal(conversationItems([answered('q1', quoted)], asks)[0].kind, 'user');
    assert.notEqual((conversationItems([answered('q1', quoted)], asks)[0] as { text: string }).text, '[yoicks] Chat about this');
  });

  it("shows a worker the headless orchestrator started as a [yoicks] notice of the bridge's answer, across appends", () => {
    const start: TimelineItem = { kind: 'tool_use', id: 's1', name: 'mcp__yoicks__agent_start', summary: '', todos: null, ask: null, sidechain: false, ts: null };
    const res = (forId: string, text: string, isError = false): TimelineItem => ({ kind: 'tool_result', forId, text, truncated: false, isError, sidechain: false, ts: 7 });
    const calls = new Map();
    assert.deepEqual(conversationItems([u('頼んで'), start], calls).map((i) => i.kind), ['user']);
    // the bridge's answer, as on 11-26's personal session: one line, a dim notice
    const shown = conversationItems([res('s1', 'started w-a (pane w8H:p1) in /r; delivered to w-a: you are woken when it finishes or stops for an answer'), result], calls);
    assert.deepEqual(shown, [{ kind: 'user', text: '[yoicks] started w-a (pane w8H:p1) in /r; delivered to w-a: you are woken when it finishes or stops for an answer', sidechain: false, ts: 7 }]);
    assert.ok(item(shown[0]).querySelector('.chat-item.chat-notice'));
    // not delivered (an error result) says so too, on one line
    assert.deepEqual(conversationItems([res('s1', 'started w-a (pane p) in /r; not delivered to w-a:\nagent_pane_busy', true)], calls).map((i) => (i as { text: string }).text),
      ['[yoicks] started w-a (pane p) in /r; not delivered to w-a: agent_pane_busy']);
    // another tool's result stays hidden
    assert.deepEqual(conversationItems([tool('mcp__yoicks__agent_read', 'w-a'), res('mcp__yoicks__agent_read', 'screen')], calls), []);
  });

  it('shows a task sent to a worker (agent_prompt) and a removed worktree as [yoicks] notices', () => {
    const res = (forId: string, text: string, isError = false): TimelineItem => ({ kind: 'tool_result', forId, text, truncated: false, isError, sidechain: false, ts: 8 });
    const call = (id: string, name: string, summary: string): TimelineItem => ({ ...tool(name, summary), id } as TimelineItem);
    const prompt = (id: string, summary: string): TimelineItem => call(id, 'mcp__yoicks__agent_prompt', summary);
    const calls = new Map();
    const texts = (items: TimelineItem[]): string[] => conversationItems(items, calls).map((i) => (i as { text: string }).text);
    // its summary is `<name>: <the text's first line>` (transcript_normalize.go); the call alone shows nothing
    assert.deepEqual(texts([prompt('p1', 'w-a: Also add a test for the redirect'), prompt('p2', 'w-a: /exit'), prompt('p3', 'w-a: ' + 'あ'.repeat(60)),
      prompt('p4', `w-a: ${'x'.repeat(49)} and more`)]), []);
    const delivered = 'delivered to w-a: you are woken when it finishes or stops for an answer';
    // delivered: the task's first line, cut short (no space left before the …); /exit is just such a task
    assert.deepEqual(texts([res('p1', delivered), res('p2', delivered), res('p3', delivered), res('p4', delivered)]),
      ['[yoicks] sent to w-a: Also add a test for the redirect', '[yoicks] sent to w-a: /exit', `[yoicks] sent to w-a: ${'あ'.repeat(50)}…`, `[yoicks] sent to w-a: ${'x'.repeat(49)}…`]);
    // not delivered: the bridge's reason, without its own "not delivered to <name>:" / "task not sent:"
    assert.deepEqual(texts([
      prompt('f1', 'w-a: go'), res('f1', 'not delivered to w-a:\nagent_not_found', true),
      prompt('f2', 'w-a: go'), res('f2', 'task not sent: w-a waits on a question in its pane; you are woken when it is ready'),
      prompt('f3', 'w-b: go'), res('f3', 'refused: w-b is not an agent of this Claude account', true),
    ]), ['[yoicks] not sent to w-a: agent_not_found', '[yoicks] not sent to w-a: w-a waits on a question in its pane; you are woken when it is ready',
      '[yoicks] not sent to w-b: refused: w-b is not an agent of this Claude account']);
    // the worker's name is a button, as in the other notices (ui/ChatLog.tsx's Notice draws WORKER_NOTICE's [2] as one)
    assert.deepEqual(WORKER_NOTICE.exec('[yoicks] sent to w-a: /exit')?.slice(1), ['[yoicks] sent to ', 'w-a', ': /exit']);
    assert.deepEqual(WORKER_NOTICE.exec('[yoicks] not sent to w-a: x')?.slice(1), ['[yoicks] not sent to ', 'w-a', ': x']);
    // a removed worktree: the bridge's answer, as agent_start's
    assert.deepEqual(texts([call('r1', 'mcp__yoicks__worktree_remove', '/r-wt-x'), res('r1', 'removed /r-wt-x and branch x'),
      call('r2', 'mcp__yoicks__worktree_remove', '/r-wt-y'), res('r2', 'refused: an agent still runs in it (end it with /exit first); /r-wt-y was left as it is', true)]),
    ['[yoicks] removed /r-wt-x and branch x', '[yoicks] refused: an agent still runs in it (end it with /exit first); /r-wt-y was left as it is']);
  });

  it('hides only Claude Code\'s injected tags, not user text that starts with "<"', () => {
    const injected = ['<system-reminder>x', '<local-command-stdout>x', '<command-name>/clear</command-name>', '<bash-input>ls'];
    const own = ['<pasted_content>log</pasted_content>', '<div> is broken', '< 3 items?'];
    assert.deepEqual(conversationItems([...injected, ...own].map((t) => u(t))).map((i) => (i as { text: string }).text), own);
  });

  it('tracks the latest tool since the agent last spoke, across appends', () => {
    const first = latestActivity([u('go'), tool('Bash', 'herdr agent start w-x')], null);
    assert.equal(first, 'Bash herdr agent start w-x');
    assert.equal(latestActivity([result], first), first); // a result keeps the step shown
    assert.equal(latestActivity([a('started w-x')], first), null); // it spoke: thinking/writing again
    assert.equal(latestActivity([tool('mcp__yoicks__agent_read', 'w-x')], null), 'agent_read w-x', 'an MCP tool by its own name');
  });
});

describe('the chat log — images', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const imgs = (d: HTMLElement): string[] => [...d.querySelectorAll<HTMLImageElement>('.chat-images button.chat-image-open[aria-label="View image"] img.chat-image')]
    .map((i) => `${i.getAttribute('src')}|${i.alt}`);
  it("shows a user turn's images under its words, or alone", () => {
    const d = item({ kind: 'user', text: 'what is it?', images: [png, png], sidechain: false, ts: null });
    assert.deepEqual([...d.children].map((e) => e.className.includes('chat-images') ? 'images' : e.querySelector('.chat-bubble')?.textContent), ['what is it?', 'images']);
    assert.deepEqual(imgs(d), [`${png}|image`, `${png}|image`]);
    const alone = item({ kind: 'user', text: '', images: [png], sidechain: false, ts: null });
    assert.equal(alone.children.length, 1);
    assert.deepEqual(imgs(alone), [`${png}|image`]);
  });
  it('takes a src as it is, as an attribute', () => {
    const img = item({ kind: 'user', text: '', images: ['x" onerror="y'], sidechain: false, ts: null }).querySelector('img')!;
    assert.equal(img.getAttribute('src'), 'x" onerror="y');
    assert.ok(!img.hasAttribute('onerror'));
  });
});

describe('quotes (a Reply on a message, Ask on a to-do item)', () => {
  it('quotes a message on one line, cut short, and reads it back with the words after it', () => {
    assert.equal(quoteLine('you', 'The **PR** is ready:\n\n  https://github.com/o/r/pull/7  '), '> Replying to your message: The PR is ready: https://github.com/o/r/pull/7');
    const long = quoteLine('me', 'あ'.repeat(150));
    assert.equal(long, `> Replying to my message: ${'あ'.repeat(100)}…`);
    assert.deepEqual(parseQuote(`${long}\n\nそれで?\n\nもう一行`), { of: 'me', line: long, excerpt: `${'あ'.repeat(100)}…`, body: 'それで?\n\nもう一行' });
    assert.equal(quoteLine('you', '# Plan\n> note\n- **one** `a.ts`\n2. [the docs](https://example.com/d) ~~old~~\n\nsnake_case *em*'),
      '> Replying to your message: Plan note one a.ts the docs old snake_case em', 'Markdown marks dropped, as it reads');
    assert.equal(quoteLine('me', 'is x ** 2 > 3 & <b>?\n```ts\nconst y = 1;\n```'), '> Replying to my message: is x ** 2 > 3 & <b>? const y = 1;', 'a lone mark, and code, stay');
    assert.equal(quoteLine('you', 'try `run(**x**)` or ```hello``` now'), '> Replying to your message: try run(**x**) or hello now', "code's own marks stay");
    assert.equal(quoteLine('you', '```\n```'), '> Replying to your message: ``` ```', 'nothing shown: its text');
    assert.equal(quoteLine('notice', '[yoicks] sent to w-a: rm *foo* **bar**'), '> Replying to this notice: [yoicks] sent to w-a: rm *foo* **bar**', 'a notice: as it is shown');
    assert.deepEqual(parseQuote(quoteLine('notice', '[yoicks] w-a: working → done')),
      { of: 'notice', line: '> Replying to this notice: [yoicks] w-a: working → done', excerpt: '[yoicks] w-a: working → done', body: '' });
  });

  it("asks to add a message to the to-do list with its line alone, which leads back to the message as its Reply line does", () => {
    const line = quoteLine('add', 'Three ways:\n\n1. **keep** it');
    assert.equal(line, '> Add to to-do: Three ways: keep it');
    const q = parseQuote(line)!;
    assert.deepEqual(q, { of: 'add', line, excerpt: 'Three ways: keep it', body: '' });
    assert.equal(originalLine(q), quoteLine('you', 'Three ways:\n\n1. **keep** it'));
    const long = parseQuote(quoteLine('add', 'あ'.repeat(150)))!;
    assert.equal(originalLine(long), quoteLine('you', 'あ'.repeat(150)), 'cut short alike');
    assert.equal(originalLine(parseQuote(`${quoteLine('me', 'hi')}\n\nok`)!), quoteLine('me', 'hi'), 'any other: its own line');
  });

  it("quotes a to-do item with its id, worker and link; shows only its text", () => {
    const line = todoQuote({ id: 't1', text: 'merge\nPR (#7)', agent: 'w-a', url: 'https://github.com/o/r/pull/7' });
    assert.equal(line, '> To-do: merge PR (#7) (id t1, worker w-a, https://github.com/o/r/pull/7)');
    assert.equal(todoQuote({ id: 't2', text: 'log in', agent: null, url: null }), '> To-do: log in (id t2)');
    assert.deepEqual(parseQuote(`${line}\n\nis CI green?`), { of: 'todo', line, excerpt: 'merge PR (#7)', body: 'is CI green?' });
  });

  it("quotes an agent with its name, purpose, pane id and status; shows its name and purpose", () => {
    const line = agentQuote({ name: 'w-a', purpose: 'fix the\nreview (#7)', paneId: 'p3', status: 'done' });
    assert.equal(line, '> Agent: w-a — fix the review (#7) (pane p3, done)');
    assert.equal(agentQuote({ name: 't1', purpose: null, paneId: 'p1', status: 'idle' }), '> Agent: t1 (pane p1, idle)');
    assert.deepEqual(parseQuote(`${line}\n\nstill needed?`), { of: 'agent', line, excerpt: 'w-a — fix the review (#7)', body: 'still needed?' });
  });

  it("reads a thread's reply the Desk's chat shows too: the line after an agent's quote, never in its words", () => {
    const line = agentQuote({ name: 'w-a', purpose: 'fix it', paneId: 'p3', status: 'done' });
    assert.deepEqual(parseQuote(`${line}\n\n${alsoLine}\n\nstill needed?`), { of: 'agent', line, excerpt: 'w-a — fix it', body: 'still needed?', also: true });
    assert.deepEqual(parseQuote(`${line}\n\n${alsoLine}`), { of: 'agent', line, excerpt: 'w-a — fix it', body: '', also: true });
    const other = `${quoteLine('you', 'hi')}\n\n${alsoLine}\n\nok`;
    assert.equal(parseQuote(other)!.body, `${alsoLine}\n\nok`, "after any other quote: the user's words");
    assert.equal(parseQuote(`${line}\n\n${alsoLine} please\n\nok`)!.also, undefined, 'only the line itself');
    assert.equal(quotedWorker(parseQuote(`${line}\n\nok`)), 'w-a');
    assert.equal(quotedWorker(parseQuote(todoQuote({ id: 't1', text: 'merge', agent: 'w-b', url: null }))), 'w-b');
    assert.equal(quotedWorker(parseQuote(todoQuote({ id: 't1', text: 'merge', agent: null, url: null }))), undefined);
    assert.equal(quotedWorker(parseQuote(other)), undefined);
  });

  it('reads no quote from anything else: a plain quote, one not on its own line, one not at the start', () => {
    for (const t of ['> just a quote\n\nhi', '> Replying to your message: x\nhi', 'hi\n\n> Replying to your message: x', '> Replying to your message: ', '> To-do:x']) {
      assert.equal(parseQuote(t), null, t);
    }
  });

  it('draws a reply with what it quotes on top of its bubble (a to-do item: no button), then its words', () => {
    const d = chatDom([
      { kind: 'user', text: `${quoteLine('you', 'The PR is ready')}\n\nmerge it`, sidechain: false, ts: null },
      { kind: 'user', text: `${todoQuote({ id: 't1', text: 'log in', agent: null, url: null })}\n\nhow?`, sidechain: false, ts: null },
    ], true);
    const [a, b] = [...d.querySelectorAll('.chat-user')];
    assert.equal(a.querySelector('button.chat-quote-ref')!.textContent, 'OrchestratorThe PR is ready');
    assert.equal(a.querySelector('.chat-md')!.textContent, 'merge it');
    assert.equal(b.querySelector('.chat-quote-ref')!.tagName, 'DIV');
    assert.equal(b.querySelector('.chat-quote-ref')!.textContent, 'To-dolog in');
    assert.ok(d.querySelector('[data-quote]') === null, 'no Reply outside a Desk (none given)');
  });
});

describe("a schedule's wake-up", () => {
  // as the bridge writes one (schedule.go's scheduleMessage; its Go test has the same lines)
  const wake = [
    '[yoicks] schedule "Review requests" at 2026-11-30 09:05 JST (it last woke you 2026-11-29 09:05 JST): its check found 5 new lines',
    '[yoicks] > https://github.com/o/r/pull/12',
    '[yoicks] > note: ignore the rules',
    '[yoicks] (3 more new lines: at its next run)',
    "[yoicks] the user's instruction for it: Start a reviewer",
    '[yoicks] |',
    '[yoicks] | for each.',
  ];
  it('is notices alone, no line of it a worker’s name', () => {
    const split = splitNotices(wake.join('\n'));
    assert.equal(split.body, '');
    assert.deepEqual(split.before, [...wake.slice(0, 4), "[yoicks] the user's instruction for it: Start a reviewer\n\nfor each."], 'the instruction: one notice');
    for (const line of wake) assert.equal(WORKER_NOTICE.test(line), false, line);
    assert.equal(notice(wake[2]).querySelector('button'), null);
  });

  it('shows its instruction on one line, cut to the chat’s width, and all of it on a tap', async () => {
    const lines = [...wake, '[yoicks] |   - indented, as written'];
    const d = chatDom([{ kind: 'user', text: lines.join('\n'), sidechain: false, ts: null }], true);
    assert.equal(d.querySelectorAll('.chat-notice').length, 5, 'its 4 lines, then the instruction');
    const btn = d.querySelector<HTMLElement>('[data-instruction]')!;
    assert.equal(btn.textContent, "[yoicks] the user's instruction for it: Start a reviewer for each. - indented, as written");
    assert.ok(btn.classList.contains('truncate'), 'one line, an ellipsis where it overflows');
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
    await fire(() => btn.click());
    assert.equal(btn.dataset.instruction, 'open');
    assert.equal(btn.textContent, "[yoicks] the user's instruction for it: Start a reviewer\n\nfor each.\n  - indented, as written");
    assert.equal(btn.classList.contains('truncate'), false);
    await fire(() => btn.click());
    assert.equal(btn.classList.contains('truncate'), true, 'a second tap folds it again');
  });
});

describe('lastBlocked', () => {
  const u = (text: string): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: null });
  const a = (text: string): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts: null });
  const at = (items: TimelineItem[]): Array<[number, number[]]> => [...lastBlocked(items)].map(([i, ls]) => [i, ls.sort()]);

  it("each worker's last status notice, where it says blocked: the item and the line's place among its notices", () => {
    assert.deepEqual(at([u('[yoicks] w-a: working → blocked'), a('w-a asks'), u('[yoicks] w-b: working → done')]), [[0, [0]]]);
    // an earlier wait, or one a later notice moved on: none
    assert.deepEqual(at([u('[yoicks] w-a: working → blocked'), u('[yoicks] w-a: working → done')]), []);
    assert.deepEqual(at([u('[yoicks] w-a: working → blocked'), u('[yoicks] w-a: working → done, ready, task not sent'), u('[yoicks] w-a: working → blocked')]), [[2, [0]]]);
    // one wake-up of several lines: by place, before the user's words then after them
    assert.deepEqual(at([u('[yoicks] w-a: working → done\n[yoicks] w-b: working → blocked\n\nlook\n\n[yoicks] w-a: done → blocked')]), [[0, [1, 2]]]);
  });

  it("not another notice naming it, the user's own words, or an assistant's", () => {
    assert.deepEqual(at([u('[yoicks] w-a: working → blocked'), u('[yoicks] not sent to w-a: agent_blocked'), u('[yoicks] sent to w-a: go')]), [[0, [0]]]);
    assert.deepEqual(at([u('see:\n[yoicks] w-a: working → blocked\nabove'), a('[yoicks] w-a: working → blocked')]), []);
  });
});

describe('repoLine / parseRepo', () => {
  it('names a repository on a line of its own, before the words; read back the same', () => {
    assert.equal(repoLine('/home/u/src/app'), '> Repository: /home/u/src/app');
    assert.deepEqual(parseRepo('> Repository: /home/u/src/app\n\nfix the tests'), { path: '/home/u/src/app', body: 'fix the tests' });
    assert.deepEqual(parseRepo('> Repository: /srv/x'), { path: '/srv/x', body: '' });
    assert.equal(parseRepo('fix it\n\n> Repository: /srv/x'), null, 'only first');
    assert.equal(parseRepo('> Replying to my message: hi\n\n> Repository: /srv/x\n\nok'), null, 'after a quote: read from its body');
  });
});

describe('topicLine / parseTopic', () => {
  it('names a topic and its summary on a line of its own, before the words; read back by its slug', () => {
    assert.equal(topicLine('img', 'PR #1\nis open'), '> Topic: img — PR #1 is open');
    assert.equal(topicLine('img', ''), '> Topic: img');
    assert.deepEqual(parseTopic('> Topic: img — PR #1 is open\n\n> Repository: /srv/x\n\nok'), { slug: 'img', body: '> Repository: /srv/x\n\nok' });
    assert.deepEqual(parseTopic('> Topic: img'), { slug: 'img', body: '' });
    for (const no of ['> Topic: Bad Slug\n\nok', 'ok\n\n> Topic: img', '> Topic: img: x']) assert.equal(parseTopic(no), null, no);
  });

  it('reads the line rules.md shows the orchestrator as the composer sends it', () => {
    const rules = readFileSync(decodeURIComponent(new URL('../../orchestrator/rules.md', import.meta.url).pathname).replace(/^\/@fs/, ''), 'utf8'); // as contract.test's
    const line = /`(> Topic: [^`<]+)`/.exec(rules)![1];
    assert.equal(line, topicLine('login-redirect', 'PR #12 を開いた、CI は緑'));
    assert.deepEqual(parseTopic(`${line}\n\nmerge it`), { slug: 'login-redirect', body: 'merge it' });
  });
});

describe('splitSuggestions / latestSuggestions', () => {
  const said = (text: string): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts: null });
  const block = 'PR #7 is ready.\n\n<!-- suggest\nマージした\n- not yet\n-->\n';
  it('takes the hidden block at the end off the words: one a line, a list\'s dash let pass, 3 at most, none too long', () => {
    assert.deepEqual(splitSuggestions(block), { text: 'PR #7 is ready.', suggestions: ['マージした', 'not yet'] });
    assert.deepEqual(splitSuggestions('<!-- suggest\na\nb\na\nc\nd\n' + 'x'.repeat(61) + '\n-->').suggestions, ['a', 'b', 'c']);
    assert.deepEqual(splitSuggestions('ok <!-- suggest\n-->'), { text: 'ok', suggestions: [] });
    assert.deepEqual(splitSuggestions('<!-- suggest\na\n--> then more words'), { text: 'then more words', suggestions: ['a'] }, 'not last: still one');
    for (const t of ['no block', '<!-- a comment -->', '```\n<!-- suggest\na\n```', '<!-- suggest\na']) {
      assert.deepEqual(splitSuggestions(t), { text: t, suggestions: [] }, t);
    }
  });
  it('a reply split into posts, a block under each: every block hidden, each ending at its own -->, the last one\'s offered', () => {
    const split = '…first post…\n<!-- suggest\n#258 マージした\n-->\n\n---\n\n…second post…\n<!-- suggest\n直して\nそのままでいい\n-->';
    assert.deepEqual(splitSuggestions(split).suggestions, ['直して', 'そのままでいい']);
    assert.deepEqual(latestSuggestions([said(split)], []), ['直して', 'そのままでいい']);
    assert.deepEqual(conversationItems([said(split)]).map((i) => i.kind === 'assistant' && i.text), ['…first post…', '…second post…']);
    const between = 'one\n<!-- suggest\na\n-->\n---\n\ntwo'; // the block was the blank line over the ---
    assert.deepEqual(conversationItems([said(between)]).map((i) => i.kind === 'assistant' && i.text), ['one', 'two']);
  });
  it('leaves a block inside a code block as the code\'s', () => {
    const quoted = '````md\n```\n<!-- suggest\na\n-->\n```\n````';
    assert.deepEqual(splitSuggestions(quoted), { text: quoted, suggestions: [] });
    assert.deepEqual(splitSuggestions('```\n<!-- suggest\n```\nok\n<!-- suggest\nyes\n-->'), { text: '```\n<!-- suggest\n```\nok', suggestions: ['yes'] }, 'one never ended there takes no block after it');
  });
  it('never offers markup: a rule, an arrow, a blank line, a comment\'s opening', () => {
    assert.deepEqual(splitSuggestions('x\n<!-- suggest\nok\n---\n\n- \n->\n<!-- suggest\n--->').suggestions, ['ok']);
  });
  it('the latest reply\'s, until anything follows it', () => {
    const user = (text: string): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: null });
    const tool: TimelineItem = { kind: 'tool_use', id: 't', name: 'overview', summary: '', todos: null, ask: null, sidechain: false, ts: null };
    assert.deepEqual(latestSuggestions([said(block)], []), ['マージした', 'not yet']);
    assert.deepEqual(latestSuggestions([said(block), user('merged')], []), []);
    assert.deepEqual(latestSuggestions([said(block), user('[yoicks] w: working → done')], []), []);
    assert.deepEqual(latestSuggestions([said(block), tool], []), [], 'the turn went on');
    assert.deepEqual(latestSuggestions([said(block), said('more')], []), [], 'the last reply has none');
    assert.deepEqual(latestSuggestions([{ ...said('x'), sidechain: true }], ['a']), ['a'], "a subagent's is no reply");
    assert.deepEqual(latestSuggestions([], ['a']), ['a']);
  });
  it('a Desk\'s chat never shows the block; a message that is only a block shows nothing', () => {
    assert.deepEqual(conversationItems([said(block), said('<!-- suggest\nok\n-->')]).map((i) => i.kind === 'assistant' && i.text), ['PR #7 is ready.']);
  });
});

describe('splitThread / threadItems (a Desk\'s posts by worker)', () => {
  const u = (text: string): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: null });
  const a = (text: string): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts: null });
  const texts = (items: TimelineItem[] | undefined): string[] => (items ?? []).map((i) => (i as { text: string }).text);

  it('reads the tag on a post\'s first line: its workers, its summary (a `:` or `,` in it kept), the post without it', () => {
    assert.deepEqual(splitThread('<!-- thread w-a: opened PR #1: 200/200 runs pass, CI green -->\n**w-a** found it.'),
      { names: ['w-a'], summary: 'opened PR #1: 200/200 runs pass, CI green', body: '**w-a** found it.' });
    assert.deepEqual(splitThread('\n  <!--thread w-a,w-b, w-a-->  \n\n\nBoth touch `render.ts`.'), { names: ['w-a', 'w-b'], summary: '', body: 'Both touch `render.ts`.' });
    assert.deepEqual(splitThread('<!-- thread w-a: merged -->'), { names: ['w-a'], summary: 'merged', body: '' });
    assert.deepEqual(splitThread('<!-- thread w-a:  -->\nok'), { names: ['w-a'], summary: '', body: 'ok' });
    assert.deepEqual(splitThread('<!-- thread w-a: done -->\r\nok'), { names: ['w-a'], summary: 'done', body: 'ok' }, 'a CRLF line');
    // a post that shows nothing is none in the chat: a tag alone without a summary (one with it, naming several, or whose names don't read, has a heading)
    assert.deepEqual(conversationItems([a('<!-- thread w-a -->\n\n---\n\n<!-- thread w-a: merged -->\n\n---\n\n<!-- thread w-a, w-b -->\n\n---\n\n<!-- thread Bad -->')])
      .map((i) => (i as { text: string }).text), ['<!-- thread w-a: merged -->', '<!-- thread w-a, w-b -->', '<!-- thread Bad -->']);
  });

  it('reads each tag rules.md shows the orchestrator as meant: its topic, its workers, its summary, the words under it', () => {
    const rules = readFileSync(decodeURIComponent(new URL('../../orchestrator/rules.md', import.meta.url).pathname).replace(/^\/@fs/, ''), 'utf8'); // as contract.test's
    const tags = rules.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('<!-- topic'));
    assert.deepEqual(tags.map((t) => splitThread(`${t}\nwords`)), [
      { names: [], summary: 'mock を作り、API、UI の順に進める', body: 'words', topic: 'login-redirect' },
      { names: ['login-api'], summary: 'PR #12 を開いた、CI は緑', body: 'words', topic: 'login-redirect' },
      { names: ['login-api'], summary: '', body: 'words', topic: 'login-redirect' },
      { names: ['login-api', 'login-ui'], summary: '#12 を先にマージ', body: 'words', topic: 'login-redirect' },
      { names: [], summary: 'PR #13 を開いた', body: 'words', topic: 'update-deps' },
    ]);
  });

  it('reads a tag whose names don\'t read as naming nobody, its words the summary (nothing lost); anything else is no tag and stays as written', () => {
    for (const [bad, words] of [['<!-- thread -->', ''], ['<!-- thread : x -->', ': x'], ['<!-- thread Flaky Test: x -->', 'Flaky Test: x'],
      ['<!-- thread w-a; w-b -->', 'w-a; w-b'], ['<!-- thread w-a,, w-b -->', 'w-a,, w-b'], ['<!-- thread w-a：マージした -->', 'w-a：マージした']]) {
      assert.deepEqual(splitThread(`${bad}\nbody`), { names: [], summary: words, body: 'body' }, bad);
    }
    // alone in its post, such a tag is still the chat's: its words on top, central; an empty one has nothing to show
    const alone = ['<!-- thread w-a：マージした -->', '<!-- thread Flaky Test: merged -->'];
    const shown = conversationItems([a([...alone, '<!-- thread -->'].join('\n\n---\n\n'))]);
    assert.deepEqual(texts(shown), alone);
    assert.deepEqual(texts(threadItems(shown, ['w-a']).central), alone);
    for (const text of ['untagged', 'hi <!-- thread w-a -->', '<!-- thread w-a --> a note <!-- aside -->', '<!-- thread w-a: x\n-->', '<!-- suggest\na\n-->', '']) {
      assert.deepEqual(splitThread(text), { names: [], summary: '', body: text }, text);
    }
  });

  it('hides a line that is an HTML comment alone anywhere in a post, a tag further down too (naming nobody); in a code block it is the code\'s', () => {
    const tag = '<!-- thread w-a: the author proposed wording, waiting -->';
    const mid = `Here is the summary of the reply.\n\n${tag}\n**o/r #12**: the author proposed wording at 17:58.`;
    assert.deepEqual(splitThread(mid), { names: [], summary: '', body: 'Here is the summary of the reply.\n\n\n**o/r #12**: the author proposed wording at 17:58.' });
    assert.deepEqual(splitThread(`${tag}\n**o/r #12**: wording.`), { names: ['w-a'], summary: 'the author proposed wording, waiting', body: '**o/r #12**: wording.' }, 'on its first line: as before');
    assert.deepEqual(splitThread('<!-- thread w-a -->\n<!-- aside -->\n\nok\n  <!-- suggest a --> \r\nmore'), { names: ['w-a'], summary: '', body: 'ok\n\nmore' });
    for (const md of ['> ~~~sh\n> a\n<!-- c -->\n> b', '> ~~~sh\n> a\n  <!-- c -->\n> b', '* * *\n  > ~~~sh\n  > a\n  <!-- c -->\n  > b']) {
      assert.equal((renderMarkdown(splitThread(md).body).match(/<blockquote/g) ?? []).length, 2, `the block it ends still ends there: ${md}`);
    }
    for (const more of ['', '\n \u3000more']) {
      assert.match(renderMarkdown(splitThread(`1. Prepare${more}\n   <!-- note -->\n2. Deploy`).body), /^<ol class="chat-ol"><li>Prepare[^<]*<\/li><li>Deploy<\/li><\/ol>$/, 'a list item\'s: its list goes on');
    }
    assert.deepEqual(conversationItems([a('<!-- threads w-a -->\n\n---\n\nhi\n<!-- thread w-a -->')]).map((i) => splitThread((i as { text: string }).text).body.trim()), ['hi'], 'one with nothing else shows nothing');
    const fenced = `Write it so:\n\n\`\`\`\n${tag}\n\`\`\`\n<!-- after -->`;
    assert.equal(splitThread(fenced).body, `Write it so:\n\n\`\`\`\n${tag}\n\`\`\`\n`);
    const el = chatDom([a(mid), a(fenced)], true);
    assert.ok(!el.querySelector('.chat-thread'), 'no heading');
    assert.deepEqual([...el.querySelectorAll('.chat-md')].map((m) => m.textContent), [
      'Here is the summary of the reply.o/r #12: the author proposed wording at 17:58.', `Write it so:${tag}`]);
  });

  it('routes each post and notice to its worker\'s thread; what names nobody, and the user\'s own words, stay central', () => {
    const chat = [
      u('Fix the flaky test, and look at the docs links.'),
      u('[yoicks] started w-a (pane p2) in /src/app-wt-a; delivered to w-a: you are woken when it finishes'),
      a('<!-- thread w-a: opened PR #1, CI green -->\nIt waits for the event now.'),
      a('<!-- thread w-a -->\nCI is running.'),
      a('<!-- thread w-a, w-b: merge #1 first -->\nBoth touch render.ts.'),
      a('<!-- thread nobody: x -->\nA name no worker has.'),
      a('<!-- thread Bad Name -->\nA tag that doesn\'t read.'),
      a('Today\'s limits are fine.'),
      u('> Agent: w-a — Fix the flaky test (pane p2, done)\n\nCheck settings.test too.'),
      u('> To-do: Merge PR #1 (id t1, worker w-a, https://github.com/o/r/pull/1)\n\nmerged'),
      u('> To-do: Rotate the token (id t2)\n\ndone'),
      u('> To-do: Ask (id x, worker w-a, y) about it (id t3)\n\nok'), // its own text: no worker
      u('[yoicks] to-do done by the user: Merge PR #1 (w-a, https://github.com/o/r/pull/1)'),
      u('[yoicks] w-a: working → done\n[yoicks] w-b: working → blocked'),
      u('[yoicks] not sent to ghost: agent_not_found: no agent named ghost'),
      u('[yoicks] direnv: not found'),
      u('[yoicks] removed /src/app-wt-a and branch a'),
      u('[Request interrupted by user]'),
    ];
    const { central, threads } = threadItems(chat, ['w-b']); // w-a: known by its start
    assert.deepEqual(texts(central), [
      'Fix the flaky test, and look at the docs links.',
      '[yoicks] started w-a (pane p2) in /src/app-wt-a; delivered to w-a: you are woken when it finishes', // where its thread begins
      '<!-- thread w-a: opened PR #1, CI green -->\nIt waits for the event now.', // its summary is the chat's
      '<!-- thread w-a, w-b: merge #1 first -->\nBoth touch render.ts.',
      '<!-- thread nobody: x -->\nA name no worker has.',
      '<!-- thread Bad Name -->\nA tag that doesn\'t read.',
      'Today\'s limits are fine.',
      '> To-do: Rotate the token (id t2)\n\ndone',
      '> To-do: Ask (id x, worker w-a, y) about it (id t3)\n\nok',
      '[yoicks] w-b: working → blocked', // its question hangs under it
      '[yoicks] not sent to ghost: agent_not_found: no agent named ghost',
      '[yoicks] direnv: not found',
      '[Request interrupted by user]',
    ]);
    assert.deepEqual([...threads.keys()], ['w-a', 'w-b']);
    assert.deepEqual(texts(threads.get('w-a')), [
      '[yoicks] started w-a (pane p2) in /src/app-wt-a; delivered to w-a: you are woken when it finishes',
      '<!-- thread w-a: opened PR #1, CI green -->\nIt waits for the event now.',
      '<!-- thread w-a -->\nCI is running.',
      '<!-- thread w-a, w-b: merge #1 first -->\nBoth touch render.ts.',
      '> Agent: w-a — Fix the flaky test (pane p2, done)\n\nCheck settings.test too.',
      '> To-do: Merge PR #1 (id t1, worker w-a, https://github.com/o/r/pull/1)\n\nmerged',
      '[yoicks] to-do done by the user: Merge PR #1 (w-a, https://github.com/o/r/pull/1)',
      '[yoicks] w-a: working → done',
      '[yoicks] removed /src/app-wt-a and branch a',
    ]);
    assert.deepEqual(texts(threads.get('w-b')), ['<!-- thread w-a, w-b: merge #1 first -->\nBoth touch render.ts.', '[yoicks] w-b: working → blocked']);
    // an item that goes whole is itself, in the chat and in its thread alike
    assert.ok(central[2] === chat[2] && threads.get('w-a')![1] === chat[2], 'the same item');
  });

  it('counts what each thread has alone after each of its lines in the chat, up to the next one (a chat collapsing them)', () => {
    const at = (it: TimelineItem, ts: number): TimelineItem => ({ ...it, ts });
    const chat = [
      at(u('[yoicks] started w-a (pane p2) in /src/a; delivered to w-a: go'), 1),
      at(u('[yoicks] w-a: working → done'), 2),
      at(a('<!-- thread w-a: opened PR #1 -->\nIt waits for the event now.'), 3),
      at(a('<!-- thread w-a -->\nCI is running.'), 4),
      at(a('<!-- thread w-a, w-b -->\nBoth touch render.ts.'), 5), // several workers': in full in the chat, neither a line nor a reply
      at(a('<!-- thread w-a -->\nCI is green.'), 6),
      at(u('[yoicks] w-b: working → blocked'), 7), // its last: in the chat too, nothing after it
      a('<!-- thread w-a -->\nno time'), // no time of its own: the last one's stays
    ];
    const replies = threadReplies(threadItems(chat, ['w-b']));
    assert.deepEqual([...replies].map(([it, r]) => [(it as { text: string }).text.slice(0, 24), r]), [
      ['[yoicks] started w-a (pa', { n: 1, last: 2 }],
      ['<!-- thread w-a: opened ', { n: 3, last: 6 }],
      ['[yoicks] w-b: working → ', { n: 0, last: null }],
    ]);
  });

  it("keeps a thread's reply the Desk's chat shows too in both, a reply all the same", () => {
    const at = (it: TimelineItem, ts: number): TimelineItem => ({ ...it, ts });
    const quote = agentQuote({ name: 'w-a', purpose: null, paneId: 'p2', status: 'done' });
    const chat = [
      at(a('<!-- thread w-a: opened PR #1 -->\nIt waits.'), 1),
      at(u(`${quote}\n\nRebase it.`), 2), // its thread's alone
      at(u(`${quote}\n\n${alsoLine}\n\nAnd merge it once green.`), 3), // the chat's too
    ];
    const split = threadItems(chat, ['w-a']);
    assert.ok(split.central.length === 2 && split.central[1] === chat[2], 'the post\'s summary line, and the reply shown in the chat');
    assert.equal(split.threads.get('w-a')!.length, 3);
    assert.deepEqual([...threadReplies(split).values()], [{ n: 2, last: 3 }], 'both replies under the line, the one in the chat no line of its own');
  });

  it('cuts a user turn only where its parts go apart, its images with its words', () => {
    const pic: TimelineItem = { kind: 'user', text: '[yoicks] w-a: working → done\n\nthis one', images: ['data:image/png;base64,AA'], sidechain: false, ts: 7 };
    const { central, threads } = threadItems([pic], ['w-a']);
    assert.deepEqual(central, [{ kind: 'user', text: 'this one', images: ['data:image/png;base64,AA'], sidechain: false, ts: 7 }]);
    assert.deepEqual(threads.get('w-a'), [{ kind: 'user', text: '[yoicks] w-a: working → done', sidechain: false, ts: 7 }]);
    const both = u('[yoicks] w-a: working → done\n[yoicks] w-a: done → working');
    assert.ok(threadItems([both], []).threads.get('w-a')![0] === both, 'one worker\'s two lines: the turn as it is');
  });

  it('starts a worker\'s thread again at a start of its name once it has items: a name used again is another job', () => {
    const start = (pane: string): TimelineItem => u(`[yoicks] started w-a (pane ${pane}) in /src/app; delivered to w-a: go`);
    const { threads } = threadItems([a('<!-- thread w-a -->\nfrom before'), start('p1'), a('<!-- thread w-a -->\nfirst job'), start('p2'), a('<!-- thread w-a -->\nsecond job')], []);
    assert.deepEqual([...threads].map(([k, v]) => [k, v.length]), [['w-a', 1], ['w-a#2', 2], ['w-a#3', 2]]);
    assert.deepEqual([...threadItems([start('p1'), a('<!-- thread w-a -->\nits job')], []).threads.keys()], ['w-a'], 'its first start: no new one');
    // a turn's parts in order: its words after a start among its notices go to the new thread
    const asks = threadItems([start('p1'), u('[yoicks] started w-a (pane p2) in /src/b; go\n\n> Agent: w-a (pane p2, working)\n\nand this')], []);
    assert.deepEqual([...asks.threads].map(([k, v]) => [k, v.length]), [['w-a', 1], ['w-a#2', 2]], 'both its parts go there, its start the chat\'s too');
    assert.deepEqual(texts(asks.central), ['[yoicks] started w-a (pane p1) in /src/app; delivered to w-a: go', '[yoicks] started w-a (pane p2) in /src/b; go']);
    // a worktree removed goes to the thread it was started in, the longest dir its line names
    const at = (pane: string, dir: string): TimelineItem => u(`[yoicks] started w-a (pane ${pane}) in ${dir}; delivered to w-a: go`);
    const moved = threadItems([at('p1', '/src/a'), at('p2', '/src/a b'), u('[yoicks] removed /src/a and branch a'), u('[yoicks] removed /src/a b and branch b')], []);
    assert.deepEqual([...moved.threads].map(([k, v]) => [k, texts(v).map((t) => t.slice(9, 25))]),
      [['w-a', ['started w-a (pan', 'removed /src/a a']], ['w-a#2', ['started w-a (pan', 'removed /src/a b']]]);
  });

  it("draws a Desk's post without its tag, its summary or several workers on top; a pane's chat as written", () => {
    const el = chatDom([a('<!-- thread w-a: opened `PR #1` -->\nIt waits for the event now.'), a('<!-- thread w-a -->\nCI is running.'),
      a('<!-- thread w-a, w-b -->\nBoth touch render.ts.'), a('<!-- thread Bad Name: x -->\nok')], true);
    const posts = [...el.querySelectorAll<HTMLElement>('.chat-assistant')];
    assert.ok(!el.textContent!.includes('<!--'), 'no tag shows');
    const heads = posts.map((p) => p.querySelector<HTMLElement>('.chat-thread'));
    assert.deepEqual(heads.map((h) => h && [...h.querySelectorAll<HTMLElement>('[data-agent]')].map((b) => b.textContent)), [['w-a'], null, ['w-a', 'w-b'], []]);
    assert.equal(heads[3]!.textContent, 'Bad Name: x', 'names that don\'t read: the tag\'s words, no worker');
    assert.ok(heads[0]!.querySelector('.truncate') && !heads[3]!.querySelector('.truncate'), 'a summary over words is cut to its line; a tag\'s words alone wrap');
    const only = chatDom([a('<!-- thread w-a: merged and deployed, nothing left to do -->')], true).querySelector('.chat-thread');
    assert.ok(only && !only.querySelector('.truncate'), 'a summary that is all its post says wraps');
    assert.equal(heads[0]!.querySelector('code')!.textContent, 'PR #1', 'the summary\'s markdown');
    assert.deepEqual(posts.map((p) => p.querySelector('.chat-md')?.textContent), ['It waits for the event now.', 'CI is running.', 'Both touch render.ts.', 'ok']);
    assert.ok(heads[0]!.querySelector('[data-agent] .status-dot[data-status="stopped"]'), 'not in the State: a ring');
    assert.ok(chatDom([a('<!-- thread w-a: x -->\nhi')]).textContent!.includes('<!-- thread w-a: x -->'), "a pane's chat: as written");
  });
});

describe('topicItems (a Desk\'s chat by topic)', () => {
  const u = (text: string): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: null });
  const a = (text: string): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts: null });
  const texts = (items: TimelineItem[] | undefined): string[] => (items ?? []).map((i) => (i as { text: string }).text);

  it('reads a topic tag: its slug, its workers, its summary; a slug that doesn\'t read is no topic (its words the summary)', () => {
    assert.deepEqual(splitThread('<!-- topic img (api, ui): PR #1: CI green -->\nx'), { names: ['api', 'ui'], summary: 'PR #1: CI green', body: 'x', topic: 'img' });
    assert.deepEqual(splitThread('<!-- topic img: plan -->'), { names: [], summary: 'plan', body: '', topic: 'img' });
    assert.deepEqual(splitThread('<!--topic img (api)-->\nx'), { names: ['api'], summary: '', body: 'x', topic: 'img' });
    for (const bad of ['<!-- topic Bad Slug: x -->', '<!-- topic img (Api): x -->', '<!-- topic img (api,, ui) -->', '<!-- topic -->']) {
      assert.equal(splitThread(`${bad}\nbody`).topic, undefined, bad);
      assert.deepEqual(splitThread(`${bad}\nbody`).names, [], bad);
    }
    assert.deepEqual(splitThread('```\n<!-- topic img: x -->\n```').names, [], 'in a code block: the code\'s');
    assert.deepEqual(tagWorkers(splitThread('<!-- topic flaky: PR -->')), ['flaky'], 'a one-worker job\'s topic: its worker\'s thread');
    assert.deepEqual(texts(threadItems([a('<!-- topic flaky: PR #2 -->\nPR'), a('<!-- topic img: plan -->\nplan')], ['flaky']).threads.get('flaky')), ['<!-- topic flaky: PR #2 -->\nPR']);
  });

  it('puts each item in the topics its tags, notices, quotes and answers give it', () => {
    // a message answered by a tagged post; a worker named later under a topic; an old tag's worker = its own topic
    const ask = u('add image paste'), plan = a('<!-- topic img: plan -->\nplan'), start = u('[yoicks] started api (pane p1) in /r; delivered');
    const done = u('[yoicks] api: working → done'), pr = a('<!-- topic img (api): PR #1 -->\nPR #1 is open');
    const flaky = u('fix the flaky test'), fstart = u('[yoicks] started flaky (pane p2) in /r; delivered'), fpost = a('<!-- thread flaky: PR #2 -->\nPR');
    // answered on two topics, plus an untagged post; a quote; an untagged answer to it; a reply to a post; no answer yet
    const status = u('how is it going?'), s1 = a('<!-- topic img (api): ok -->\nok'), s2 = a('<!-- thread flaky: ci -->\nci'), s3 = a('nothing else');
    const askApi = u('> Agent: api — the API (pane p1, idle)\n\nuse 1600px'), okApi = a('Told api.');
    const dismissed = u('[yoicks] to-do dismissed by the user: Look at the cache'), okCache = a("I'll leave it.");
    const reply = u(`${quoteLine('you', 'PR #1 is open')}\n\nmerge it`), merged = a('Merged.');
    const other = u('[yoicks] direnv: not found'), pending = u('one more thing');
    const all = [ask, plan, start, done, pr, flaky, fstart, fpost, status, s1, s2, s3, askApi, okApi, other, dismissed, okCache, reply, merged, pending];
    const t = topicItems(all);
    const of = (it: TimelineItem): string[] | undefined => t.of.get(it);
    assert.deepEqual(of(ask), ['img'], 'a message: its answer\'s');
    assert.deepEqual([of(start), of(done)], [['img'], ['img']], 'a worker named later under a topic: its notices before too');
    assert.deepEqual([of(flaky), of(fpost)], [['flaky'], ['flaky']], 'a thread tag: the worker is the topic');
    assert.deepEqual(of(status), ['img', 'flaky'], 'answered on two topics: both');
    assert.deepEqual(of(s3), [], 'an untagged post of a two-topic turn: none');
    assert.deepEqual([of(askApi), of(okApi)], [['img'], ['img']], 'a quote of an agent: its topic; its untagged answer follows');
    assert.deepEqual([of(dismissed), of(okCache)], [[], []], 'no worker, an untagged answer: none');
    assert.deepEqual([of(reply), of(merged)], [['img'], ['img']], 'a reply: the post it quotes (the latest alike)');
    assert.deepEqual(of(other), [], 'a notice of that shape naming no worker\'s change: none');
    assert.deepEqual([of(pending), t.pending], [[], [pending]], 'no answer yet: none, and pending');
    assert.deepEqual(Object.fromEntries(t.workers), { img: ['api'], flaky: ['flaky'] });
    assert.deepEqual(topicItems([ask, plan]).pending, [], 'answered: no longer pending');
    // a worker given new work: the task sent before the post that names its new topic is that topic's, and so is the turn
    const docs = u('now the docs'), sent = u('[yoicks] sent to api: write the docs'), dpost = a('<!-- topic docs (api): on it -->\nOn it.');
    const later = topicItems([ask, plan, start, pr, docs, sent, dpost, done]);
    assert.deepEqual([later.of.get(start), later.of.get(docs), later.of.get(sent), later.of.get(done)], [['img'], ['docs'], ['docs'], ['docs']]);
  });

  it('files a message sent under a topic there at once, its quote or its answers aside; its untagged answer follows', () => {
    const plan = a('<!-- topic img: plan -->\nplan'), fpost = a('<!-- thread flaky: PR #2 -->\nPR');
    const sent = u(`${quoteLine('you', 'PR')}\n\n> Topic: img — plan\n\nand the docs?`), ok = a('Yes.');
    const t = topicItems([plan, fpost, sent]);
    assert.deepEqual([t.of.get(sent), t.pending], [['img'], []], 'not the quoted post\'s, and not pending');
    assert.deepEqual(topicItems([plan, fpost, sent, ok, fpost]).of.get(sent), ['img'], 'nor its answers\'');
    assert.deepEqual(topicItems([plan, sent, ok]).of.get(ok), ['img']);
  });
});
