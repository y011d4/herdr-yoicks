/** chat/post-keys.ts — a PC's keys for the chat on show, as Gmail's and Zulip's: j the next post (a message's bubble: the
 *  user's, the Desk's, a pane's chat's prose), k the one before, the first the one nearest the chat's top; never typed in
 *  a field, nor with a dialog's or a menu's focus. The post gets the focus (style.css draws it), scrolled into view, a
 *  long one from its start, folded as it was. Escape in a Desk's composer, which took no Escape, leaves it for them. */
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';

addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey || !matchMedia(DESKTOP_QUERY).matches) return;
  const t = e.target as HTMLElement;
  // an agent's drawer's is the drawer's own (it closes: app/AgentDrawer.tsx)
  if (e.key === 'Escape') return void (t.id === 'pane-input' && !t.closest('.agent-drawer') && t.blur());
  if ((e.key !== 'j' && e.key !== 'k') || t.isContentEditable || t.closest('input, textarea, select, [role=menu]') || (t.closest('[role=dialog]') && !t.closest('.agent-drawer'))) return;
  // the last: an agent's drawer's (#modal-root's, after #app) over the Desk's suspended under it
  const chat = [...document.querySelectorAll<HTMLElement>('#chat-log')].pop();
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
