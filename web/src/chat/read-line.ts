/** chat/read-line.ts — how far the user has read a Desk's chat (createReader, pane-view.ts's). A post is read once its end
 *  stayed a second in sight, the window in use and nothing over it: never by a send or a tap. The posts before the first
 *  one unread are the Desk's mark, kept by the bridge for every device (its State's activity.read); one read past it is
 *  remembered here until the mark gets there. The line (ChatLog.tsx's ReadLine) goes over the first post unread, and moves
 *  only while neither where it is nor where it goes is in sight, or nobody looks: this window left, or untouched for long.
 *  Read on on another device meanwhile, the chat goes to it too, as if opened anew (sync). */
import { apiPost } from '../shared/api.ts';
import { away } from '../shared/notify.ts';
import { deskChatItems, deskNamed, store } from '../shared/store.ts';
import type { TimelineItem } from '../transcript.ts';
import type { ReadMark } from '../types.ts';

/** Each item's key where it is one of the Desk's posts, `<time>.<n>`: its time and its number among the posts of that time
 *  (a reply's share one). The same on every device, and across resets. */
export function postKeys(items: TimelineItem[]): (string | undefined)[] {
  let at: number | null = null;
  let n = 0;
  return items.map((it) => {
    if (it.kind !== 'assistant' || it.ts === null) return undefined;
    n = it.ts === at ? n + 1 : 1;
    at = it.ts;
    return `${at}.${n}`;
  });
}
const markOf = (key: string): ReadMark => {
  const [at, n] = key.split('.').map(Number);
  return { at, n };
};

const seen = new Set<string>(); // `<desk> <key>` of the posts read here, for the app's life
const LEFT_MS = 10_000; // untouched this long, the user may be elsewhere; 12 times as long, they are

export interface Reader {
  /** the chat's items changed (ChatLog.tsx's, in the store; `anew`: the line goes to its place at once) */
  items(anew: boolean): void;
  /** the chat moved, not by the user's scroll: what is unread by now isn't read, in sight or not, until they scroll
   *  (`release`). Always (a send), or where not all of it fits: of what `came` last, or of all on show. `moved`: the chat was
   *  elsewhere before, so the line may move too */
  hold(why: 'send' | 'came' | 'shown', moved: boolean): void;
  release(): void;
  /** a new State, or the page left: to where the user read on on another device */
  sync(): void;
  /** the line over the first post unread, at once */
  place(): void;
  /** the posts unread on show, once the first is over the chat's top edge (its end; while held, its start), else 0 */
  above(): number;
  /** those on show */
  readAll(): void;
  destroy(): void;
}

/** `told`: a second went by, or the line has a place: over the post with that key (null: none); `go`: the chat goes to it. */
export function createReader(el: HTMLElement, desk: string, told: (line: string | null, go: boolean) => void): Reader {
  let keys: string[] = [];
  let line: string | null = null;
  let looked = false;
  let came = new Set<string>(); // the posts new with the last items
  let held = new Set<string>(); // not read until the user scrolls
  let was: string[] = []; // the unread posts whose end was in sight a second ago
  const marked = (m = deskNamed(desk)?.activity?.read): string => (m ? `${m.at}.${m.n}` : '');
  let mark = marked(); // the bridge's, as last looked at
  let sent = '0.0'; // this device's own
  let opens = store.wsOpens; // the socket it came on
  let used = Date.now(); // the user's last touch of this window, or their return to it
  let back = false; // returned, and not touched it yet
  let on = false; // something read here since that
  let alone = false; // the chat went to the line with nobody here: nothing is read until they are
  let behind = false; // read on on another device, the chat not gone there yet, nor scrolled here since
  const listeners = new AbortController();
  const touched = (e: Event): void => {
    if (e.type === 'focus' && e.target !== window) return; // a field's
    used = Date.now();
    back = e.type === 'focus' || e.type === 'visibilitychange';
    alone = on = false;
  };
  const gone = (): boolean => document.hidden || Date.now() - used > LEFT_MS * (away() ? 1 : 12);
  const signs = ['pointerdown', 'touchmove', 'wheel', 'keydown', 'focus', 'visibilitychange']; // a mouse moves as a PC wakes too
  for (const sign of signs) addEventListener(sign, touched, { signal: listeners.signal, capture: true, passive: true });
  const url = `/api/orchestrators/${encodeURIComponent(desk)}/activity/seen`;
  const past = (key: string, than = deskNamed(desk)?.activity.read): boolean => {
    const { at, n } = markOf(key);
    return !than || at > than.at || (at === than.at && n > than.n);
  };
  const unread = (key: string): boolean => past(key) && !seen.has(`${desk} ${key}`);
  // those on show: neither what a topic's view leaves out nor its Gap's dimmed peek
  const left = () =>
    [...el.querySelectorAll<HTMLElement>('[data-post]')].flatMap((p) => {
      const key = p.dataset.post!;
      const post = p.firstElementChild!;
      return unread(key) && !p.closest('[data-topic-peek]') ? { key, post, box: post.getBoundingClientRect() } : [];
    });
  const send = (key: string): void => {
    sent = key;
    apiPost(url, { read: markOf(key) }).catch(() => {});
  };
  const save = (): void => {
    const first = keys.findIndex(unread);
    const to = first < 0 ? keys.at(-1) : keys[first - 1];
    if (to && past(to)) send(to); // again as more is read, comes, or the chat opens
  };
  const read = (list: string[]): void => {
    for (const key of list) seen.add(`${desk} ${key}`);
    on ||= !!list.length;
    if (list.length) save();
  };
  const place = (free = true, go = false): void => {
    const box = el.getBoundingClientRect();
    const first = left()[0];
    // the line is a little over its post, its topic's name between them
    const inSight = (y?: number): boolean => y !== undefined && y > box.top - 16 && y < box.bottom + 48;
    const now = el.querySelector('[data-read-line]')?.getBoundingClientRect().top;
    if (free || !(inSight(now) || inSight(first?.box.top))) line = first?.key ?? null;
    told(line, go);
  };
  const sync = (): void => {
    const to = marked();
    const anew = opens !== store.wsOpens;
    const news = !!mark && to !== mark && past(to, markOf(sent)); // read on another device
    if (to !== mark || anew) save(); // read on there up to where it was here, or here with the link down
    [mark, opens] = [to, store.wsOpens];
    behind ||= news;
    const idle = Date.now() - used;
    // one that just came doesn't tell where the user is: any screen left open in front reads it by itself
    const there = news && idle > LEFT_MS && markOf(to).at < Date.now() - LEFT_MS;
    // just back: what was read before that, and, where they read on here since, only what the link then missed
    const here = back && idle < LEFT_MS && markOf(to).at < used && (!on || anew);
    if (!behind || !(gone() || here || there)) return;
    behind = false;
    alone = !away() && idle > LEFT_MS;
    place(true, true);
  };
  const timer = setInterval(() => {
    if (opens === store.wsOpens) sync(); // else its State is on the way
    const { top, bottom } = el.getBoundingClientRect();
    const now = away()
      ? []
      : left().flatMap(({ key, post, box }) =>
          !alone &&
          !held.has(key) &&
          box.bottom > top &&
          box.bottom <= bottom + 1 &&
          post.contains(document.elementFromPoint(box.left + 8, box.bottom - 2))
            ? key
            : [],
        );
    read(now.filter((key) => was.includes(key)));
    was = now;
    place(gone());
  }, 1000);
  return {
    items(anew) {
      const old = new Set(keys);
      keys = postKeys(deskChatItems(desk) ?? []).flatMap((key) => key ?? []);
      came = new Set(keys.filter((key) => !old.has(key)));
      const d = deskNamed(desk);
      // the first look at this Desk ever: all there is is old (nothing: what comes is not)
      if (!looked && d && !d.activity.read) keys.length ? read(keys) : send('1.1');
      else save();
      looked = true;
      place(anew || away());
    },
    hold(why, moved) {
      const first = left().find((p) => why !== 'came' || came.has(p.key));
      if (!first || (why !== 'send' && first.box.top >= el.getBoundingClientRect().top)) return;
      held = new Set(keys.filter(unread));
      place(moved);
    },
    release() {
      held.clear();
      behind = false;
    },
    sync,
    place() {
      was = []; // a page left: a second in sight starts over
      place();
    },
    above() {
      const list = left();
      return list.length && list[0].box[held.has(list[0].key) ? 'top' : 'bottom'] < el.getBoundingClientRect().top
        ? list.length
        : 0;
    },
    readAll() {
      read(left().map((p) => p.key));
      place();
    },
    destroy() {
      clearInterval(timer);
      listeners.abort();
    },
  };
}
