// @vitest-environment happy-dom
// schedules.ts (pure) and schedules/Schedules.tsx, a Desk's Schedules sheet (Settings' Desks → Schedules): its entry's schedules in
// config.json, saved whole over the file the form was filled from. The recorded config: personal's digest (18:00 on
// weekdays), reviews (every 5 min between 09:00 and 19:00, Asia/Tokyo, a check on new lines) and old (one the bridge
// can't run); the recorded State: personal running, digest's last run fine, reviews' check failed.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clockTime, countText, daysText, fieldError, newScheduleId, statusText, wakeExample, whenText } from './schedules.ts';
import { setAppState } from '../shared/store.ts';
import type { AppState, ConfigSchedule, ScheduleFields } from '../types.ts';
import { Modals } from '../app/Modals.tsx';
import { openSchedules, SchedulesSheet } from './Schedules.tsx';
import { config as recorded, state as recordedState } from '../../test/contract.gen.ts';
import { fire, render } from '../../test/render.ts';

const sched = (f: Partial<ConfigSchedule> = {}): ConfigSchedule =>
  ({ id: 'x', label: '', enabled: true, at: '18:00', every: 0, days: [], between: null, tz: '', command: '', wakeOn: '', prompt: 'p', problem: '', ...f });

describe('schedules.ts', () => {
  it('says when a schedule runs in a few words', () => {
    assert.equal(daysText([]), 'every day');
    assert.equal(daysText(['sun', 'sat', 'fri', 'thu', 'wed', 'tue', 'mon']), 'every day');
    assert.equal(daysText(['fri', 'mon', 'tue', 'wed', 'thu']), 'weekdays');
    assert.equal(daysText(['sun', 'sat']), 'weekends');
    assert.equal(daysText(['wed', 'mon']), 'Mon, Wed');
    assert.equal(whenText(sched({ days: ['mon', 'tue', 'wed', 'thu', 'fri'] })), '18:00 · weekdays');
    assert.equal(whenText(sched({ at: '', every: 5, between: ['09:00', '19:00'], tz: 'Asia/Tokyo' })), 'every 5 min · 09:00–19:00 · every day · Asia/Tokyo');
    assert.equal(whenText(sched({ at: '', every: 60 })), 'every hour · every day');
    assert.equal(whenText(sched({ at: '', every: 180 })), 'every 3 h · every day');
    assert.equal(whenText(sched({ at: '', every: 90 })), 'every 90 min · every day');
    assert.equal(whenText(sched({ at: '', every: 0 })), 'every day', 'one the bridge can’t run: no time to say');
  });

  it('says what a schedule did last and when it runs next, its problem first', () => {
    const now = new Date(2026, 10, 30, 10, 0).getTime();
    const t = (h: number, m = 0, d = 30) => new Date(2026, 10, d, h, m).getTime();
    assert.deepEqual(statusText(sched({ problem: 'at: a time as HH:MM' }), undefined, now), { text: 'at: a time as HH:MM', failed: true });
    assert.deepEqual(statusText(sched({ enabled: false }), { id: 'x', enabled: false, nextAt: null, last: { at: t(9), ok: false, text: 'f' } }, now), { text: 'Off', failed: false });
    assert.deepEqual(statusText(sched(), undefined, now), { text: 'Not run yet', failed: false });
    assert.deepEqual(statusText(sched(), { id: 'x', enabled: true, nextAt: t(18), last: { at: t(18, 0, 29), ok: true, text: 'woke its Desk: its instruction' } }, now),
      { text: 'yesterday 18:00 · woke its Desk: its instruction · next today 18:00', failed: false });
    assert.deepEqual(statusText(sched(), { id: 'x', enabled: true, nextAt: t(9, 30), last: { at: t(9, 29), ok: false, text: 'its check failed: it exited with 1' } }, now),
      { text: 'today 09:29 · its check failed: it exited with 1 · due now', failed: true });
  });

  it('counts the schedules that are on of all, then the failing ones while some fail', () => {
    const on = { id: 'on', enabled: true, nextAt: 1, last: null };
    const off = { id: 'off', enabled: false, nextAt: null, last: null };
    const failed = { ...on, id: 'f', last: { at: 1, ok: false, text: 'f' } };
    assert.deepEqual(countText([]), { text: 'none', failing: false });
    assert.deepEqual(countText([on, { ...on, id: 'b' }]), { text: '2 of 2', failing: false });
    assert.deepEqual(countText([on, off]), { text: '1 of 2', failing: false });
    assert.deepEqual(countText([off]), { text: '0 of 1', failing: false });
    assert.deepEqual(countText([failed, on, off]), { text: '2 of 3 / 1 failing', failing: true });
    assert.deepEqual(countText([failed, { ...failed, id: 'g' }, off]), { text: '2 of 3 / 2 failing', failing: true });
  });

  it('makes the editor’s example of a wake-up as the bridge writes one: no check, new lines, a changed output', () => {
    assert.deepEqual(wakeExample('Evening summary', '18:00', null, ' Sum up.\nKeep it short. '),
      ['[yoicks] schedule "Evening summary" at 18:00', "[yoicks] the user's instruction for it: Sum up.", '[yoicks] | Keep it short.']);
    assert.deepEqual(wakeExample('x', '09:05', 'new_lines', '').slice(0, 2), ['[yoicks] schedule "x" at 09:05: its check found 2 new lines', '[yoicks] > (a new line of its output)']);
    assert.match(wakeExample('x', '09:05', 'change', 'p')[0], /: its check gave a new output \(2 lines\)$/);
    assert.equal(wakeExample('x', '09:05', null, '').at(-1), "[yoicks] the user's instruction for it: …");
    assert.equal(wakeExample('x', '09:05', null, '😀'.repeat(130)).at(-1), `[yoicks] the user's instruction for it: ${'😀'.repeat(120)}…`, 'cut in characters');
  });

  it('reads a typed time as 24-hour HH:MM, with or without its colon (a phone’s number pad has none)', () => {
    for (const [typed, want] of [['18:00', '18:00'], ['1800', '18:00'], [' 9:05 ', '09:05'], ['905', '09:05'], ['18', '18:00'], ['0', '00:00'],
      ['23.59', '23:59'], ['00:00', '00:00']] as const) assert.equal(clockTime(typed), want, typed);
    for (const typed of ['', '24:00', '12:60', '7:5', '12345', '6:00 PM', '-1', '12:3']) assert.equal(clockTime(typed), null, typed);
  });

  it('reads the field a save’s 400 names, and makes ids the bridge takes', () => {
    assert.deepEqual(fieldError('schedules.list[2].wake_on: change or new_lines'), { at: 2, field: 'wake_on', text: 'change or new_lines' });
    assert.equal(fieldError('schedules.list: at most 10 schedules per Desk'), null);
    assert.equal(fieldError('the file changed'), null);
    for (let i = 0; i < 20; i++) assert.match(newScheduleId(), /^[a-z0-9][a-z0-9-]{0,31}$/);
  });
});

interface Req { method: string; url: string; body: any; answered: boolean; answer: (status: number, body: unknown) => void }
let reqs: Req[];
async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}` === match);
  assert.ok(r, `no open request ${match} (open: ${reqs.filter((q) => !q.answered).map((q) => `${q.method} ${q.url}`).join(', ')})`);
  r.answered = true;
  await act(async () => { r.answer(status, body); for (let i = 0; i < 50; i++) await Promise.resolve(); });
}
const fail = (code: string, message: string) => ({ error: { code, message } });
const patches = () => reqs.filter((q) => q.method === 'PATCH').map((q) => q.body);
const saved = { ok: true, rev: 'r2', restartNeeded: [] };
// the recorded file's schedules as the form sends them (without the bridge's problem)
const list = (): ScheduleFields[] => recorded.orchestrators[0].schedules.map(({ problem: _, ...f }) => f);
/** the recorded config with personal's schedules as `edit` makes them */
const withList = (edit: (l: ConfigSchedule[]) => ConfigSchedule[]) => {
  const c = structuredClone(recorded);
  c.orchestrators[0].schedules = edit(c.orchestrators[0].schedules);
  return c;
};
const running = (on: boolean): AppState => {
  const s = structuredClone(recordedState);
  if (!on) s.orchestrators[0].paneId = null;
  return s;
};

let container: HTMLElement;
let unmount: () => Promise<void>;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const ed = <T extends HTMLElement = HTMLElement>(sel: string) => $<T>(`[data-schedule-editor] ${sel}`);
const field = <T extends HTMLElement = HTMLInputElement>(name: string) => ed(`[data-field=${name}]`) as T;
const tap = (sel: string) => fire(() => $(sel).click());
const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> => fire(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
});
const text = (sel: string) => $(sel)?.textContent ?? null;
/** Opens personal's sheet and answers its read. */
async function open(config = recorded, state = running(true)): Promise<void> {
  setAppState(state);
  await fire(() => openSchedules('personal'));
  await answer('GET /api/config', config);
}

beforeEach(async () => {
  reqs = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)), answered: false,
      answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  localStorage.clear();
  setAppState(running(true));
  ({ container, unmount } = await render(<><SchedulesSheet /><Modals /></>));
});
afterEach(async () => {
  await fire(() => container.querySelector<HTMLElement>('#btn-schedules-close')?.click());
  await unmount();
  vi.unstubAllGlobals();
});

describe('a Desk’s schedules', () => {
  it('lists them in the file’s order: each one’s name, when it runs, what it did last, and its switch', async () => {
    await open();
    assert.equal(text('.settings-sheet-title'), 'Schedules · Personal');
    assert.deepEqual([...container.querySelectorAll('[data-schedule]')].map((r) => r.getAttribute('data-schedule')), ['digest', 'reviews', 'old']);
    assert.equal(text('[data-schedule=digest] [data-action=schedule-open] p'), 'Evening summary');
    assert.equal(text('[data-schedule=reviews] [data-field=when]'), 'every 5 min · 09:00–19:00 · every day · Asia/Tokyo');
    assert.match(text('[data-schedule=reviews] [data-field=status]')!, /^⚠ .* · its check failed: it exited with 1: gh: not logged in$/);
    assert.ok($('[data-schedule=reviews] [data-field=status]').hasAttribute('data-failed'));
    assert.match(text('[data-schedule=digest] [data-field=status]')!, / · woke its Desk: its instruction · /);
    assert.equal(text('[data-schedule=old] [data-field=status]'), '⚠ at (HH:MM) or every (minutes): one of the two', 'one it can’t run says why');
    assert.ok($<HTMLInputElement>('[data-schedule=digest] input[type=checkbox]').checked);
    assert.ok($<HTMLInputElement>('[data-schedule=old] input[type=checkbox]').disabled, 'it is fixed in its editor first');
    assert.match(text('#schedules-note')!, /the PC's \(Asia\/Tokyo\)/);
    await fire(() => openSchedules('personal')); // a second open while one is on show changes nothing
    assert.equal(container.querySelectorAll('.schedules-sheet').length, 1);
  });

  it('says so when there are none, and stops adding at ten', async () => {
    await open(withList(() => []));
    assert.match(text('[data-field=none]')!, /^None yet/);
    await tap('#btn-schedules-close');
    await open(withList(() => Array.from({ length: 10 }, (_, i) => sched({ id: `s${i}` }))));
    assert.ok($<HTMLButtonElement>('[data-action=schedule-add]').disabled);
    assert.equal(text('[data-action=schedule-add]'), 'At most 10 per Desk');
    assert.ok($<HTMLButtonElement>('[data-action=schedule-from-template]').disabled, 'nor from a template');
  });

  it('a switch saves the whole list at once, over the rev it was read at; not while another one is flagged', async () => {
    await open();
    // the recorded old one can't be run: sent back as read, it would be rewritten (or refused), so nothing is sent
    await fire(() => $('[data-schedule=digest] input[type=checkbox]').click());
    assert.equal(patches().length, 0);
    assert.equal(text('[data-field=error]'), '“old” first (fix it in its desk.json, or delete it): at (HH:MM) or every (minutes): one of the two');
    assert.ok($<HTMLInputElement>('[data-schedule=digest] input[type=checkbox]').checked, 'as the file has it');
    // without it, the save goes through and the file is read in again
    await tap('#btn-schedules-close');
    const two = withList((l) => l.slice(0, 2));
    await open(two);
    await fire(() => $('[data-schedule=reviews] input[type=checkbox]').click());
    const want = list().slice(0, 2);
    want[1].enabled = false;
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, schedules: { desk: 'personal', list: want } }]);
    assert.ok($<HTMLInputElement>('[data-schedule=digest] input[type=checkbox]').disabled, 'nothing else while it saves');
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', withList((l) => [l[0], { ...l[1], enabled: false }]));
    assert.equal($<HTMLInputElement>('[data-schedule=reviews] input[type=checkbox]').checked, false);
    assert.equal(text('[data-schedule=reviews] [data-field=status]'), 'Off');
    assert.equal(text('[data-field=error]'), null);
  });

  it('a schedule’s editor has its fields; Save sends it in its place, the others as they were, and says it was saved', async () => {
    await open(withList((l) => l.slice(0, 2)));
    await tap('[data-schedule=reviews] [data-action=schedule-open]');
    assert.equal(field('label').value, 'Review requests');
    assert.equal(field('every').value, '5');
    assert.ok(field('window').checked);
    assert.equal(field('from').value, '09:00');
    assert.equal(field('to').value, '19:00');
    assert.deepEqual([...container.querySelectorAll('[data-day][aria-pressed=true]')].length, 7, 'every day: all seven');
    assert.equal(field('tz').value, 'Asia/Tokyo');
    assert.ok((ed('[data-field=trigger] input[value=check]') as HTMLInputElement).checked);
    assert.equal(field<HTMLTextAreaElement>('command').value, list()[1].command);
    assert.ok((ed('[data-field=wake-on] input[value=new_lines]') as HTMLInputElement).checked);
    assert.match(text('[data-field=last]')!, /its check failed/);
    await type(field('label'), '');
    assert.match(text('[data-field=example]')!, /^\[yoicks\] schedule "reviews" at /, 'no name: its id, as the bridge writes it');
    await type(field('label'), 'PRs to review');
    assert.match(text('[data-field=example]')!, /^\[yoicks\] schedule "PRs to review" at \d\d:\d\d: its check found 2 new lines\n\[yoicks\] > /, 'the example follows what is typed');
    await tap('[data-day=sat]');
    await tap('[data-day=sun]');
    await tap('[data-action=schedule-save]');
    const want = list().slice(0, 2);
    want[1] = { ...want[1], label: 'PRs to review', days: ['mon', 'tue', 'wed', 'thu', 'fri'] };
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, schedules: { desk: 'personal', list: want } }]);
    assert.ok(ed<HTMLFieldSetElement>('fieldset').disabled, 'nothing is typed while it saves: the file read after it fills the fields');
    await answer('PATCH /api/config', saved);
    // the file as the bridge wrote it: a new rev, and its own words (here, another label)
    const after = withList((l) => [l[0], { ...l[1], label: 'PRs to review.', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }]);
    after.rev = 'r2';
    await answer('GET /api/config', after);
    assert.equal(field('label').value, 'PRs to review.', 'filled again from the file');
    assert.equal(ed<HTMLFieldSetElement>('fieldset').disabled, false);
    assert.equal(text('[data-field=saved]'), 'Saved.');
    await type(field('label'), 'More');
    assert.equal(text('[data-field=saved]'), null, 'until something is typed');
    await tap('[data-action=schedule-back]');
    assert.equal(text('[data-schedule=reviews] [data-action=schedule-open] p'), 'PRs to review.');
    await tap('[data-schedule=reviews] [data-action=schedule-open]');
    await tap('[data-action=schedule-save]');
    assert.equal(patches()[1].baseRev, 'r2', 'the next save over the file as read');
  });

  it('a config.json the app can’t edit: the schedules are shown, nothing saves, and All schedules goes back', async () => {
    await open({ ...withList((l) => l.slice(0, 2)), problem: 'config.json is a symbolic link' });
    assert.equal(text('#schedules-note'), 'config.json is a symbolic link');
    assert.ok($<HTMLInputElement>('[data-schedule=digest] input[type=checkbox]').disabled);
    await tap('[data-schedule=digest] [data-action=schedule-open]');
    assert.ok(ed<HTMLFieldSetElement>('fieldset').disabled);
    assert.equal(ed<HTMLButtonElement>('[data-action=schedule-back]').disabled, false);
    await tap('[data-action=schedule-back]');
    assert.ok($('[data-schedule=reviews]'), 'the list again');
  });

  it('two schedules of one id (the bridge flags the second) are two rows: each opens itself, and Delete… takes out that one', async () => {
    await open(withList((l) => [l[0], { ...l[0], label: 'Copy', problem: 'id: digest is there twice' }]));
    await tap('[data-schedule=digest]:nth-child(2) [data-action=schedule-open]');
    assert.equal(field('label').value, 'Copy');
    assert.match(text('[data-field=problem]')!, /is there twice/);
    await tap('[data-action=schedule-delete]');
    await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
    assert.deepEqual(patches()[0].schedules.list, [list()[0]], 'the first stays');
  });

  it('the name and the instruction are counted in characters, as the bridge counts them', async () => {
    await open(withList(() => []));
    await tap('[data-action=schedule-add]');
    await type(field('at'), '09:00');
    await type(field('label'), '😀'.repeat(41));
    await type(field<HTMLTextAreaElement>('prompt'), '😀'.repeat(1001));
    await tap('[data-action=schedule-save]');
    assert.equal(patches().length, 0);
    assert.match(text('[data-schedule-editor]')!, /At most 40 characters/);
    assert.match(text('[data-schedule-editor]')!, /At most 1000 characters/);
    await type(field('label'), '😀'.repeat(40));
    await type(field<HTMLTextAreaElement>('prompt'), '😀'.repeat(1000));
    await tap('[data-action=schedule-save]');
    assert.equal(patches().length, 1, 'at the limits: 40 and 1000 characters, twice as many UTF-16 units');
  });

  it('a new one: what is missing is said under its field before anything is sent; Add appends it', async () => {
    await open(withList((l) => l.slice(0, 2)));
    await tap('[data-action=schedule-add]');
    assert.equal(text('.settings-section-title'), 'New schedule');
    assert.equal(ed('[data-action=schedule-run]'), null, 'Run now once it is saved');
    await tap('[data-day=mon]'); // all but Monday
    await tap('[data-action=schedule-save]');
    assert.equal(patches().length, 0);
    assert.match(text('[data-schedule-editor]')!, /A time/);
    assert.match(text('[data-schedule-editor]')!, /What the Desk is to do/);
    // every…, only between, a check
    await fire(() => (ed('[data-field=mode] input[value=every]') as HTMLInputElement).click());
    await type(field('every'), '1441');
    await fire(() => field('window').click());
    await type(field('from'), '22:00');
    await type(field('to'), '22:00');
    await tap('[data-action=schedule-save]');
    assert.equal(patches().length, 0);
    assert.match(text('[data-schedule-editor]')!, /1 to 1440 minutes/);
    assert.equal(text('[data-field=between-note]'), 'Two different times');
    await type(field('every'), '15');
    await type(field('to'), '02:00');
    assert.ok(field('check').classList.contains('hidden'), 'a new one wakes its Desk every time');
    await fire(() => (ed('[data-field=trigger] input[value=check]') as HTMLInputElement).click());
    assert.ok(!field('check').classList.contains('hidden'), 'a check: its command and what counts as new');
    assert.ok((ed('[data-field=wake-on] input[value=new_lines]') as HTMLInputElement).checked, 'a new check counts new lines');
    await tap('[data-action=schedule-save]');
    assert.equal(patches().length, 0);
    assert.match(text('[data-schedule-editor]')!, /A command to run, or pick Every time/);
    await type(field<HTMLTextAreaElement>('command'), '  ls ~/inbox  ');
    await type(field<HTMLTextAreaElement>('prompt'), ' Tell me what came in. ');
    await tap('[data-action=schedule-save]');
    const [p] = patches();
    const added = p.schedules.list.at(-1);
    assert.deepEqual(p.schedules.list.slice(0, 2), list().slice(0, 2));
    assert.match(added.id, /^[0-9a-f]{8}$/);
    assert.deepEqual({ ...added, id: '' }, { id: '', label: '', enabled: true, at: '', every: 15, days: ['tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
      between: ['22:00', '02:00'], tz: '', command: 'ls ~/inbox', wakeOn: 'new_lines', prompt: 'Tell me what came in.' });
    // the bridge's 400 for it: under the field it names
    await answer('PATCH /api/config', fail('invalid_params', 'schedules.list[2].command: a command or script for sh (or one starting with #!), at most 8000 bytes'), 400);
    assert.equal(text('[data-field=command] + .mantine-InputWrapper-error') ?? text('.mantine-Textarea-error'), 'a command or script for sh (or one starting with #!), at most 8000 bytes');
    assert.equal(field<HTMLTextAreaElement>('prompt').value, ' Tell me what came in. ', 'what was typed stays');
    // one for another schedule (the file changed under the form): beside Save, by that one's name
    await tap('[data-action=schedule-save]');
    await answer('PATCH /api/config', fail('invalid_params', "schedules.list[0].tz: a time zone's name, as Asia/Tokyo (empty: the PC's)"), 400);
    assert.equal(text('[data-schedule-editor] [data-field=error]'), "“Evening summary” (fix or delete it first): a time zone's name, as Asia/Tokyo (empty: the PC's)");
  });

  it('Add from template… lists the templates, each with what it does; one opens the editor filled for this Desk: what is typed over it is added, and then it is a schedule as any', async () => {
    await open(withList((l) => l.slice(0, 2)));
    assert.equal($('[data-template]'), null, 'behind Add from template…');
    await tap('[data-action=schedule-add]');
    assert.equal(field('label').value, '', 'a blank one: no template in the editor');
    assert.equal(ed('[data-template]'), null);
    await tap('[data-action=schedule-back]');
    await tap('[data-action=schedule-from-template]');
    assert.match(text('[data-template=todo-watch]')!, /^To-do watch.*merged, closed or no longer ready/);
    // Escape with the menu up is the menu's: the sheet stays
    await fire(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    assert.ok($('#screen-schedules'), 'the sheet stays');
    if (!$('[data-template=todo-watch]')) await tap('[data-action=schedule-from-template]');
    await tap('[data-template=todo-watch]');
    assert.equal(text('.settings-section-title'), 'New schedule');
    assert.equal(ed('[data-template]'), null);
    assert.equal(field('label').value, 'To-do watch');
    assert.ok((ed('[data-field=mode] input[value=every]') as HTMLInputElement).checked);
    assert.equal(field('every').value, '60');
    assert.match(field<HTMLTextAreaElement>('command').value, /^#!\/bin\/sh\n# yoicks todo-status <desk>.*\n"\$YOICKS_BIN" todo-status personal$/s);
    assert.ok((ed('[data-field=wake-on] input[value=new_lines]') as HTMLInputElement).checked);
    assert.match(field<HTMLTextAreaElement>('prompt').value, /^Each line the check found is an item on your to-do list/);
    await type(field('every'), '2');
    await tap('[data-action=schedule-save]');
    const [p] = patches();
    const [t] = recorded.orchestrators[0].templates;
    assert.deepEqual(p.schedules.list, [...list().slice(0, 2), { ...t.fields, every: 2 }]);
    await answer('PATCH /api/config', saved);
    const after = withList((l) => [...l.slice(0, 2), { ...t.fields, every: 2, problem: '' }]);
    after.rev = 'r2';
    await answer('GET /api/config', after);
    assert.equal(text('.settings-section-title'), 'Schedule', 'the one added, as saved');
    assert.equal(field('every').value, '2');
  });

  it('a template whose id the Desk has already (the bridge sends none) is added under a new one', async () => {
    const c = withList((l) => l.slice(0, 2));
    c.orchestrators[0].templates[0].fields.id = '';
    await open(c);
    await tap('[data-action=schedule-from-template]');
    await tap('[data-template=todo-watch]');
    await tap('[data-action=schedule-save]');
    assert.match(patches()[0].schedules.list.at(-1).id, /^[0-9a-f]{8}$/);
  });

  it('times are typed 24-hour, never picked: saved as HH:MM, one that isn’t a time said under its field', async () => {
    await open(withList((l) => [l[1]]));
    await tap('[data-schedule=reviews] [data-action=schedule-open]');
    assert.equal(container.querySelector('input[type=time]'), null, 'no native picker: it follows the locale, AM/PM in some');
    assert.equal(field('from').inputMode, 'numeric', 'a phone’s number pad');
    assert.equal(field('from').maxLength, -1, 'no length limit: "06:00 PM" pasted and cut to "06:00" would save the morning');
    await type(field('from'), '24:00');
    await tap('[data-action=schedule-save]');
    assert.equal(patches().length, 0);
    assert.equal(text('[data-field=between-note]'), 'Two times as HH:MM, 24-hour (18:00)');
    await type(field('from'), '730');
    await type(field('to'), '18');
    await fire(() => field('to').dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    assert.equal(field('to').value, '18:00', 'tidied once left');
    await tap('[data-action=schedule-save]');
    assert.deepEqual(patches()[0].schedules.list[0].between, ['07:30', '18:00']);
    await answer('PATCH /api/config', fail('invalid_params', 'x'), 400);
    await fire(() => (ed('[data-field=mode] input[value=at]') as HTMLInputElement).click());
    await type(field('at'), '6:00 PM');
    await tap('[data-action=schedule-save]');
    assert.equal(patches().length, 1);
    assert.match(text('[data-schedule-editor]')!, /A time as HH:MM, 24-hour \(18:00\)/);
    await type(field('at'), '1805');
    await tap('[data-action=schedule-save]');
    assert.equal(patches()[1].schedules.list[0].at, '18:05');
  });

  it('an at one drops what only an every one has; Every time drops the check, which comes back as typed', async () => {
    await open(withList((l) => [l[1]]));
    await tap('[data-schedule=reviews] [data-action=schedule-open]');
    await fire(() => (ed('[data-field=mode] input[value=at]') as HTMLInputElement).click());
    await type(field('at'), '07:30');
    await fire(() => (ed('[data-field=trigger] input[value=always]') as HTMLInputElement).click());
    assert.ok(field('check').classList.contains('hidden'));
    await fire(() => (ed('[data-field=trigger] input[value=check]') as HTMLInputElement).click());
    assert.equal(field<HTMLTextAreaElement>('command').value, list()[1].command, 'kept while hidden');
    await fire(() => (ed('[data-field=trigger] input[value=always]') as HTMLInputElement).click());
    await tap('[data-action=schedule-save]');
    assert.deepEqual(patches()[0].schedules.list, [{ ...list()[1], at: '07:30', every: 0, between: null, command: '', wakeOn: '' }]);
  });

  it('⤢ opens the check over the whole screen, unwrapped: what is typed there is the field’s, Tab types spaces; Done, Escape and Back close it alone', async () => {
    await open(withList((l) => [l[1]]));
    await tap('[data-schedule=reviews] [data-action=schedule-open]');
    const sheet = { schedulesSheet: history.state?.schedulesSheet };
    const back = vi.spyOn(history, 'back').mockImplementation(() => {});
    const big = () => $<HTMLTextAreaElement>('[data-check-editor] textarea');
    await tap('[data-action=check-expand]');
    assert.equal(big().value, list()[1].command);
    assert.equal(big().getAttribute('wrap'), 'off', 'a long line scrolls sideways');
    assert.deepEqual(history.state, { ...sheet, checkEditor: true }, 'an entry of its own, over the sheet’s');
    await type(big(), 'gh pr list');
    assert.equal(field<HTMLTextAreaElement>('command').value, 'gh pr list', 'the field has it as it is typed');
    assert.equal(text('[data-field=run-why]'), 'Save first: it runs as saved');
    big().setSelectionRange(0, 0);
    await fire(() => big().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
    assert.equal(big().value, '    gh pr list');
    assert.equal(field<HTMLTextAreaElement>('command').value, '    gh pr list');
    await tap('[data-action=check-done]');
    assert.equal($('[data-check-editor]'), null);
    assert.equal(back.mock.calls.length, 1, 'its entry taken off');
    // Escape is its own: the sheet under it stays
    history.replaceState(sheet, ''); // as once that Back landed
    await tap('[data-action=check-expand]');
    await fire(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    assert.equal($('[data-check-editor]'), null);
    assert.ok($('[data-schedule-editor]'), 'the sheet stays, on this schedule');
    assert.equal(back.mock.calls.length, 2);
    // the phone's Back, off its entry: closed, and no second Back
    history.replaceState(sheet, '');
    await tap('[data-action=check-expand]');
    assert.equal(big().value, '    gh pr list', 'the field as it is now');
    history.replaceState(sheet, '');
    await fire(() => dispatchEvent(new PopStateEvent('popstate')));
    assert.equal($('[data-check-editor]'), null);
    assert.ok($('[data-schedule-editor]'));
    assert.equal(back.mock.calls.length, 2);
    await tap('[data-action=schedule-save]');
    assert.equal(patches()[0].schedules.list[0].command, 'gh pr list');
    back.mockRestore();
    history.replaceState(null, '');
  });

  it('a wake_on the bridge refuses (written by hand) shows neither as picked, so either one is a change', async () => {
    await open(withList((l) => [{ ...l[1], wakeOn: 'lines' as ScheduleFields['wakeOn'], problem: 'wake_on: change or new_lines' }]));
    await tap('[data-schedule=reviews] [data-action=schedule-open]');
    assert.equal(ed('[data-field=wake-on] input:checked'), null);
    await fire(() => (ed('[data-field=wake-on] input[value=new_lines]') as HTMLInputElement).click());
    assert.ok((ed('[data-field=wake-on] input[value=new_lines]') as HTMLInputElement).checked);
    await tap('[data-action=schedule-save]');
    assert.equal(patches()[0].schedules.list[0].wakeOn, 'new_lines');
  });

  it('Run now runs it as saved, while its Desk runs, and says what it did in the sheet', async () => {
    await open(recorded, running(false));
    await tap('[data-schedule=digest] [data-action=schedule-open]');
    assert.ok((ed('[data-action=schedule-run]') as HTMLButtonElement).disabled);
    assert.equal(text('[data-field=run-why]'), 'Its Desk isn’t running');
    await tap('#btn-schedules-close');
    await open();
    await tap('[data-schedule=digest] [data-action=schedule-open]');
    await type(field('label'), 'Typed');
    assert.equal(text('[data-field=run-why]'), 'Save first: it runs as saved');
    await tap('[data-action=schedule-back]');
    await tap('[data-schedule=digest] [data-action=schedule-open]');
    const run = ed('[data-action=schedule-run]') as HTMLButtonElement;
    assert.equal(run.disabled, false);
    await fire(() => run.click());
    assert.equal(run.textContent, 'Running…');
    await answer('POST /api/orchestrators/personal/schedules/digest/run', { ok: true, result: { at: 1, ok: true, text: 'on its way to its Desk: its instruction' } });
    assert.equal(text('[data-field=run-result]'), 'on its way to its Desk: its instruction');
    await fire(() => run.click());
    await answer('POST /api/orchestrators/personal/schedules/digest/run', fail('pending', "its last run's wake-up is on its way to the Desk: try again once it got it"), 409);
    assert.equal(text('[data-field=run-result]'), "⚠ its last run's wake-up is on its way to the Desk: try again once it got it");
    await fire(() => run.click()); // turned off or deleted on another device while its check ran: no result
    await answer('POST /api/orchestrators/personal/schedules/digest/run', { ok: true, result: null });
    assert.equal(text('[data-field=run-result]'), '⚠ it was turned off, deleted or changed meanwhile');
    assert.equal(patches().length, 0);
    await tap('[data-action=schedule-back]');
    await tap('[data-schedule=old] [data-action=schedule-open]');
    assert.ok((ed('[data-action=schedule-run]') as HTMLButtonElement).disabled, 'one it can’t run');
    assert.match(text('[data-field=problem]')!, /^It doesn’t run: at \(HH:MM\)/);
  });

  it('Delete… asks first, then saves the list without it and shows the list', async () => {
    await open(withList((l) => l.slice(0, 2)));
    await tap('[data-schedule=digest] [data-action=schedule-open]');
    await tap('[data-action=schedule-delete]');
    assert.match(document.querySelector('#cf-ok')!.closest('.mantine-Modal-content')!.textContent!, /^Delete “Evening summary”\?/);
    await fire(() => document.querySelector<HTMLElement>('#cf-cancel')!.click());
    assert.equal(patches().length, 0);
    await tap('[data-action=schedule-delete]');
    await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, schedules: { desk: 'personal', list: [list()[1]] } }]);
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', withList((l) => [l[1]]));
    assert.equal(container.querySelector('[data-schedule-editor]'), null);
    assert.deepEqual([...container.querySelectorAll('[data-schedule]')].map((r) => r.getAttribute('data-schedule')), ['reviews']);
  });
});
