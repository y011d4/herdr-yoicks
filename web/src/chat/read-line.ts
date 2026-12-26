/** chat/read-line.ts — how far the user has read a Desk's chat (createReader, pane-view.ts's). A post is read once its end
 *  stayed a second in sight, the window in use and nothing over it: never by a send or a tap. The posts before the first
 *  one unread are the Desk's mark, kept by the bridge for every device (its State's activity.read); one read past it is
 *  remembered here until the mark gets there. The line (ChatLog.tsx's ReadLine) goes over the first post unread, and moves
 *  only while neither where it is nor where it goes is in sight. */
import { apiPost } from '../shared/api.ts';
import { away } from '../shared/notify.ts';
import { deskChatItems, deskNamed } from '../shared/store.ts';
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

export interface Reader {
  /** the chat's items changed (ChatLog.tsx's, in the store; `anew`: the line goes to its place at once) */
  items(anew: boolean): void;
  /** the chat moved, not by the user's scroll: what is unread by now isn't read, in sight or not, until they scroll
   *  (`release`). Always (a send), or where not all of it fits: of what `came` last, or of all on show. `moved`: the chat was
   *  elsewhere before, so the line may move too */
  hold(why: 'send' | 'came' | 'shown', moved: boolean): void;
  release(): void;
  /** the line over the first post unread, at once */
  place(): void;
  /** the posts unread on show, once the first is over the chat's top edge (its end; while held, its start), else 0 */
  above(): number;
  /** those on show */
  readAll(): void;
  destroy(): void;
}

/** `told`: a second went by, or the line has a place: over the post with that key (null: none). */
export function createReader(el: HTMLElement, desk: string, told: (line: string | null) => void): Reader {
  let keys: string[] = [];
  let line: string | null = null;
  let looked = false;
  let came = new Set<string>(); // the posts new with the last items
  let held = new Set<string>(); // not read until the user scrolls
  let was: string[] = []; // the unread posts whose end was in sight a second ago
  let mark = ''; // the bridge's, as last looked at
  const url = `/api/orchestrators/${encodeURIComponent(desk)}/activity/seen`;
  const past = (key: string): boolean => {
    const mark = deskNamed(desk)?.activity.read;
    const { at, n } = markOf(key);
    return !mark || at > mark.at || (at === mark.at && n > mark.n);
  };
  const unread = (key: string): boolean => past(key) && !seen.has(`${desk} ${key}`);
  // those on show: neither what a topic's view leaves out nor its Gap's dimmed peek
  const left = () =>
    [...el.querySelectorAll<HTMLElement>('[data-post]')].flatMap((p) => {
      const key = p.dataset.post!;
      const post = p.firstElementChild!;
      return unread(key) && !p.closest('[data-topic-peek]') ? { key, post, box: post.getBoundingClientRect() } : [];
    });
  const send = (key: string): void => void apiPost(url, { read: markOf(key) }).catch(() => {});
  const save = (): void => {
    const first = keys.findIndex(unread);
    const to = first < 0 ? keys.at(-1) : keys[first - 1];
    if (to && past(to)) send(to); // again as more is read, comes, or the chat opens
  };
  const read = (list: string[]): void => {
    for (const key of list) seen.add(`${desk} ${key}`);
    if (list.length) save();
  };
  const place = (free = true): void => {
    const box = el.getBoundingClientRect();
    const first = left()[0];
    // the line is a little over its post, its topic's name between them
    const inSight = (y?: number): boolean => y !== undefined && y > box.top - 16 && y < box.bottom + 48;
    const now = el.querySelector('[data-read-line]')?.getBoundingClientRect().top;
    if (free || !(inSight(now) || inSight(first?.box.top))) line = first?.key ?? null;
    told(line);
  };
  const timer = setInterval(() => {
    const to = JSON.stringify(deskNamed(desk)?.activity.read);
    if (to !== mark) save(); // read on another device up to where it was read on here
    mark = to;
    if (line === null && !keys.some(unread)) return;
    const { top, bottom } = el.getBoundingClientRect();
    const now = away()
      ? []
      : left().flatMap(({ key, post, box }) =>
          !held.has(key) &&
          box.bottom > top &&
          box.bottom <= bottom + 1 &&
          post.contains(document.elementFromPoint(box.left + 8, box.bottom - 2))
            ? key
            : [],
        );
    read(now.filter((key) => was.includes(key)));
    was = now;
    place(false);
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
    release: () => held.clear(),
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
    destroy: () => clearInterval(timer),
  };
}
