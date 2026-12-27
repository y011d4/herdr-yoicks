// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { call, said, user } from '../../test/chat.ts';
import { chatDom } from '../../test/render.ts';
import './post-keys.ts';

// a PC (composer-keys.ts's DESKTOP_QUERY), or a phone
const pc = (on: boolean): void => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: on && q === '(hover: hover) and (pointer: fine)' }));
};

/** A chat log drawn as a Desk's (ChatLog's items) into `#chat-log` under `at` (#screen, or an agent's drawer: Mantine's
 *  root, its content the dialog, in #modal-root after #app; its route then on show), with a composer beside it. */
function chatIn(at: string): { log: HTMLElement; input: HTMLTextAreaElement } {
  let box: HTMLElement = document.body.appendChild(
    Object.assign(document.createElement('div'), at === 'screen' ? { id: 'screen' } : { className: 'agent-drawer' }),
  );
  if (at !== 'screen') {
    box = box.appendChild(document.createElement('div'));
    box.setAttribute('role', 'dialog');
    box.className = 'agent-drawer-content';
    location.hash = '#/pane/p1';
  }
  const log = box.appendChild(
    chatDom([user('hi'), said('one'), call('Bash', 'ls'), said('two'), user('ok'), said('three')], true),
  );
  log.id = 'chat-log';
  const input = box.appendChild(Object.assign(document.createElement('textarea'), { id: 'pane-input' }));
  return { log, input };
}
const posts = (log: HTMLElement): HTMLElement[] => [
  ...log.querySelectorAll<HTMLElement>('.chat-user, .chat-assistant'),
];
/** Every post on screen, top to bottom under the log's top (happy-dom lays nothing out: all at 0). */
const onScreen = (log: HTMLElement): void => {
  posts(log).forEach((p, i) => {
    p.getBoundingClientRect = () => DOMRect.fromRect({ y: 10 + 20 * i, height: 20 });
  });
};
/** Presses `key` where the focus is; whether something took it (its default prevented). */
const press = (key: string, init: KeyboardEventInit = {}): boolean => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(e);
  return e.defaultPrevented;
};
const current = (log: HTMLElement): string =>
  log.contains(document.activeElement) ? (document.activeElement!.textContent ?? '') : '';

beforeEach(() => {
  pc(true);
  location.hash = '#/desk/personal';
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('j and k on a PC', () => {
  it("start at the latest post, scrolled into view, then k goes to older ones and j to newer, the user's messages too, never a tool's card", () => {
    const { log } = chatIn('screen');
    onScreen(log);
    const scrolled: string[] = [];
    for (const p of posts(log))
      p.scrollIntoView = () => {
        scrolled.push(p.textContent ?? '');
      };
    assert.equal(press('j'), true);
    assert.equal(current(log), 'three');
    assert.deepEqual(scrolled, ['three']);
    press('k');
    assert.equal(current(log), 'ok');
    press('k');
    press('k');
    assert.equal(current(log), 'one', "past a tool's card");
    for (let i = 0; i < 5; i++) press('k');
    assert.equal(current(log), 'hi', 'nor before the first');
    press('j');
    assert.equal(current(log), 'one');
    for (let i = 0; i < 5; i++) press('j');
    assert.equal(current(log), 'three', 'no further than the last');
  });

  it('start at the latest post with k too', () => {
    const { log } = chatIn('screen');
    onScreen(log);
    press('k');
    assert.equal(current(log), 'three');
  });

  it('go on from the post the focus is in (its ⋮)', () => {
    const { log } = chatIn('screen');
    posts(log)[2].querySelector<HTMLElement>('.chat-more')!.focus();
    press('j');
    assert.equal(current(log), 'ok');
  });

  it('scroll the post into view, a long one from its start', () => {
    const { log } = chatIn('screen');
    const calls: unknown[] = [];
    for (const p of posts(log))
      p.scrollIntoView = (o) => {
        calls.push(o);
      };
    Object.defineProperty(log, 'clientHeight', { value: 100 });
    Object.defineProperty(posts(log)[1], 'offsetHeight', { value: 300 });
    posts(log)[0].focus();
    press('j');
    press('j');
    assert.deepEqual(calls, [{ block: 'start' }, { block: 'nearest' }]);
  });

  it("are typed in a text field, the composer's too, and mid-IME", () => {
    const { log, input } = chatIn('screen');
    input.focus();
    assert.equal(press('j'), false);
    assert.ok(document.activeElement === input);
    input.blur();
    assert.equal(press('j', { isComposing: true }), false);
    assert.equal(current(log), '');
  });

  it('leave a key with Ctrl, Alt or Meta alone', () => {
    const { log } = chatIn('screen');
    for (const mod of ['ctrlKey', 'altKey', 'metaKey']) assert.equal(press('j', { [mod]: true }), false);
    assert.equal(current(log), '');
  });

  it('leave another key, and one another handler took, alone', () => {
    const { log } = chatIn('screen');
    assert.equal(press('h'), false);
    const took = (e: Event): void => e.preventDefault();
    document.addEventListener('keydown', took);
    press('j');
    document.removeEventListener('keydown', took);
    assert.equal(current(log), '');
  });

  it('are typed in a select or a contenteditable too', () => {
    const { log } = chatIn('screen');
    const select = document.body.appendChild(document.createElement('select'));
    select.focus();
    assert.equal(press('j'), false);
    const editor = document.body.appendChild(
      Object.assign(document.createElement('div'), { contentEditable: 'true', tabIndex: 0 }),
    );
    editor.focus();
    assert.equal(press('j', { bubbles: true }), false);
    assert.equal(current(log), '');
  });

  it("move in an agent's drawer's chat, not the Desk's under it, the focus in the drawer or not", () => {
    const desk = chatIn('screen').log;
    const { log } = chatIn('drawer');
    onScreen(log);
    press('j');
    assert.equal(current(desk), '');
    assert.equal(current(log), 'three');
    press('k');
    assert.equal(current(log), 'ok');
  });

  it("go on from the drawer's Chat/Term radio, not from a text field in it", () => {
    const { log } = chatIn('drawer');
    const radio = log.parentElement!.appendChild(Object.assign(document.createElement('input'), { type: 'radio' }));
    radio.focus();
    assert.equal(press('j'), true);
    const field = log.parentElement!.appendChild(document.createElement('input'));
    field.focus();
    assert.equal(press('j'), false);
  });

  it("move in the Desk's chat once the drawer's route is left, its closing drawer still there", () => {
    const desk = chatIn('screen').log;
    chatIn('drawer');
    location.hash = '#/desk/personal';
    press('j');
    assert.notEqual(current(desk), '');
  });

  it("do nothing in a dialog's or a menu's focus, nor while its terminal is on show", () => {
    const { log } = chatIn('screen');
    const dialog = document.body.appendChild(
      Object.assign(document.createElement('div'), { tabIndex: 0, innerHTML: '<button>ok</button>' }),
    );
    dialog.setAttribute('role', 'dialog');
    dialog.focus();
    assert.equal(press('j'), false, 'the dialog itself');
    dialog.querySelector('button')!.focus();
    assert.equal(press('j'), false, 'a button in it');
    dialog.remove();
    const menu = document.body.appendChild(
      Object.assign(document.createElement('div'), { innerHTML: '<button>Copy</button>' }),
    );
    menu.setAttribute('role', 'menu');
    menu.querySelector('button')!.focus();
    assert.equal(press('j'), false, "a menu's item");
    (document.activeElement as HTMLElement).blur(); // its focus lost (a button disabled as it works): the menu still open
    assert.equal(press('j'), false, 'a menu open');
    menu.setAttribute('role', 'dialog');
    assert.equal(press('j'), false, 'a dialog open');
    menu.remove();
    log.style.display = 'none';
    assert.equal(press('j'), false);
  });

  it("in a chat filtered to a topic, start at its latest post and skip the other topics' posts shown dimmed", () => {
    const { log } = chatIn('screen');
    for (const p of [posts(log)[1], posts(log)[4]]) {
      // one and three: where they were
      const peek = document.createElement('div');
      peek.dataset.topicPeek = '';
      p.replaceWith(peek);
      peek.append(p);
    }
    onScreen(log);
    press('j');
    assert.equal(current(log), 'ok', 'not three, dimmed after it');
    press('k');
    press('k');
    assert.equal(current(log), 'hi', 'past one');
  });
});

describe('i', () => {
  const at = (t: HTMLTextAreaElement) => [document.activeElement === t, t.value, t.selectionStart, t.selectionEnd];

  it("goes to the composer, the caret after the draft; Escape out of a Desk's, then i again", () => {
    const { log, input } = chatIn('screen');
    input.value = 'a draft';
    input.setSelectionRange(0, 0);
    press('j'); // from a post too
    assert.notEqual(current(log), '');
    assert.equal(press('i'), true, 'not typed');
    assert.deepEqual(at(input), [true, 'a draft', 7, 7]);
    assert.equal(press('i'), false, 'typed there');
    press('Escape');
    assert.ok(document.activeElement !== input);
    assert.equal(press('i'), true);
    assert.ok(document.activeElement === input);
  });

  it('held down types none of its repeats; pressed again there, it does', () => {
    const { input } = chatIn('screen');
    press('i');
    assert.equal(press('i', { repeat: true }), true);
    assert.equal(press('i'), false);
    assert.equal(press('i', { repeat: true }), false);
    assert.ok(document.activeElement === input);
  });

  it("goes to the agent's drawer's composer, not the Desk's under it", () => {
    chatIn('screen');
    const { log, input } = chatIn('drawer');
    log.style.display = 'none'; // its terminal on show: where a worker's composer is
    assert.equal(press('i'), true);
    assert.ok(document.activeElement === input);
  });

  it('does nothing where j does nothing, on a composer that takes nothing (a question open), nor with none (a stopped Desk)', () => {
    const { input } = chatIn('screen');
    const left = (init?: KeyboardEventInit): void => {
      assert.equal(press('i', init), false);
      assert.ok(document.activeElement !== input);
    };
    for (const mod of ['ctrlKey', 'altKey', 'metaKey', 'isComposing']) left({ [mod]: true });
    const menu = document.body.appendChild(document.createElement('div'));
    for (const role of ['menu', 'dialog']) {
      menu.setAttribute('role', role);
      left();
    }
    menu.remove();
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    left();
    field.remove();
    pc(false);
    left();
    pc(true);
    input.disabled = true;
    left();
    input.remove();
    left();
  });
});

describe('Escape', () => {
  it("in a Desk's composer leaves it, so j and k work next", () => {
    const { log, input } = chatIn('screen');
    input.focus();
    press('Escape');
    assert.ok(document.activeElement !== input);
    press('j');
    assert.notEqual(current(log), '');
  });

  it("in an agent's drawer's composer is the drawer's (it closes), and an IME's", () => {
    const { input } = chatIn('drawer');
    input.focus();
    press('Escape');
    assert.ok(document.activeElement === input);
    const desk = chatIn('screen').input;
    desk.focus();
    press('Escape', { isComposing: true });
    press('Escape', { keyCode: 229 }); // Safari's, an IME's
    assert.ok(document.activeElement === desk);
  });

  it('in another field stays its own', () => {
    chatIn('screen');
    const search = document.body.appendChild(document.createElement('input'));
    search.focus();
    press('Escape');
    assert.ok(document.activeElement === search);
  });
});

it('on a touch device, nothing changes', () => {
  pc(false);
  const { log, input } = chatIn('screen');
  assert.equal(press('j'), false);
  assert.equal(current(log), '');
  input.focus();
  press('Escape');
  assert.ok(document.activeElement === input);
});
