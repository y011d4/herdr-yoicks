/**
 * A Home's schedules as ui/Schedules.tsx shows them: config.json's (GET /api/config's orchestrators[].schedules) and
 * what each did (the State's orchestrators[].schedules). Pure: no DOM, no store.
 */
import { dueLabel } from './todos.ts';
import type { ConfigSchedule, ScheduleFields, ScheduleView } from './types.ts';

/** The days, in the week's order from Monday, as config.json names them. */
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const WEEKDAYS = DAYS.slice(0, 5).join();

/** The bridge's limits (schedule.go), which the form keeps to. */
export const MAX_SCHEDULES = 10;
export const MAX_LABEL = 40;
export const MAX_PROMPT = 1000;

/** A day's short name, as the form's chips and daysText write it: "Mon". */
export const dayName = (d: string): string => d[0].toUpperCase() + d.slice(1);

/** A schedule's days in a few words: every day, weekdays, weekends, else the days ("Mon, Wed"). */
export function daysText(days: string[]): string {
  const on = DAYS.filter((d) => days.includes(d));
  if (!on.length || on.length === 7) return 'every day';
  if (on.join() === WEEKDAYS) return 'weekdays';
  if (on.join() === 'sat,sun') return 'weekends';
  return on.map(dayName).join(', ');
}

/** A time as typed, always 24-hour ("18:00", "1800", "9:05", "905", "18"; a phone's number pad has no colon), as
 *  config.json has it ("18:00"); null for anything else. */
export function clockTime(typed: string): string | null {
  const m = /^(\d{1,2})(?:[:.]?(\d{2}))?$/.exec(typed.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2] ?? '00'}`;
}

/** "every 5 min", "every hour", "every 2 h". */
const everyText = (n: number): string => (n % 60 ? `every ${n} min` : n === 60 ? 'every hour' : `every ${n / 60} h`);

/** When a schedule runs: "18:00 · weekdays", "every 5 min · 09:00–19:00 · every day · Asia/Tokyo". */
export function whenText(f: ScheduleFields): string {
  return [f.at || (f.every ? everyText(f.every) : ''), !f.at && f.between ? `${f.between[0]}–${f.between[1]}` : '', daysText(f.days), f.tz].filter(Boolean).join(' · ');
}

/** A schedule as the app saves it: config.json's, without what only the bridge says of it. */
export function fieldsOf(c: ConfigSchedule): ScheduleFields {
  const { problem: _, ...f } = c;
  return f;
}

/** An id for a new schedule: config.json's records go by it, and it never changes (eight hex digits). */
export function newScheduleId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What a schedule's row says of it under its name, and whether that is a failure: its problem, off, or what it did
 *  last and when it runs next ("due now": its time has come, and it waits, for its Home's Start or the hour's room). */
export function statusText(c: ConfigSchedule, v: ScheduleView | undefined, now: number): { text: string; failed: boolean } {
  if (c.problem) return { text: c.problem, failed: true };
  if (!c.enabled) return { text: 'Off', failed: false };
  const last = v?.last ? `${dueLabel(v.last.at, now).text} · ${v.last.text}` : 'Not run yet';
  const next = v?.nextAt == null ? '' : v.nextAt <= now ? ' · due now' : ` · next ${dueLabel(v.nextAt, now).text}`;
  return { text: last + next, failed: v?.last?.ok === false };
}

/** A save's 400 as the form shows it: PATCH /api/config names the schedule and its field (`schedules.list[2].at: a time
 *  as HH:MM`). `field` is config.json's key (at, every, between, days, tz, command, wake_on, prompt, label, id); null
 *  for any other message. */
export function fieldError(message: string): { at: number; field: string; text: string } | null {
  const m = /^schedules\.list\[(\d+)\]\.([a-z_]+): (.+)$/s.exec(message);
  return m ? { at: Number(m[1]), field: m[2], text: m[3] } : null;
}

/** A schedule a new one can start from: its fields, filled for a Home, edited before they are added like any other's. */
export interface ScheduleTemplate { key: string; label: string; about: string; fields: ScheduleFields }

const PR_MERGES_PROMPT = 'Each line is a PR on your to-do list that is no longer open, with its to-do item\'s id and its worker. '
  + 'MERGED: mark its item done; if your local rules allow a deploy after a merge in that repository, have that worker (or a new one '
  + 'there) deploy it as they say, with the checks they name, and tell me the result in one line, else tell me in one line that it is '
  + 'merged; then clean up the worker. CLOSED: mark its item done, tell me in one line, and ask before cleaning up its worker. '
  + 'UNREADABLE: tell me in one line that its merge won\'t be noticed.';

/** The built-in templates (+ Add a schedule offers them), for `home`: a template's own id while none of `taken` (the Home's
 *  schedules' ids) has it, else `id` (the new one's). The check runs the bridge's own binary, `$YOICKS_BIN`, on this Home's
 *  to-do list; a Home's name needs no quoting (letters, digits, - and _). */
export function scheduleTemplates(home: string, id: string, taken: string[]): ScheduleTemplate[] {
  const own = (want: string): string => (taken.includes(want) ? id : want);
  return [{
    key: 'pr-merges', label: 'PR merges', about: 'Wakes this Home when a GitHub PR on its to-do list is merged or closed (gh on the PC, logged in)',
    fields: { id: own('pr-merges'), label: 'PR merges', enabled: true, at: '', every: 1, days: [], between: null, tz: '',
      command: `"$YOICKS_BIN" todo-prs ${home}`, wakeOn: 'new_lines', prompt: PR_MERGES_PROMPT },
  }];
}
