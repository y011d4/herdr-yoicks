/** chat/post-keys.ts — a PC's keys for the chat on show, as Gmail's and Zulip's: j the next post (a message's bubble: the
 *  user's, the Desk's, a pane's chat's prose), k the one before, the first the one nearest the chat's top; never typed in
 *  a field, nor with a dialog or a menu open. The post gets the focus (style.css draws it), scrolled into view, a
 *  long one from its start, folded as it was. Escape in a Desk's composer, which took no Escape, leaves it for them. */
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';

addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey || !matchMedia(DESKTOP_QUERY).matches) return;
  const t = e.target as HTMLElement;
  // an agent's drawer's is the drawer's own (it closes: app/AgentDrawer.tsx)
  if (e.key === 'Escape') return void (t.id === 'pane-input' && !t.closest('.agent-drawer') && t.blur());
  // not in a text field (a radio or a checkbox is none: the drawer's Chat/Term), nor with a menu or a dialog but the
  // drawer open, the focus in it or lost (a button disabled as it works)
  if ((e.key !== 'j' && e.key !== 'k') || t.isContentEditable || t.closest('textarea, select, input:not([type=radio]):not([type=checkbox])')
    || document.querySelector('[role=menu], [role=dialog]:not(.agent-drawer-content)')) return;
  // an agent's drawer's over the Desk's suspended under it, by the route: a closing drawer's lingers a moment
  const chat = document.querySelector<HTMLElement>(location.hash.startsWith('#/pane/') ? '.agent-drawer #chat-log' : '#screen #chat-log');
  // a chat filtered to a topic: its posts, not the others' a Gap shows dimmed
  const posts = chat?.style.display === 'none' ? [] : [...chat?.querySelectorAll<HTMLElement>('.chat-user, .chat-assistant') ?? []].filter((p) => !p.closest('[data-topic-peek]'));
  if (!posts.length) return;
  e.preventDefault();
  const at = posts.findIndex((p) => p.contains(document.activeElement));
  const top = chat!.getBoundingClientRect().top;
  const next = at < 0 ? posts.find((p) => p.getBoundingClientRect().bottom > top) ?? posts.at(-1)! : posts[at + (e.key === 'j' ? 1 : -1)] ?? posts[at];
  next.tabIndex = -1;
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: next.offsetHeight > chat!.clientHeight ? 'start' : 'nearest' });
});
