/** chat/post-keys.ts — a PC's keys for the chat on show, as Gmail's and Zulip's: j the next post (a message's bubble: the
 *  user's, the Desk's, a pane's chat's prose), k the one before, the first the latest; never typed in
 *  a field, nor with a dialog or a menu open. The post gets the focus (style.css draws it), scrolled into view, a
 *  long one from its start, folded as it was. Escape in a Desk's composer leaves it for them, unless the composer took it
 *  (a message to take back); i goes to it; the next Escape drops the reply over it.
 *  r, Enter, 1…9 and ? click what the mouse would: below. */

import { showKeys } from '../app/Modals.tsx';
import { ownEscape } from '../app/sheet.ts';
import { DESKTOP_QUERY, plainKey } from '../shared/composer-keys.ts';
import { focusEnd } from './Composer.tsx';

// a text field (a radio or a checkbox is none: the drawer's Chat/Term)
const inField = (t: HTMLElement): boolean =>
  t.isContentEditable || !!t.closest('textarea, select, input:not([type=radio]):not([type=checkbox])');

// Escape with the focus in no field clicks the × of the quote over the Desk's composer, once a press, with nothing open that
// the same key closes: a menu, a dialog (a drawer, a sheet), a topic's view. In capture and first of all (the others' are
// added as they open): by the bubble what the key closed may be gone from the page
addEventListener(
  'keydown',
  (e) => {
    if (
      !plainKey(e, 'Escape') ||
      e.repeat ||
      !matchMedia(DESKTOP_QUERY).matches ||
      inField(document.activeElement as HTMLElement) ||
      ownEscape(e) ||
      document.querySelector('[role=menu], [role=dialog], [data-topic-on]')
    )
      return;
    const drop = document.querySelector<HTMLElement>('#composer-quote button');
    if (drop) e.preventDefault();
    drop?.click();
  },
  true,
);

let entered = false; // by an i maybe still down: its repeats would be typed in the composer

addEventListener('keydown', (e) => {
  if (!e.repeat) entered = false;
  if (entered) return e.preventDefault();
  if (
    e.defaultPrevented ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.ctrlKey ||
    e.altKey ||
    e.metaKey ||
    !matchMedia(DESKTOP_QUERY).matches
  )
    return;
  const t = e.target as HTMLElement;
  // an agent's drawer's is the drawer's own (it closes: app/AgentDrawer.tsx)
  if (e.key === 'Escape') return void (t.id === 'pane-input' && !t.closest('.agent-drawer') && t.blur());
  // not in a text field, nor with a menu or a dialog but the drawer open, the focus in it or lost (a button disabled as
  // it works)
  if (inField(t) || document.querySelector('[role=menu], [role=dialog]:not(.agent-drawer-content)')) return;
  // r: the post with the focus (j's, or its ⋮) replied to, as its ↩ (the composer focused, the r not typed there); Enter
  // on the post itself: its Show more or less; 1…9, once a press, the Desk on show: that answer (Type something and Chat
  // about this are none) of the question the focus is in (a card, one put off), else of the Desk's own open one, else of
  // the first open card, as a tap; never a permission (a screen's prompt, a Desk's own tool): its digit would answer at once, unread. ?: the keys
  // listed (app/Modals.tsx)
  const hit =
    e.key === 'r'
      ? t.closest('.chat-user, .chat-assistant')?.querySelector<HTMLElement>('.chat-reply')
      : e.key === 'Enter'
        ? t.matches('.chat-user, .chat-assistant') && t.querySelector<HTMLElement>('[data-fold] > summary')
        : +e.key > 0 &&
          !e.repeat &&
          !location.hash.startsWith('#/pane/') &&
          (
            t.closest('[data-question-card], [data-deferred]') ??
            document.querySelector('#headless-prompt:not([data-minimized])') ??
            document.querySelector('[data-card-head]')?.parentElement
          )?.querySelectorAll<HTMLElement>('.ask-opt:not(.ask-extra):not([data-answer])')[+e.key - 1];
  if (hit || e.key === '?') e.preventDefault();
  if (hit) return hit.click();
  if (e.key === '?') return showKeys();
  // an agent's drawer's over the Desk's suspended under it, by the route: a closing drawer's lingers a moment
  const on = location.hash.startsWith('#/pane/') ? '.agent-drawer' : '#screen';
  if (e.key === 'i') {
    // not one that takes nothing (a question open); one hidden (under an agent's chat) the browser doesn't focus
    const field = document.querySelector<HTMLTextAreaElement>(`${on} #pane-input:not([disabled])`);
    if (!field) return;
    e.preventDefault();
    entered = true;
    return focusEnd(field);
  }
  if (e.key !== 'j' && e.key !== 'k') return;
  const chat = document.querySelector<HTMLElement>(`${on} #chat-log`);
  // a chat filtered to a topic: its posts, not the others' a Gap shows dimmed
  const posts =
    chat?.style.display === 'none'
      ? []
      : [...(chat?.querySelectorAll<HTMLElement>('.chat-user, .chat-assistant') ?? [])].filter(
          (p) => !p.closest('[data-topic-peek]'),
        );
  if (!posts.length) return;
  e.preventDefault();
  const at = posts.findIndex((p) => p.contains(document.activeElement));
  const next = posts[at < 0 ? posts.length - 1 : at + (e.key === 'j' ? 1 : -1)] ?? posts[at];
  next.tabIndex = -1;
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: next.offsetHeight > chat!.clientHeight ? 'start' : 'nearest' });
});
