// @vitest-environment happy-dom
import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { cleanup, mount, wait } from '../../test/rows.ts';
import { historySheet } from '../app/sheet.ts';
import { SideDrawer } from './SideDrawer.tsx';

const left = historySheet('testLeft');
const right = historySheet('testRight');
const W = 412;
let box: HTMLElement;
const $ = (sel: string): HTMLElement => box.querySelector<HTMLElement>(sel)!;
const open = (): string => [left, right].map((s) => s.get()?.name ?? '-').join(' ');

beforeEach(async () => {
  vi.stubGlobal('innerWidth', W);
  vi.stubGlobal('visualViewport', { scale: 1 });
  box = await mount(
    <>
      <div id="screen">
        <p id="chat">Words</p>
        <input id="field" />
        <div className="chat-prompt">
          <p id="answers" />
        </div>
        <button type="button" className="ask-opt" id="option" />
        <div style={{ overflowX: 'auto' }}>
          <p id="table" />
        </div>
      </div>
      <p id="toast" />
      <SideDrawer side="left" sheet={left} open={() => left.open('left')} label="L" hook="data-l" className="">
        <p id="in-left" />
      </SideDrawer>
      <SideDrawer side="right" sheet={right} open={() => right.open('right')} label="R" hook="data-r" className="">
        <p id="in-right" />
      </SideDrawer>
    </>,
  );
  box.insertAdjacentHTML('beforeend', '<button id="opener"></button><button id="btn-desks"></button>'); // a topbar's
  for (const e of box.querySelectorAll('.side-panel')) Object.defineProperty(e, 'offsetWidth', { value: 300 });
  Object.defineProperty($('#table').parentElement, 'scrollWidth', { value: 900 }); // (nothing is laid out here)
});
afterEach(async () => {
  for (const s of [left, right]) s.close(false);
  await wait(30);
  await cleanup();
  document.documentElement.removeAttribute('data-keyboard');
  vi.unstubAllGlobals();
});

type At = [x: number, y: number];
/** the finger on `el` at each of `at` in turn, then `end` (none: still down); whether the browser kept its last move */
async function pull(el: string, at: At[], end?: 'touchend' | 'touchcancel'): Promise<boolean> {
  let kept = true;
  const send = (type: string, touches: At[]): void => {
    kept = $(el).dispatchEvent(
      new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches: touches.map(([clientX, clientY]) => ({ clientX, clientY }) as Touch),
      }),
    );
  };
  at.forEach((p, i) => {
    send(i ? 'touchmove' : 'touchstart', [p]);
  });
  const moved = kept;
  if (end) send(end, []);
  await wait();
  return moved;
}

describe.each([
  ['left', left, 'l'],
  ['right', right, 'r'],
] as const)('the %s drawer', (side, sheet, hook) => {
  const drawer = (): HTMLElement => $(`.side-drawer[data-side="${side}"]`);
  const x = (): HTMLElement => drawer().querySelector<HTMLElement>('button[aria-label="Close"]')!;
  beforeEach(async () => {
    $('#opener').focus();
    await act(async () => sheet.open(side));
    await wait(250); // slid in,
    await wait(); // the focus in it
    assert.ok(drawer().contains(document.activeElement));
  });

  it('has a ✕ named Close, before what is in it', () => {
    assert.equal(x().id, `btn-${hook}-close`);
    assert.ok(x().compareDocumentPosition($(`#in-${side}`)) & Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it.each<[string, () => unknown]>([
    ['its ✕', () => x().click()],
    ['a tap outside it', () => drawer().querySelector<HTMLElement>('.side-dim')!.click()],
    [
      'Escape',
      () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    ],
    ['Back', () => history.back()],
  ])('closes by %s, off its history entry, the focus back on what opened it', async (_, close) => {
    await act(async () => void close());
    await wait(50);
    assert.deepEqual([open(), history.state?.[side === 'left' ? 'testLeft' : 'testRight']], ['- -', undefined]);
    assert.equal(document.activeElement?.id, 'opener');
  });

  it("gives the focus to the Desk's square at Back, once what opened it has gone", async () => {
    $('#opener').remove(); // its Desk's topbar, another picked on the rail
    await act(async () => history.back());
    await wait(50);
    assert.equal(document.activeElement?.id, 'btn-desks');
  });

  it('leaves the focus where an Ask took it, and gives it back again at the next close', async () => {
    await act(async () => {
      sheet.close(false);
      $('#field').focus();
    });
    await wait(50);
    assert.equal(document.activeElement?.id, 'field');
    $('#opener').focus();
    await act(async () => sheet.open(side));
    await wait(250);
    await act(async () => history.back());
    await wait(50);
    assert.equal(document.activeElement?.id, 'opener');
  });
});

describe('a drawer pulled by a finger', () => {
  it.each<[string, string, At[], string]>([
    [
      'right: the left one',
      '#chat',
      [
        [100, 300],
        [140, 304],
        [190, 310],
      ],
      'left -',
    ],
    [
      'left: the right one',
      '#chat',
      [
        [300, 300],
        [260, 304],
        [200, 310],
      ],
      '- right',
    ],
    [
      'not far enough',
      '#chat',
      [
        [100, 300],
        [179, 300],
      ],
      '- -',
    ],
    [
      'back before the lift',
      '#chat',
      [
        [100, 300],
        [250, 300],
        [120, 300],
      ],
      '- -',
    ],
    [
      'back past where it began',
      '#chat',
      [
        [200, 300],
        [280, 300],
        [80, 300],
      ],
      '- -',
    ],
    [
      'a flick: one move',
      '#chat',
      [
        [100, 300],
        [220, 300],
      ],
      'left -',
    ],
    [
      'slanted',
      '#chat',
      [
        [100, 300],
        [120, 311],
        [250, 380],
      ],
      '- -',
    ],
    [
      'down, then across',
      '#chat',
      [
        [100, 300],
        [102, 340],
        [300, 340],
      ],
      '- -',
    ],
    [
      'across, then down',
      '#chat',
      [
        [100, 300],
        [130, 302],
        [200, 500],
      ],
      'left -',
    ],
    [
      "from the screen's left edge, the phone's Back",
      '#chat',
      [
        [31, 300],
        [200, 300],
      ],
      '- -',
    ],
    [
      'from its right edge',
      '#chat',
      [
        [W - 31, 300],
        [200, 300],
      ],
      '- -',
    ],
    [
      'from a field',
      '#field',
      [
        [100, 300],
        [250, 300],
      ],
      '- -',
    ],
    [
      "from a question's answers",
      '#answers',
      [
        [100, 300],
        [250, 300],
      ],
      '- -',
    ],
    [
      "from an answer of a worker's question, in the chat",
      '#option',
      [
        [100, 300],
        [250, 300],
      ],
      '- -',
    ],
    [
      'from what scrolls sideways itself',
      '#table',
      [
        [100, 300],
        [250, 300],
      ],
      '- -',
    ],
    [
      'from what lies over the screen (a toast)',
      '#toast',
      [
        [100, 300],
        [250, 300],
      ],
      '- -',
    ],
  ])('%s', async (_, el, at, want) => {
    const kept = await pull(el, at, 'touchend');
    assert.equal(open(), want);
    if (want !== '- -') assert.ok(!kept, 'the browser has no fling of it, which would take the next tap');
    assert.equal($('.side-drawer[data-pull]'), null);
    assert.deepEqual(
      [...box.querySelectorAll<HTMLElement>('.side-drawer > *')].map((e) => e.style.cssText),
      ['', '', '', ''],
      'nothing of the pull left on it',
    );
  });

  it('stays shut with the keyboard up, or words selected', async () => {
    const at: At[] = [
      [100, 300],
      [250, 300],
    ];
    document.documentElement.setAttribute('data-keyboard', '');
    await pull('#chat', at, 'touchend');
    document.documentElement.removeAttribute('data-keyboard');
    getSelection()!.selectAllChildren($('#chat'));
    await pull('#chat', at, 'touchend');
    getSelection()!.removeAllRanges();
    assert.equal(open(), '- -');
    await pull('#chat', at, 'touchend');
    assert.equal(open(), 'left -');
  });

  it('is on a history entry only once the finger has let go of it, and off it closed by the swipe back', async () => {
    await pull('#chat', [
      [100, 300],
      [250, 300],
    ]);
    const root = $('.side-drawer[data-side="left"]');
    const at = [...root.children].map((e) => (e as HTMLElement).style.cssText);
    assert.deepEqual(
      at,
      ['opacity: 0.275;', 'transform: translateX(-150px);'],
      'half of it out, as far as the finger went',
    );
    assert.deepEqual([root.dataset.pull, open(), history.state?.testLeft], ['', '- -', undefined]);
    await pull('#chat', [], 'touchend');
    assert.deepEqual(
      [open(), typeof history.state?.testLeft, !!$('[data-l][role="dialog"]')],
      ['left -', 'number', true],
    );
    await pull(
      '#in-left',
      [
        [300, 300],
        [240, 300],
      ],
      'touchend',
    );
    assert.equal(open(), 'left -', 'pushed back too little');
    await pull(
      '#in-left',
      [
        [100, 300],
        [300, 300],
      ],
      'touchend',
    );
    assert.equal(open(), 'left -', 'the other way');
    await pull(
      '#in-left',
      [
        [300, 300],
        [200, 300],
      ],
      'touchend',
    );
    await wait(30);
    assert.deepEqual([open(), history.state?.testLeft, $('[role="dialog"]')], ['- -', undefined, null]);
  });

  it.each<[string, () => unknown]>([
    [
      'a second finger',
      () =>
        pull('#chat', []).then(() =>
          $('#chat').dispatchEvent(
            new TouchEvent('touchstart', {
              bubbles: true,
              touches: [
                { clientX: 250, clientY: 300 },
                { clientX: 90, clientY: 500 },
              ] as Touch[],
            }),
          ),
        ),
    ],
    ['the phone turned', () => dispatchEvent(new Event('resize'))],
    ['the touch taken by the system', () => pull('#chat', [], 'touchcancel')],
  ])('goes back with %s', async (_, lost) => {
    await pull('#chat', [
      [100, 300],
      [250, 300],
    ]);
    await lost();
    assert.equal($('.side-drawer[data-pull]'), null);
    await pull('#chat', [], 'touchend');
    assert.equal(open(), '- -');
  });

  it("isn't opened once it has gone, its Desk changed under the finger", async () => {
    const chat = $('#chat');
    await pull('#chat', [
      [300, 300],
      [150, 300],
    ]);
    await cleanup();
    chat.dispatchEvent(new TouchEvent('touchend'));
    assert.equal(open(), '- -');
  });

  it('opens unmoved, as the finger lifts, for who asks for less motion', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }));
    await pull('#chat', [
      [100, 300],
      [250, 300],
    ]);
    assert.deepEqual([$('.side-drawer[data-pull]'), $('.side-panel').style.cssText, open()], [null, '', '- -']);
    await pull('#chat', [], 'touchend');
    assert.equal(open(), 'left -');
    await wait();
    assert.equal($('.side-panel').inert, false, 'a tap in it is heard at once');
  });

  it('keeps what the first finger in it touches, opened by its button as the app starts', async () => {
    await act(async () => left.open('left'));
    const touched = $('#in-left');
    await pull('#in-left', [[100, 300]], 'touchend');
    assert.ok(touched.isConnected && $('#in-left') === touched);
  });

  it('is drawn as the finger comes, before it moves', async () => {
    assert.equal($('#in-right'), null, 'the app is starting');
    await pull('#chat', [[100, 300]]);
    assert.ok($('#in-right') && $('#in-left'));
  });
});
