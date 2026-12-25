/**
 * A Desk's to-do list for the user (State `orchestrators[].todos`, internal/todo/todo.go: what its
 * orchestrator wrote down for the user to do), as todos/Todos.tsx shows it. Pure: no DOM, no store.
 */
import type { AppState, TodoItem } from '../types.ts';

/** The items to do now (no due, or come due), by when they were added, the first added first or the last (`newest`), and
 *  the ones due later, soonest first either way. The State has them as the orchestrator reads them, oldest first. */
export function splitTodos(items: TodoItem[], now: number, newest = false): { now: TodoItem[]; later: TodoItem[] } {
  const later = items
    .filter((i) => i.due != null && i.due > now)
    .sort((a, b) => a.due! - b.due! || b.createdAt - a.createdAt);
  const due = items.filter((i) => !later.includes(i)).sort((a, b) => a.createdAt - b.createdAt);
  return { now: newest ? due.reverse() : due, later };
}

/** The Desks on which `next` has an item `prev` had not, or had before its orchestrator reworded it (its createdAt; its due's
 *  as it came due: its reminder tells of it), of those `prev` has: a Desk new to it brings its list along. */
export function addedTodos(prev: AppState | null, next: AppState): string[] {
  const had = new Map(
    (prev?.orchestrators ?? []).map((o) => [o.name, new Map((o.todos ?? []).map((i) => [i.id, i.createdAt]))]),
  );
  return (next.orchestrators ?? [])
    .filter((o) => {
      const was = had.get(o.name);
      return was && (o.todos ?? []).some((i) => was.get(i.id) !== i.createdAt && i.due !== i.createdAt);
    })
    .map((o) => o.name);
}

/** A link as its item shows it: a GitHub PR as its repository and number ("r#250"), any other by its
 *  host (the orchestrator wrote the link: the host says where it goes); null for anything but an http(s) URL,
 *  which is then not a link. */
export function linkLabel(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const pr = u.host === 'github.com' ? /^\/[\w.-]+\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/|$)/.exec(u.pathname) : null;
    return pr ? `${pr[1]}#${pr[2]}` : u.host;
  } catch {
    return null;
  }
}

const pad = (n: number): string => String(n).padStart(2, '0');
const hm = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Until this hour the night goes on: to someone still up the day turns after it, not at midnight, so at 01:30
// "tomorrow morning" is the coming one, and an item's "today" or "tomorrow" reads either way.
const NIGHT_END = 5;

/** When an item is for, in local time: "today 18:00", "tomorrow 09:00", "yesterday 09:00", else
 *  "11/30 09:00"; `past` once it has come. */
export function dueLabel(due: number, now: number): { text: string; past: boolean } {
  const d = new Date(due);
  const day = (t: Date): number => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const days = Math.round((day(d) - day(new Date(now))) / 86_400_000); // round: a DST day is 23 or 25 h
  const named: Record<number, string> = { [-1]: 'yesterday', 0: 'today', 1: 'tomorrow' };
  return { text: `${named[days] ?? `${d.getMonth() + 1}/${d.getDate()}`} ${hm(d)}`, past: due <= now };
}

/** A day and time written out, with nothing to work out from now: "Sun 11/29 09:00" (local time). */
export function whenLabel(t: number): string {
  const d = new Date(t);
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${d.getMonth() + 1}/${d.getDate()} ${hm(d)}`;
}

/** A to-do item's due as its row shows it: dueLabel's, but at night (before 05:00) one still ahead is written out
 *  (whenLabel), since "tomorrow 09:00" then reads as the coming morning. */
export function todoDue(due: number, now: number): { text: string; past: boolean } {
  const l = dueLabel(due, now);
  return !l.past && new Date(now).getHours() < NIGHT_END ? { ...l, text: whenLabel(due) } : l;
}

const HOUR = 3_600_000;

/** The 09:00 that "tomorrow morning" means at `now`: the next day's, and at night (before 05:00) that same day's. */
export function nextMorning(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + (d.getHours() < NIGHT_END ? 0 : 1), 9).getTime();
}

/** `h` hours from `now`, to the whole minute, rounded up (the bridge reminds at the minute's tick). */
export const hoursFrom = (now: number, h: number): number => Math.ceil((now + h * HOUR) / 60_000) * 60_000;

/** Snooze's presets at `now`, each to the whole minute: in 1 and 3 hours (hoursFrom; `hours` marks these, whose time moves
 *  with the clock), then the sooner first, this evening (18:00, while that is an hour or more ahead) and tomorrow morning
 *  (nextMorning: 09:00, as a due given as a date). */
export function snoozeChoices(now: number): { label: string; at: number; hours?: number }[] {
  const d = new Date(now);
  const evening = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 18).getTime();
  const named = [{ label: 'Tomorrow morning', at: nextMorning(now) }];
  if (evening - now >= HOUR) named.push({ label: 'This evening', at: evening });
  return [
    { label: 'In 1 hour', at: hoursFrom(now, 1), hours: 1 },
    { label: 'In 3 hours', at: hoursFrom(now, 3), hours: 3 },
    ...named.sort((a, b) => a.at - b.at),
  ];
}

/** What the user did to an item: ticked it off, dismissed it, put it off to `due`. */
export type TodoAction = { kind: 'done' | 'dismiss' } | { kind: 'snooze'; due: number };

/** How long an item acted on stays on its row with Undo before the request goes: an undone one sends nothing (so a
 *  Desk is never woken for a done that was taken back). */
export const UNDO_WINDOW = 5_000;

/** The row of an item acted on, until its request goes: "Done", "Dismissed", "Snoozed until Sun 11/29 09:00". */
export function actionLabel(a: TodoAction): string {
  return a.kind === 'snooze' ? `Snoozed until ${whenLabel(a.due)}` : a.kind === 'done' ? 'Done' : 'Dismissed';
}

/** The request `a` on item `id` of Desk `desk` is, once its undo window is over: done and dismiss a DELETE
 *  (?dismiss=1 for the second), snooze a PATCH of its due. */
export function todoRequest(
  desk: string,
  id: string,
  a: TodoAction,
): { method: 'DELETE' | 'PATCH'; path: string; body?: { due: number } } {
  const path = `/api/orchestrators/${encodeURIComponent(desk)}/todos/${encodeURIComponent(id)}`;
  if (a.kind === 'snooze') return { method: 'PATCH', path, body: { due: a.due } };
  return { method: 'DELETE', path: a.kind === 'dismiss' ? `${path}?dismiss=1` : path };
}

/** `t` as an <input type="datetime-local"> takes it: local time, to the minute ("2026-11-29T09:00": its day, as an
 *  <input type="date"> takes it, and its time of day, 24-hour, either side of the T). */
export function localInput(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Day `day`, as an <input type="date"> gives it ("2026-11-29"), at time `time` as typed, 24-hour ("18:30", "18.30",
 *  "1830", "9:05", "905", or "9" for 09:00), local time; NaN where either can't be read. */
export function dayAt(day: string, time: string): number {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const t = /^(\d{1,2})(?:[:.]?(\d{2}))?$/.exec(time.normalize('NFKC').trim()); // NFKC: full-width digits, as an IME types them
  const h = Number(t?.[1]),
    m = Number(t?.[2] ?? 0);
  if (!d || !t || h > 23 || m > 59) return NaN;
  return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), h, m).getTime();
}
