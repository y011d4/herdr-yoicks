// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { createTerminal, type Terminal } from './terminal.ts';
import { read } from '../../test/contract.gen.ts';

// The bridge: every request waits until the test answers it.
interface Req { method: string; url: string; body?: string; answer: (status: number, body: unknown) => void }
let reqs: Req[];
beforeEach(() => {
  reqs = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body as string | undefined, answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
});
const reads = () => reqs.filter((r) => r.url.includes('/read?source=visible'));
const recent = () => reqs.filter((r) => r.url.includes('source=recent'));
const scrolls = () => reqs.filter((r) => r.url.endsWith('/scroll'));
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

/** A touch event carrying the fingers still down (happy-dom has no TouchList to build). */
const touch = (el: HTMLElement, type: string, points: Array<[number, number]> = []) =>
  el.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) }));
const tap = (el: HTMLElement, moveBy = 0) => {
  touch(el, 'touchstart', [[10, 10]]);
  if (moveBy) touch(el, 'touchmove', [[10, 10 + moveBy]]);
  touch(el, 'touchend');
};

let el: HTMLElement;
let term: Terminal;
beforeEach(() => {
  el = document.body.appendChild(document.createElement('div'));
  term = createTerminal(el, { paneId: 'p1' });
});
afterEach(() => { term.destroy(); el.remove(); vi.useRealTimers(); });
const live = () => el.querySelector('#term-live')!;
const history = () => el.querySelector('#term-history')!.textContent!;
const font = () => parseFloat(el.style.fontSize);
/** The recorded screen read and drawn. */
async function drawScreen(): Promise<void> {
  const r = term.refresh();
  reads().at(-1)!.answer(200, read[1]);
  await r;
}
/** Two fingers whose distance doubles. */
function pinch(): void {
  touch(el, 'touchstart', [[0, 0], [0, 50]]);
  touch(el, 'touchmove', [[0, 0], [0, 100]]);
  touch(el, 'touchend');
}

describe('terminal', () => {
  it('defers a screen that arrives while a finger is down until touchend', () => {
    term.render('first');
    const shown = live().firstChild;
    touch(el, 'touchstart', [[10, 10]]);
    term.render('second');
    assert.equal(live().textContent, 'first');
    assert.ok(live().firstChild === shown, 'the live DOM is not replaced under the finger');
    touch(el, 'touchend');
    assert.equal(live().textContent, 'second');
  });

  it('a pinch scales the font up', () => {
    term.render('x');
    pinch();
    assert.ok(font() > 6, `pinched to ${font()}px`); // happy-dom lays out nothing: the fit clamps to 6px
  });

  it('two moved taps are no double-tap', () => {
    term.render('x');
    pinch();
    const pinched = font();
    tap(el, 15);
    tap(el, 15);
    assert.equal(reads().length, 0, 'no re-read');
    term.render('y');
    assert.equal(font(), pinched, 'the pinched size stays');
  });

  it('a double-tap re-reads the screen', () => {
    term.render('x');
    tap(el);
    tap(el);
    assert.equal(reads().length, 1);
  });

  it('a double-tap returns a pinched font to fit-to-width', () => {
    term.render('x');
    pinch();
    tap(el);
    tap(el);
    term.render('z');
    assert.equal(font(), 6);
  });

  it('renders a read that lands while it lives', async () => {
    await drawScreen();
    assert.match(live().textContent!, /hello 日本語/);
  });

  it('writes nothing for a read that lands after destroy()', async () => {
    const refreshed = term.refresh();
    term.destroy();
    reads()[0].answer(200, read[1]);
    await refreshed;
    assert.ok(live().querySelector('.loading-spinner'), 'still the spinner');
  });

  it('writes no error for a read that fails after destroy()', async () => {
    const failed = term.refresh();
    term.destroy();
    reads()[0].answer(500, { error: { code: 'x', message: 'boom' } });
    await failed;
    await flush();
    assert.ok(live().querySelector('.loading-spinner'), 'still the spinner');
  });

  it('held (a Desk under a drawer), it reads nothing', async () => {
    term.setHeld(true);
    await term.refresh();
    await term.loadHistory();
    assert.equal(reqs.length, 0);
  });

  it('a read in flight as it is held never applies, also once released', async () => {
    const inFlight = term.refresh();
    term.setHeld(true);
    reads()[0].answer(200, read[1]);
    await inFlight;
    term.setHeld(false);
    await flush();
    assert.ok(live().querySelector('.loading-spinner'), 'the held read not drawn');
  });

  it('released, it reads and draws again', async () => {
    term.setHeld(true);
    term.setHeld(false);
    await drawScreen();
    assert.match(live().textContent!, /hello 日本語/);
  });

  /** A scrollback read in flight across a hold, then the resume's own. */
  async function historyAcrossHold(): Promise<{ old: Promise<boolean>; next: Promise<boolean> }> {
    await drawScreen();
    const old = term.loadHistory();
    term.setHeld(true);
    term.setHeld(false);
    return { old, next: term.loadHistory() };
  }

  it('a scrollback read in flight across a hold never applies', async () => {
    const { old } = await historyAcrossHold();
    recent()[0].answer(200, { ansi: 'old-1\nold-2\nhello 日本語' });
    await old;
    assert.equal(history(), '');
  });

  it('the scrollback read after a hold is not held up by one from before it', async () => {
    const { old, next } = await historyAcrossHold();
    assert.equal(recent().length, 2);
    recent()[0].answer(200, { ansi: 'old-1\nold-2\nhello 日本語' });
    await old;
    recent()[1].answer(200, { ansi: `${Array.from({ length: 30 }, (_, i) => `new-${i + 1}`).join('\n')}\n${read[1].ansi ?? read[1].text}` });
    await next;
    assert.match(history(), /new-1/);
  });

  it('a screen read failing after a hold and its release draws no error', async () => {
    await drawScreen();
    const failing = term.refresh();
    term.setHeld(true);
    term.setHeld(false);
    reads().at(-1)!.answer(500, { error: { code: 'x', message: 'boom' } });
    await failing;
    await flush();
    assert.match(live().textContent!, /hello 日本語/, 'the screen stays');
  });

  it('held, it sends no app scroll, queued before or during the hold', async () => {
    vi.useFakeTimers();
    term.setAppScroll(true);
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: 90, cancelable: true }));
    term.setHeld(true);
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: 90, cancelable: true }));
    await vi.advanceTimersByTimeAsync(1000);
    term.setHeld(false);
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(scrolls().length, 0, 'none sent, also once released');
  });

  it('a hold ends a gesture, so what it deferred is drawn once released', () => {
    touch(el, 'touchstart', [[10, 300]]);
    term.render('deferred under a finger');
    term.setHeld(true);
    term.setHeld(false);
    assert.match(live().textContent!, /deferred under a finger/);
  });

  it('a gesture a hold ended holds up no scrollback read, its finger still down', () => {
    touch(el, 'touchstart', [[10, 300]]);
    term.render('deferred under a finger');
    term.setHeld(true);
    term.setHeld(false);
    void term.loadHistory();
    assert.equal(recent().length, 1);
  });

  it('held, a screen deferred under a finger waits for the release', () => {
    term.render('first');
    touch(el, 'touchstart', [[10, 300]]);
    term.render('second, deferred');
    term.setHeld(true);
    touch(el, 'touchend');
    assert.ok(!/second, deferred/.test(live().textContent!), 'not drawn while held');
    term.setHeld(false);
    assert.match(live().textContent!, /second, deferred/, 'drawn once released');
  });

  it('a gesture from before a hold scrolls nothing after it', async () => {
    vi.useFakeTimers();
    term.setAppScroll(true);
    touch(el, 'touchstart', [[10, 300]]);
    term.setHeld(true);
    term.setHeld(false);
    for (let y = 280; y > 100; y -= 20) { vi.advanceTimersByTime(16); touch(el, 'touchmove', [[10, y]]); }
    touch(el, 'touchend');
    await vi.advanceTimersByTimeAsync(2000);
    assert.equal(scrolls().length, 0);
  });

  it('flings off a fast swipe by when the finger moved, not when a busy page got to the events', async () => {
    // performance too: the handlers read the clock, which the test moves on
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    term.setAppScroll(true);
    // an event as the input made it (`at`: its timeStamp), handled whenever the page gets to it
    const at = (type: string, points: Array<[number, number]>, t: number) =>
      el.dispatchEvent(Object.defineProperty(Object.assign(new Event(type, { cancelable: true }), { touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) }), 'timeStamp', { value: t }));
    const t0 = performance.now();
    at('touchstart', [[10, 300]], t0);
    for (let i = 1; i <= 8; i++) { vi.advanceTimersByTime(8); at('touchmove', [[10, 300 - 20 * i]], t0 + 8 * i); }
    vi.advanceTimersByTime(300); // the page busy (a render, say): the lift comes to the handler 300 ms late
    at('touchend', [], t0 + 72);
    for (let i = 0; i < 20; i++) { await vi.advanceTimersByTimeAsync(80); for (const r of scrolls()) r.answer(200, { ok: true }); }
    const steps = scrolls().reduce((n, r) => n + JSON.parse(r.body!).steps, 0);
    // the swipe itself forwards 160 px / 12 px = 13 steps; a fling goes on past them
    assert.ok(steps > 13, `a fling after the lift (steps sent: ${steps})`);
  });
});
