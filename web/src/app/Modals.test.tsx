// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { errors, rename } from '../../test/contract.gen.ts';
import { fire, render } from '../../test/render.ts';
import { AgentMenu } from '../chat/PaneHeader.tsx';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { prefetchScreens } from './lazy.tsx';
import { confirmClear, confirmModal, Modals, openRename, previewImage } from './Modals.tsx';

// what a Desk's Clear asks, its chunk not in until `clearBody.resolve()`
const clearBody = vi.hoisted(() => {
  let resolve = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
});
vi.mock('./ClearBody.tsx', async (actual) => {
  await clearBody.promise;
  return actual();
});

// The bridge, answering with the wire recordings (contract.gen.ts); every request is logged.
let reqs: Array<{ method: string; url: string; body: unknown }>;
function bridge(routes: Record<string, { status?: number; body: unknown }>): void {
  reqs = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    reqs.push({ method, url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const r = routes[`${method} ${url}`];
    if (!r) throw new Error(`unexpected ${method} ${url}`);
    return new Response(JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const open = (): boolean => !!document.querySelector('[data-modal-backdrop]');
// a dialog's title, which names it to a screen reader
const title = (): string => $(`[id="${$('[role="dialog"]').getAttribute('aria-labelledby')}"]`).textContent!;
// the action button's fill: the theme's blocked (destructive) or the primary
const fill = (el: HTMLElement): string => el.style.getPropertyValue('--button-bg');
/** Escape, from the focused element as a browser sends it (Mantine's handler reads its target's attributes). */
const escape = (): void => {
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
};
const settle = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });
/** Types into a React-controlled field (the native setter, so React sees the change). */
function type(el: HTMLInputElement, value: string): Promise<void> {
  return fire(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const toastsShown = () => getToasts().map((t) => `${t.title}: ${t.body}`);
const popped = (): Promise<void> =>
  new Promise((r) => {
    addEventListener('popstate', () => r(), { once: true });
  });

let unmount: () => Promise<void>;
let opener: HTMLButtonElement; // what has the focus as a test opens a modal
beforeEach(async () => {
  clearToasts();
  location.hash = '';
  ({ unmount } = await render(<Modals />));
  opener = document.body.appendChild(document.createElement('button'));
  opener.focus();
});
afterEach(async () => {
  await fire(() => escape()); // a modal left open
  await unmount();
  opener.remove();
  vi.unstubAllGlobals();
});

describe("a Desk's Clear", () => {
  it('clears nothing while what it says is not loaded yet; once it is, asks for a handover', async () => {
    let asked: ReturnType<typeof confirmClear>;
    const ask = () =>
      fire(() => {
        asked = confirmClear();
      });
    await ask();
    assert.ok(!$('[data-field=handover]'));
    await fire(() => $('#cf-ok').click());
    assert.equal(await asked!, null);
    clearBody.resolve();
    await prefetchScreens();
    await ask();
    await fire(() => $('#cf-ok').click());
    assert.deepEqual(await asked!, { handover: true });
    await ask();
    await fire(() => $('[data-field=handover]').click());
    await fire(() => $('#cf-ok').click());
    assert.deepEqual(await asked!, { handover: false });
  });
});

describe('Confirm', () => {
  let answered: Promise<boolean>;
  async function ask(danger = false): Promise<void> {
    answered = confirmModal('Stop agent?', 'Closes the pane.', 'Stop', danger);
    await settle();
  }

  it.each([true, false])('fills its action with the blocked color only when it is dangerous (%s)', async (danger) => {
    await ask(danger);
    assert.equal(/blocked/.test(fill($('#cf-ok'))), danger);
  });

  describe('asked', () => {
    beforeEach(() => ask());

    it('shows its title', () => assert.equal(title(), 'Stop agent?'));
    it('shows its action', () => assert.equal($('#cf-ok').textContent, 'Stop'));
    it('keeps clear of a notch and a home bar, the larger safe-area inset', () =>
      assert.equal(
        $('.mantine-Modal-root').style.getPropertyValue('--modal-y-offset'),
        'calc(max(var(--safe-top), var(--safe-bottom)) + 16px)',
      ));

    it('stays open on a tap inside it', async () => {
      await fire(() => $('.mantine-Modal-body > :nth-child(2)').click());
      assert.ok(open());
    });

    for (const [what, dismiss, result] of [
      ['its action', () => $('#cf-ok').click(), true],
      ['Cancel', () => $('#cf-cancel').click(), false],
      ['Escape', escape, false],
      ['a tap on the backdrop', () => $('[data-modal-backdrop]').click(), false],
    ] as const) {
      it(`resolves ${result} on ${what}, closing`, async () => {
        await fire(dismiss);
        assert.equal(await answered, result);
        assert.ok(!open());
      });

      it(`gives the focus back to its opener on ${what}`, async () => {
        $('#cf-ok').focus(); // where Mantine's focus trap puts it
        await fire(dismiss);
        assert.ok(document.activeElement === opener);
      });
    }

    it('resolves false when another modal takes its place', async () => {
      void confirmModal('c', 'd', 'OK', false);
      assert.equal(await answered, false);
      await settle();
      assert.equal(title(), 'c');
    });

    it("gives the focus back to the first one's opener when another modal took its place", async () => {
      $('#cf-ok').focus();
      await fire(() => previewImage('data:image/png;base64,iVBORw0KGgo=', 'x'));
      const back = popped();
      await fire(() => $('.image-preview-close').click());
      await back;
      assert.ok(document.activeElement === opener);
    });
  });

  describe("of what can't be undone (`careful`)", () => {
    let entries: number;
    beforeEach(async () => {
      history.replaceState({ sheet: 1 }, ''); // over a sheet, at the same URL
      entries = history.length;
      answered = confirmModal('Delete 1 page?', 'Every version goes.', 'Delete', true, true);
      await settle();
    });

    it("answers nothing to a double tap's second, and is answered half a second on", async () => {
      const clock = vi.spyOn(performance, 'now');
      onTestFinished(() => {
        clock.mockRestore();
      });
      const now = performance.now();
      clock.mockReturnValue(now);
      for (const sel of ['#cf-ok', '#cf-cancel', '[data-modal-backdrop]']) {
        await fire(() => $(sel).click());
        assert.ok(open());
      }
      clock.mockReturnValue(now + 500);
      const back = popped();
      await fire(() => $('#cf-ok').click());
      assert.equal(await answered, true);
      await back;
      assert.deepEqual([open(), history.state], [false, { sheet: 1 }]);
    });

    it("closes at the phone's Back, alone: what it is over keeps its own entry", async () => {
      assert.equal(history.length, entries + 1);
      const [back, at] = [popped(), location.href];
      await fire(() => history.back());
      await back;
      assert.equal(await answered, false);
      assert.deepEqual([open(), history.state, location.href], [false, { sheet: 1 }, at]);
    });

    it('is passed by where its entry comes back with nothing to show', async () => {
      const back = popped();
      await fire(() => history.back());
      await back;
      const states: unknown[] = [];
      const on = (): void => void states.push(history.state);
      addEventListener('popstate', on, true);
      onTestFinished(() => removeEventListener('popstate', on, true));
      history.forward();
      await vi.waitFor(() => assert.ok(states.length > 1));
      assert.deepEqual([open(), history.state], [false, { sheet: 1 }]);
    });
  });

  it('gives the focus back to the ⋮ when opened from its item, gone once picked', async () => {
    // Mantine's timers run out before the answer, as they do before a person's: the menu's focus return (10ms after it
    // closes, onto what had the focus as it opened, if the focus is still where it was at the close) would else land
    // after the Cancel, which puts the focus back where it was at that close (9.9.1 focuses ⋮ as an item closes it)
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { unmount } = await render(
      <AgentMenu
        actions={{
          rename: vi.fn(),
          clear: vi.fn(),
          openInHerdr: vi.fn(),
          stop: () => {
            void confirmModal('a', 'b', 'Stop', true);
          },
        }}
      />,
    );
    onTestFinished(unmount); // even when an assert fails: a menu left behind is what the later tests would click
    const timersRun = (): Promise<void> =>
      act(async () => {
        await vi.runAllTimersAsync();
      });
    await fire(() => $('#btn-agent-menu').click());
    $('#am-stop').focus(); // a click focuses the button it lands on (Chrome)
    await fire(() => $('#am-stop').click());
    await timersRun();
    assert.ok(open() && !$('#am-stop'));
    await fire(() => $('#cf-cancel').click());
    await timersRun();
    assert.ok(document.activeElement === $('#btn-agent-menu'));
  });
});

describe("a pane's ⋮ (chat/PaneHeader.tsx's AgentMenu)", () => {
  const menuOpen = (): boolean => !!document.querySelector('[data-menu-dropdown]');
  let cb: { rename: () => void; clear: () => void; stop: () => void; openInHerdr: () => void };
  const calls = (): number[] => [cb.rename, cb.clear, cb.stop].map((f) => vi.mocked(f).mock.calls.length);
  let unmountMenu: () => Promise<void>;
  beforeEach(async () => {
    cb = { rename: vi.fn(), clear: vi.fn(), stop: vi.fn(), openInHerdr: vi.fn() };
    ({ unmount: unmountMenu } = await render(<AgentMenu actions={cb} />));
  });
  afterEach(() => unmountMenu());

  it('opens on its button with Rename, Clear and Stop', async () => {
    assert.ok(!menuOpen());
    await fire(() => $('#btn-agent-menu').click());
    assert.deepEqual(
      [...document.querySelectorAll('[data-menu-item]')].map((b) => `${b.id} ${b.textContent}`),
      ['am-rename Rename…', 'am-clear Clear (fresh session)…', 'am-stop Stop agent…'],
    );
  });

  it.each([
    ['#am-rename', [1, 0, 0]],
    ['#am-clear', [0, 1, 0]],
    ['#am-stop', [0, 0, 1]],
  ] as const)('closes on %s, handing over to its action alone', async (id, want) => {
    await fire(() => $('#btn-agent-menu').click());
    await fire(() => $(id).click());
    assert.ok(!menuOpen());
    assert.deepEqual(calls(), want);
  });

  it.each<[string, () => void]>([
    ['Escape', escape],
    ['a tap outside', () => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))],
    ['its button again', () => $('#btn-agent-menu').click()],
  ])('closes on %s, handing over nothing', async (_, dismiss) => {
    await fire(() => $('#btn-agent-menu').click());
    assert.ok(menuOpen());
    await fire(dismiss);
    assert.ok(!menuOpen());
    assert.deepEqual(calls(), [0, 0, 0]);
  });
});

describe('Rename', () => {
  it('opens on the current name, focused and selected', async () => {
    await fire(() => openRename('p1', 'claude'));
    const input = $<HTMLInputElement>('#rn-name');
    assert.equal(input.value, 'claude');
    assert.ok(document.activeElement === input);
    assert.deepEqual([input.selectionStart, input.selectionEnd], [0, 'claude'.length]);
  });

  it('refuses a blank name without a request', async () => {
    bridge({});
    await fire(() => openRename('p1', 'claude'));
    await type($('#rn-name'), '  ');
    await fire(() => $('#rn-save').click());
    assert.equal($('#rn-error').textContent, 'Name is required.');
    assert.equal(reqs.length, 0);
  });

  it('saves the name trimmed, then closes and toasts the name the bridge stored', async () => {
    bridge({ 'POST /api/panes/p%2F1/rename': { body: rename[0] } });
    await fire(() => openRename('p/1', 'claude'));
    await type($('#rn-name'), ' Renamed One ');
    await fire(() => $('#rn-save').click());
    await settle();
    assert.deepEqual(reqs, [{ method: 'POST', url: '/api/panes/p%2F1/rename', body: { name: 'Renamed One' } }]);
    assert.ok(!open());
    assert.deepEqual(toastsShown(), ['Renamed: Agent renamed to renamed-one']);
  });

  it('shows a failed save’s error and can be saved again', async () => {
    bridge({ 'POST /api/panes/p1/rename': { status: 400, body: errors[0] } });
    await fire(() => openRename('p1', 'claude'));
    await fire(() => $('#rn-save').click());
    await settle();
    assert.equal($('#rn-error').textContent, 'invalid source: bogus');
    assert.equal($<HTMLButtonElement>('#rn-save').disabled, false);
    assert.deepEqual(toastsShown(), []);
  });
});

describe('Image preview', () => {
  /** A hash change as a browser makes it: the new entry has no state, and a popstate fires (happy-dom keeps the state and fires none). */
  async function hashChange(hash: string): Promise<void> {
    location.hash = hash;
    history.replaceState(null, '');
    await fire(() => dispatchEvent(new PopStateEvent('popstate', { state: null })));
    await settle();
  }
  async function go(delta: number): Promise<void> {
    const moved = popped();
    history.go(delta);
    await moved;
    await settle();
  }
  const preview = (alt = 'Attached image'): Promise<void> => fire(() => previewImage('data:image/png;base64,x', alt));
  const alt = (): string => $<HTMLImageElement>('.image-preview img').alt;
  /** A hash change (a notification's link, say) leaving the preview behind. */
  const leave = (): Promise<void> => hashChange('#/pane/p1');

  beforeEach(() => {
    location.hash = '#/desk/pilot';
  });
  afterEach(async () => {
    // one left open closes here, its Back landed before the next test moves the history
    if (!open()) return;
    const back = history.state?.imagePreview != null ? popped() : null;
    await fire(escape);
    await back;
    await settle();
  });

  describe('opened', () => {
    beforeEach(() => preview());

    it('shows the image', () => assert.equal(alt(), 'Attached image'));
    it('has the focus on ×', () => assert.ok(document.activeElement === $('.image-preview-close')));
    it('is on a history entry of its own', () => assert.equal(typeof history.state?.imagePreview, 'number'));
    it('keeps the URL', () => assert.equal(location.hash, '#/desk/pilot'));

    it.each<[string, () => void]>([
      ['×', () => $('.image-preview-close').click()],
      ['a tap on the image', () => $('.image-preview img').click()],
      ['a tap around it', () => $('.image-preview').click()],
      ['Escape', escape],
    ])('closes on %s, giving back its history entry and the focus', async (_, dismiss) => {
      const back = popped();
      await fire(dismiss);
      assert.ok(!open());
      await back;
      assert.equal(history.state?.imagePreview, undefined);
      assert.equal(location.hash, '#/desk/pilot');
      assert.ok(document.activeElement === opener);
    });

    it.each<[string, () => Promise<void>, string]>([
      ["closes on the phone's Back, one step back", () => go(-1), '#/desk/pilot'],
      [
        'closes a preview shown again on Back',
        async () => {
          await go(-1);
          await go(1);
          await go(-1);
        },
        '#/desk/pilot',
      ],
      ['closes on a hash change without a step back', leave, '#/pane/p1'],
      [
        'leaves Forward reaching the later route once shown again',
        async () => {
          await leave();
          await go(-1);
          await go(1);
        },
        '#/pane/p1',
      ],
    ])('%s', async (_, steps, hash) => {
      await steps();
      assert.ok(!open());
      assert.equal(location.hash, hash);
    });

    it('shows again on Forward onto its entry, once closed by Back', async () => {
      await go(-1);
      await go(1);
      assert.equal(alt(), 'Attached image');
    });

    it('shows again on Back onto the entry a hash change left behind', async () => {
      await leave();
      await go(-1);
      assert.ok(open());
      assert.equal(location.hash, '#/desk/pilot');
    });
  });

  it('keeps only the last 5 previews to show again, an older entry blank', async () => {
    location.hash = '#/x0';
    for (let i = 1; i <= 6; i++) {
      await preview(`image ${i}`);
      await hashChange(`#/x${i}`);
    }
    await go(-11); // x0 [P1] x1 P2 x2 … P6 x6
    assert.ok(!open());
    await go(2); // P2
    assert.equal(alt(), 'image 2');
  });
});
