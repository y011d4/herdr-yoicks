/**
 * A Desk's schedules as schedules/Schedules.tsx shows them: config.json's (GET /api/config's orchestrators[].schedules) and
 * what each did (the State's orchestrators[].schedules). Pure: no DOM, no store.
 */
import { dueLabel } from '../todos/todos.ts';
import type { ConfigSchedule, ScheduleFields, ScheduleView } from '../types.ts';

/** The days, in the week's order from Monday, as config.json names them. */
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const WEEKDAYS = DAYS.slice(0, 5).join();

/** The bridge's limits (internal/schedule/schedule.go), which the form keeps to. */
export const MAX_SCHEDULES = 10;
export const MAX_LABEL = 40;
export const MAX_PROMPT = 1000;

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

const everyText = (n: number): string => (n % 60 ? `every ${n} min` : n === 60 ? 'every hour' : `every ${n / 60} h`);

/** When a schedule runs: "18:00 · weekdays", "every 5 min · 09:00–19:00 · every day · Asia/Tokyo". */
export function whenText(f: ScheduleFields): string {
  return [
    f.at || (f.every ? everyText(f.every) : ''),
    !f.at && f.between ? `${f.between[0]}–${f.between[1]}` : '',
    daysText(f.days),
    f.tz,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The editor's example of a run's wake-up, as its Desk gets it (internal/schedule/schedule.go's message) but for its time,
 *  shortened to `time` (HH:MM; the bridge writes the date and the zone too): its first line, what a check found (made
 *  up: the editor runs nothing; `wake` null = no check) and the instruction, cut at 120 characters. */
export function wakeExample(name: string, time: string, wake: 'change' | 'new_lines' | null, prompt: string): string[] {
  const chars = [...prompt.trim()];
  const said = ((chars.length > 120 ? `${chars.slice(0, 120).join('')}…` : chars.join('')) || '…')
    .split('\n')
    .map((l, i) => (i ? `[yoicks] | ${l}` : `[yoicks] the user's instruction for it: ${l}`).trimEnd());
  const head = `[yoicks] schedule "${name}" at ${time}`;
  if (!wake) return [head, ...said];
  const [found, ...data] =
    wake === 'new_lines'
      ? ['found 2 new lines', 'a new line of its output', 'another new line']
      : ['gave a new output (2 lines)', 'its output’s first line', 'its second line'];
  return [`${head}: its check ${found}`, ...data.map((l) => `[yoicks] > (${l})`), ...said];
}

/** A schedule as the app saves it: config.json's, without what only the bridge says of it. */
export function fieldsOf(c: ConfigSchedule): ScheduleFields {
  const { problem: _, pending: __, ...f } = c;
  return f;
}

/** An id for a new schedule: config.json's records go by it, and it never changes (eight hex digits). */
export function newScheduleId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What a schedule's row says of it under its name, and whether that is a failure: its problem, its command waiting
 *  for approval (a Desk set it), off, or what it did last and when it runs next ("due now": its time has come, and it waits, for its Desk's Start or
 *  the hour's room). */
export function statusText(
  c: ConfigSchedule,
  v: ScheduleView | undefined,
  now: number,
): { text: string; failed: boolean } {
  if (c.problem) return { text: c.problem, failed: true };
  if (c.pending) return { text: 'Its check command waits for your approval', failed: true };
  if (!c.enabled) return { text: 'Off', failed: false };
  const last = v?.last ? `${dueLabel(v.last.at, now).text} · ${v.last.text}` : 'Not run yet';
  const next = v?.nextAt == null ? '' : v.nextAt <= now ? ' · due now' : ` · next ${dueLabel(v.nextAt, now).text}`;
  return { text: last + next, failed: v?.last?.ok === false };
}

/** What Settings' Schedules row says of a Desk's schedules (the State's): how many are on of all ("2 of 3", "3 of 3":
 *  the first number is always the ones on), then how many last failed while some did ("2 of 3 / 1 failing"; one off
 *  has no last run), or "none". */
export function countText(views: ScheduleView[]): { text: string; failing: boolean } {
  if (!views.length) return { text: 'none', failing: false };
  const on = views.filter((v) => v.enabled).length;
  const failing = views.filter((v) => v.last?.ok === false).length;
  return { text: `${on} of ${views.length}${failing ? ` / ${failing} failing` : ''}`, failing: failing > 0 };
}

/** A save's 400 as the form shows it: PATCH /api/config names the schedule and its field (`schedules.list[2].at: a time
 *  as HH:MM`). `field` is config.json's key (at, every, between, days, tz, command, wake_on, prompt, label, id); null
 *  for any other message. */
export function fieldError(message: string): { at: number; field: string; text: string } | null {
  const m = /^schedules\.list\[(\d+)\]\.([a-z_]+): (.+)$/s.exec(message);
  return m ? { at: Number(m[1]), field: m[2], text: m[3] } : null;
}
