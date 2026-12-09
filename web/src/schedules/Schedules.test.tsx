// @vitest-environment happy-dom
// The recorded config: personal's digest (18:00 on weekdays), reviews (every 5 min between 09:00 and 19:00, Asia/Tokyo,
// a check on new lines) and old (one the bridge can't run); the recorded State: personal running, digest's last run
// fine, reviews' check failed.
import { afterEach, beforeEach, describe, it, vi, type MockInstance } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { setAppState } from '../shared/store.ts';
import type { AppState, ConfigSchedule, ScheduleFields } from '../types.ts';
import { Modals } from '../app/Modals.tsx';
import { openSchedules, SchedulesSheet } from './Schedules.tsx';
import { config as recorded, state as recordedState } from '../../test/contract.gen.ts';
import { fire, render } from '../../test/render.ts';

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
const withList = (edit: (l: ConfigSchedule[]) => ConfigSchedule[]) => {
  const c = structuredClone(recorded);
  c.orchestrators[0].schedules = edit(c.orchestrators[0].schedules);
  return c;
};
const twoOk = () => withList((l) => l.slice(0, 2));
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
const radio = (name: string, value: string) => ed<HTMLInputElement>(`[data-field=${name}] input[value=${value}]`);
const pick = (name: string, value: string) => fire(() => radio(name, value).click());
const tap = (sel: string) => fire(() => $(sel).click());
const save = () => tap('[data-action=schedule-save]');
const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> => fire(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
});
const text = (sel: string) => $(sel)?.textContent ?? null;
const escape = () => fire(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
const switchOf = (id: string) => $<HTMLInputElement>(`[data-schedule=${id}] input[type=checkbox]`);
/** Opens personal's sheet and answers its read. */
async function open(config = recorded, state = running(true)): Promise<void> {
  setAppState(state);
  await fire(() => openSchedules('personal'));
  await answer('GET /api/config', config);
}
async function openOne(id: string, config: typeof recorded = recorded, state = running(true)): Promise<void> {
  await open(config, state);
  await tap(`[data-schedule=${id}] [data-action=schedule-open]`);
}
const openReviewsAlone = () => openOne('reviews', withList((l) => [l[1]]));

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
  it('are titled by the Desk’s label', async () => {
    await open();
    assert.equal(text('.settings-sheet-title'), 'Schedules · Personal');
  });

  it('are listed in the file’s order, each with its name, when it runs and its switch', async () => {
    await open();
    assert.deepEqual([...container.querySelectorAll('[data-schedule]')].map((r) => r.getAttribute('data-schedule')), ['digest', 'reviews', 'old']);
    assert.equal(text('[data-schedule=digest] [data-action=schedule-open] p'), 'Evening summary');
    assert.equal(text('[data-schedule=reviews] [data-field=when]'), 'every 5 min · 09:00–19:00 · every day · Asia/Tokyo');
    assert.ok(switchOf('digest').checked);
  });

  it('say what each did last, a failure marked', async () => {
    await open();
    assert.match(text('[data-schedule=digest] [data-field=status]')!, / · woke its Desk: its instruction · /);
    assert.match(text('[data-schedule=reviews] [data-field=status]')!, /^⚠ .* · its check failed: it exited with 1: gh: not logged in$/);
    assert.ok($('[data-schedule=reviews] [data-field=status]').hasAttribute('data-failed'));
  });

  it('say why one the bridge can’t run doesn’t, its switch off until its editor fixes it', async () => {
    await open();
    assert.equal(text('[data-schedule=old] [data-field=status]'), '⚠ at (HH:MM) or every (minutes): one of the two');
    assert.ok(switchOf('old').disabled);
  });

  it('say whose time zone their times are in', async () => {
    await open();
    assert.match(text('#schedules-note')!, /the PC's \(Asia\/Tokyo\)/);
  });

  it('opened again while on show stay one sheet', async () => {
    await open();
    await fire(() => openSchedules('personal'));
    assert.equal(container.querySelectorAll('.schedules-sheet').length, 1);
  });

  it('say so when there are none', async () => {
    await open(withList(() => []));
    assert.match(text('[data-field=none]')!, /^None yet/);
  });

  it('take no more than ten, from a template neither', async () => {
    await open(withList((l) => Array.from({ length: 10 }, (_, i) => ({ ...l[0], id: `s${i}` }))));
    assert.ok($<HTMLButtonElement>('[data-action=schedule-add]').disabled);
    assert.equal(text('[data-action=schedule-add]'), 'At most 10 per Desk');
    assert.ok($<HTMLButtonElement>('[data-action=schedule-from-template]').disabled);
  });

  it('in a file the app can’t edit say why, their switches off', async () => {
    await open({ ...twoOk(), problem: 'config.json is a symbolic link' });
    assert.equal(text('#schedules-note'), 'config.json is a symbolic link');
    assert.ok(switchOf('digest').disabled);
  });
});

describe('a switch', () => {
  const turnOffReviews = async (): Promise<void> => {
    await open(twoOk());
    await fire(() => switchOf('reviews').click());
  };

  it('saves nothing while another schedule is one the bridge can’t run', async () => {
    // sent back as the form reads it, that one would be rewritten (or refused)
    await open();
    await fire(() => switchOf('digest').click());
    assert.equal(patches().length, 0);
    assert.equal(text('[data-field=error]'), '“old” first (fix it in its desk.json, or delete it): at (HH:MM) or every (minutes): one of the two');
    assert.ok(switchOf('digest').checked);
  });

  it('saves the whole list at once over the rev it was read at', async () => {
    await turnOffReviews();
    const want = list().slice(0, 2);
    want[1].enabled = false;
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, schedules: { desk: 'personal', list: want } }]);
  });

  it('holds the other switches while it saves', async () => {
    await turnOffReviews();
    assert.ok(switchOf('digest').disabled);
  });

  it('shows the file as read after its save', async () => {
    await turnOffReviews();
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', withList((l) => [l[0], { ...l[1], enabled: false }]));
    assert.equal(switchOf('reviews').checked, false);
    assert.equal(text('[data-schedule=reviews] [data-field=status]'), 'Off');
    assert.equal(text('[data-field=error]'), null);
  });
});

describe('a schedule’s editor', () => {
  const openReviews = () => openOne('reviews', twoOk());
  const saveReviews = async (): Promise<void> => {
    await openReviews();
    await type(field('label'), 'PRs to review');
    await tap('[data-day=sat]');
    await tap('[data-day=sun]');
    await save();
  };
  const savedReviews = async (): Promise<void> => {
    await saveReviews();
    await answer('PATCH /api/config', saved);
    // the file as the bridge wrote it: a new rev, and its own words
    const after = withList((l) => [l[0], { ...l[1], label: 'PRs to review.', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }]);
    after.rev = 'r2';
    await answer('GET /api/config', after);
  };

  it('is filled from its schedule', async () => {
    await openReviews();
    assert.equal(field('label').value, 'Review requests');
    assert.equal(field('every').value, '5');
    assert.ok(field('window').checked);
    assert.equal(field('from').value, '09:00');
    assert.equal(field('to').value, '19:00');
    assert.equal(container.querySelectorAll('[data-day][aria-pressed=true]').length, 7, 'every day: all seven');
    assert.equal(field('tz').value, 'Asia/Tokyo');
    assert.ok(radio('trigger', 'check').checked);
    assert.equal(field<HTMLTextAreaElement>('command').value, list()[1].command);
    assert.ok(radio('wake-on', 'new_lines').checked);
    assert.match(text('[data-field=last]')!, /its check failed/);
  });

  it('names the example wake-up by its id while it has no name, as the bridge does', async () => {
    await openReviews();
    await type(field('label'), '');
    assert.match(text('[data-field=example]')!, /^\[yoicks\] schedule "reviews" at /);
  });

  it('writes the example wake-up from what is typed', async () => {
    await openReviews();
    await type(field('label'), 'PRs to review');
    assert.match(text('[data-field=example]')!, /^\[yoicks\] schedule "PRs to review" at \d\d:\d\d: its check found 2 new lines\n\[yoicks\] > /);
  });

  it('saves its schedule in its place, the others as they were', async () => {
    await saveReviews();
    const want = list().slice(0, 2);
    want[1] = { ...want[1], label: 'PRs to review', days: ['mon', 'tue', 'wed', 'thu', 'fri'] };
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, schedules: { desk: 'personal', list: want } }]);
  });

  it('takes nothing typed while a save is on its way', async () => {
    await saveReviews();
    assert.ok(ed<HTMLFieldSetElement>('fieldset').disabled);
  });

  it('is filled again from the file once saved, and says so', async () => {
    await savedReviews();
    assert.equal(field('label').value, 'PRs to review.');
    assert.equal(ed<HTMLFieldSetElement>('fieldset').disabled, false);
    assert.equal(text('[data-field=saved]'), 'Saved.');
  });

  it('takes Saved. back once something is typed', async () => {
    await savedReviews();
    await type(field('label'), 'More');
    assert.equal(text('[data-field=saved]'), null);
  });

  it('goes back to the list as saved', async () => {
    await savedReviews();
    await tap('[data-action=schedule-back]');
    assert.equal(text('[data-schedule=reviews] [data-action=schedule-open] p'), 'PRs to review.');
  });

  it('saves next over the file as read after its save', async () => {
    await savedReviews();
    await tap('[data-action=schedule-back]');
    await tap('[data-schedule=reviews] [data-action=schedule-open]');
    await save();
    assert.equal(patches()[1].baseRev, 'r2');
  });

  it('is locked in a file the app can’t edit, but for its way back', async () => {
    await openOne('digest', { ...twoOk(), problem: 'config.json is a symbolic link' });
    assert.ok(ed<HTMLFieldSetElement>('fieldset').disabled);
    assert.equal(ed<HTMLButtonElement>('[data-action=schedule-back]').disabled, false);
    await tap('[data-action=schedule-back]');
    assert.ok($('[data-schedule=reviews]'));
  });

  it('opens the row it is from when two have one id', async () => {
    await open(withList((l) => [l[0], { ...l[0], label: 'Copy', problem: 'id: digest is there twice' }]));
    await tap('[data-schedule=digest]:nth-child(2) [data-action=schedule-open]');
    assert.equal(field('label').value, 'Copy');
    assert.match(text('[data-field=problem]')!, /is there twice/);
  });

  const typeLong = async (label: number, prompt: number): Promise<void> => {
    await open(withList(() => []));
    await tap('[data-action=schedule-add]');
    await type(field('at'), '09:00');
    await type(field('label'), '😀'.repeat(label));
    await type(field<HTMLTextAreaElement>('prompt'), '😀'.repeat(prompt));
    await save();
  };

  it('refuses a name over 40 characters and an instruction over 1000', async () => {
    await typeLong(41, 1001);
    assert.equal(patches().length, 0);
    assert.match(text('[data-schedule-editor]')!, /At most 40 characters/);
    assert.match(text('[data-schedule-editor]')!, /At most 1000 characters/);
  });

  it('counts the name and the instruction in characters, as the bridge does', async () => {
    await typeLong(40, 1000); // twice as many UTF-16 units
    assert.equal(patches().length, 1);
  });
});

describe('a new schedule', () => {
  beforeEach(async () => {
    await open(twoOk());
    await tap('[data-action=schedule-add]');
  });
  const said = () => text('[data-schedule-editor]')!;
  const fill = async (): Promise<void> => {
    await tap('[data-day=mon]');
    await pick('mode', 'every');
    await type(field('every'), '15');
    await fire(() => field('window').click());
    await type(field('from'), '22:00');
    await type(field('to'), '02:00');
    await pick('trigger', 'check');
    await type(field<HTMLTextAreaElement>('command'), '  ls ~/inbox  ');
    await type(field<HTMLTextAreaElement>('prompt'), ' Tell me what came in. ');
    await save();
  };

  it('opens a blank editor titled New schedule, with no Run now', async () => {
    assert.equal(text('.settings-section-title'), 'New schedule');
    assert.equal(field('label').value, '');
    assert.ok(ed('[data-action=schedule-run]') === null);
  });

  it('is not sent without a time or an instruction', async () => {
    await save();
    assert.equal(patches().length, 0);
    assert.match(said(), /A time/);
    assert.match(said(), /What the Desk is to do/);
  });

  it('is not sent every more than 1440 minutes', async () => {
    await pick('mode', 'every');
    await type(field('every'), '1441');
    await save();
    assert.equal(patches().length, 0);
    assert.match(said(), /1 to 1440 minutes/);
  });

  it('is not sent with a window of one time', async () => {
    await pick('mode', 'every');
    await fire(() => field('window').click());
    await type(field('from'), '22:00');
    await type(field('to'), '22:00');
    await save();
    assert.equal(patches().length, 0);
    assert.equal(text('[data-field=between-note]'), 'Two different times');
  });

  it('wakes its Desk every time, its check hidden', async () => {
    assert.ok(field('check').classList.contains('hidden'));
  });

  it('shows the check once picked, counting new lines', async () => {
    await pick('trigger', 'check');
    assert.ok(!field('check').classList.contains('hidden'));
    assert.ok(radio('wake-on', 'new_lines').checked);
  });

  it('is not sent with a check but no command', async () => {
    await pick('trigger', 'check');
    await save();
    assert.equal(patches().length, 0);
    assert.match(said(), /A command to run, or pick Every time/);
  });

  it('is added after the others, trimmed, under a new id', async () => {
    await fill();
    const [p] = patches();
    const added = p.schedules.list.at(-1);
    assert.deepEqual(p.schedules.list.slice(0, 2), list().slice(0, 2));
    assert.match(added.id, /^[0-9a-f]{8}$/);
    assert.deepEqual({ ...added, id: '' }, { id: '', label: '', enabled: true, at: '', every: 15, days: ['tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
      between: ['22:00', '02:00'], tz: '', command: 'ls ~/inbox', wakeOn: 'new_lines', prompt: 'Tell me what came in.' });
  });

  it('shows the bridge’s 400 for it under the field it names, what was typed kept', async () => {
    await fill();
    await answer('PATCH /api/config', fail('invalid_params', 'schedules.list[2].command: a command or script for sh (or one starting with #!), at most 8000 bytes'), 400);
    assert.equal(text('[data-field=command] + .mantine-InputWrapper-error') ?? text('.mantine-Textarea-error'), 'a command or script for sh (or one starting with #!), at most 8000 bytes');
    assert.equal(field<HTMLTextAreaElement>('prompt').value, ' Tell me what came in. ');
  });

  it('shows a 400 that names no field beside Save', async () => {
    await fill();
    await answer('PATCH /api/config', fail('invalid_params', 'x'), 400);
    assert.equal(text('[data-schedule-editor] [data-field=error]'), 'x');
  });

  it('shows a 400 for another schedule beside Save, by that one’s name', async () => {
    await fill();
    await answer('PATCH /api/config', fail('invalid_params', "schedules.list[0].tz: a time zone's name, as Asia/Tokyo (empty: the PC's)"), 400);
    assert.equal(text('[data-schedule-editor] [data-field=error]'), "“Evening summary” (fix or delete it first): a time zone's name, as Asia/Tokyo (empty: the PC's)");
  });
});

describe('Add from template…', () => {
  const [template] = recorded.orchestrators[0].templates;
  const menu = async (config = twoOk()): Promise<void> => {
    await open(config);
    await tap('[data-action=schedule-from-template]');
  };
  const fromTemplate = async (config = twoOk()): Promise<void> => {
    await menu(config);
    await tap('[data-template=todo-watch]');
  };
  const addEvery2 = async (): Promise<void> => {
    await fromTemplate();
    await type(field('every'), '2');
    await save();
  };

  it('lists the templates behind it, each with what it does', async () => {
    await open(twoOk());
    assert.ok($('[data-template]') === null);
    await tap('[data-action=schedule-from-template]');
    assert.match(text('[data-template=todo-watch]')!, /^To-do watch.*merged, closed or no longer ready/);
  });

  it('leaves the sheet on Escape with its menu up', async () => {
    await menu();
    await escape();
    assert.ok($('#screen-schedules'));
  });

  it('opens a new one filled for this Desk', async () => {
    await fromTemplate();
    assert.equal(text('.settings-section-title'), 'New schedule');
    assert.ok(ed('[data-template]') === null);
    assert.equal(field('label').value, 'To-do watch');
    assert.ok(radio('mode', 'every').checked);
    assert.equal(field('every').value, '60');
    assert.match(field<HTMLTextAreaElement>('command').value, /^#!\/bin\/sh\n# yoicks todo-status <desk>.*\n"\$YOICKS_BIN" todo-status personal$/s);
    assert.ok(radio('wake-on', 'new_lines').checked);
    assert.match(field<HTMLTextAreaElement>('prompt').value, /^Each line the check found is an item on your to-do list/);
  });

  it('adds it with what is typed over it', async () => {
    await addEvery2();
    assert.deepEqual(patches()[0].schedules.list, [...list().slice(0, 2), { ...template.fields, every: 2 }]);
  });

  it('makes a schedule as any once added', async () => {
    await addEvery2();
    await answer('PATCH /api/config', saved);
    const after = withList((l) => [...l.slice(0, 2), { ...template.fields, every: 2, problem: '' }]);
    after.rev = 'r2';
    await answer('GET /api/config', after);
    assert.equal(text('.settings-section-title'), 'Schedule');
    assert.equal(field('every').value, '2');
  });

  it('adds one the bridge sends with no id (the Desk has it already) under a new id', async () => {
    const c = twoOk();
    c.orchestrators[0].templates[0].fields.id = '';
    await fromTemplate(c);
    await save();
    assert.match(patches()[0].schedules.list.at(-1).id, /^[0-9a-f]{8}$/);
  });
});

describe('a time', () => {
  beforeEach(openReviewsAlone);

  const typeAt = async (at: string): Promise<void> => {
    await pick('mode', 'at');
    await type(field('at'), at);
    await save();
  };

  it('is typed on a number pad, never picked, with no length limit', async () => {
    assert.ok(container.querySelector('input[type=time]') === null, 'a native picker follows the locale, AM/PM in some');
    assert.equal(field('from').inputMode, 'numeric');
    assert.equal(field('from').maxLength, -1, '"06:00 PM" pasted and cut to "06:00" would save the morning');
  });

  it('that isn’t one is said under its window', async () => {
    await type(field('from'), '24:00');
    await save();
    assert.equal(patches().length, 0);
    assert.equal(text('[data-field=between-note]'), 'Two times as HH:MM, 24-hour (18:00)');
  });

  it('is tidied into HH:MM once left', async () => {
    await type(field('to'), '18');
    await fire(() => field('to').dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    assert.equal(field('to').value, '18:00');
  });

  it('typed without its colon is saved as HH:MM in a window', async () => {
    await type(field('from'), '730');
    await type(field('to'), '18');
    await save();
    assert.deepEqual(patches()[0].schedules.list[0].between, ['07:30', '18:00']);
  });

  it('typed 12-hour is refused', async () => {
    await typeAt('6:00 PM');
    assert.equal(patches().length, 0);
    assert.match(text('[data-schedule-editor]')!, /A time as HH:MM, 24-hour \(18:00\)/);
  });

  it('typed without its colon is saved as HH:MM', async () => {
    await typeAt('1805');
    assert.equal(patches()[0].schedules.list[0].at, '18:05');
  });
});

describe('a pick', () => {
  beforeEach(openReviewsAlone);

  it('of At a time leaves every’s fields out of the save', async () => {
    await pick('mode', 'at');
    await type(field('at'), '07:30');
    await save();
    assert.deepEqual(patches()[0].schedules.list, [{ ...list()[1], at: '07:30', every: 0, between: null }]);
  });

  it('of Every time leaves the check out of the save', async () => {
    await pick('trigger', 'always');
    await save();
    assert.deepEqual(patches()[0].schedules.list, [{ ...list()[1], command: '', wakeOn: '' }]);
  });

  it('of Every time keeps the check’s command as typed, hidden', async () => {
    await pick('trigger', 'always');
    assert.ok(field('check').classList.contains('hidden'));
    await pick('trigger', 'check');
    assert.equal(field<HTMLTextAreaElement>('command').value, list()[1].command);
  });
});

describe('the check’s larger editor (⤢)', () => {
  let back: MockInstance;
  let sheet: { schedulesSheet: unknown };
  const big = () => $<HTMLTextAreaElement>('[data-check-editor] textarea');
  const command = () => field<HTMLTextAreaElement>('command');
  beforeEach(async () => {
    await openReviewsAlone();
    sheet = { schedulesSheet: history.state?.schedulesSheet };
    back = vi.spyOn(history, 'back').mockImplementation(() => {});
    await tap('[data-action=check-expand]');
  });
  afterEach(() => {
    back.mockRestore();
    history.replaceState(null, '');
  });

  it('opens on the check’s command, unwrapped', () => {
    assert.equal(big().value, list()[1].command);
    assert.equal(big().getAttribute('wrap'), 'off');
  });

  it('opens on a history entry of its own, over the sheet’s', () => {
    assert.deepEqual(history.state, { ...sheet, checkEditor: true });
  });

  it('types into the check’s field, unsaved', async () => {
    await type(big(), 'gh pr list');
    assert.equal(command().value, 'gh pr list');
    assert.equal(text('[data-field=run-why]'), 'Save first: it runs as saved');
  });

  it('types four spaces for Tab', async () => {
    await type(big(), 'gh pr list');
    big().setSelectionRange(0, 0);
    await fire(() => big().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
    assert.equal(big().value, '    gh pr list');
    assert.equal(command().value, '    gh pr list');
  });

  it('closes on Done, its entry taken off', async () => {
    await tap('[data-action=check-done]');
    assert.ok($('[data-check-editor]') === null);
    assert.equal(back.mock.calls.length, 1);
  });

  it('closes alone on Escape, the sheet staying on this schedule', async () => {
    await escape();
    assert.ok($('[data-check-editor]') === null);
    assert.ok($('[data-schedule-editor]'));
    assert.equal(back.mock.calls.length, 1);
  });

  it('closes on the phone’s Back off its entry, with no second Back', async () => {
    history.replaceState(sheet, '');
    await fire(() => dispatchEvent(new PopStateEvent('popstate')));
    assert.ok($('[data-check-editor]') === null);
    assert.ok($('[data-schedule-editor]'));
    assert.equal(back.mock.calls.length, 0);
  });

  it('opens again on the check’s field as it is now', async () => {
    await tap('[data-action=check-done]');
    await type(command(), 'typed below');
    history.replaceState(sheet, ''); // as once that Back landed
    await tap('[data-action=check-expand]');
    assert.equal(big().value, 'typed below');
  });

  it('has what was typed in it saved', async () => {
    await type(big(), 'gh pr list');
    await tap('[data-action=check-done]');
    await save();
    assert.equal(patches()[0].schedules.list[0].command, 'gh pr list');
  });
});

describe('a wake_on the bridge refuses (written by hand)', () => {
  const openOdd = () => openOne('reviews', withList((l) => [{ ...l[1], wakeOn: 'lines' as ScheduleFields['wakeOn'], problem: 'wake_on: change or new_lines' }]));
  beforeEach(openOdd);

  it('shows neither as picked', async () => {
    assert.ok(ed('[data-field=wake-on] input:checked') === null);
  });

  it('is replaced by either pick', async () => {
    await pick('wake-on', 'new_lines');
    assert.ok(radio('wake-on', 'new_lines').checked);
    await save();
    assert.equal(patches()[0].schedules.list[0].wakeOn, 'new_lines');
  });
});

describe('Run now', () => {
  const RUN = 'POST /api/orchestrators/personal/schedules/digest/run';
  const run = () => ed<HTMLButtonElement>('[data-action=schedule-run]');
  const runDigest = async (): Promise<void> => {
    await openOne('digest');
    await fire(() => run().click());
  };

  it('is off while its Desk isn’t running', async () => {
    await openOne('digest', recorded, running(false));
    assert.ok(run().disabled);
    assert.equal(text('[data-field=run-why]'), 'Its Desk isn’t running');
  });

  it('is off while what is typed isn’t saved', async () => {
    await openOne('digest');
    assert.equal(run().disabled, false);
    await type(field('label'), 'Typed');
    assert.ok(run().disabled);
    assert.equal(text('[data-field=run-why]'), 'Save first: it runs as saved');
  });

  it('says it is running until it answers', async () => {
    await runDigest();
    assert.equal(run().textContent, 'Running…');
  });

  it('says what its run did, and saves nothing', async () => {
    await runDigest();
    await answer(RUN, { ok: true, result: { at: 1, ok: true, text: 'on its way to its Desk: its instruction' } });
    assert.equal(text('[data-field=run-result]'), 'on its way to its Desk: its instruction');
    assert.equal(patches().length, 0);
  });

  it('says why the bridge refused it', async () => {
    await runDigest();
    await answer(RUN, fail('pending', "its last run's wake-up is on its way to the Desk: try again once it got it"), 409);
    assert.equal(text('[data-field=run-result]'), "⚠ its last run's wake-up is on its way to the Desk: try again once it got it");
  });

  it('says the schedule changed meanwhile when no result comes', async () => {
    // turned off or deleted on another device while its check ran
    await runDigest();
    await answer(RUN, { ok: true, result: null });
    assert.equal(text('[data-field=run-result]'), '⚠ it was turned off, deleted or changed meanwhile');
  });

  it('is off for one the bridge can’t run, which says why', async () => {
    await openOne('old');
    assert.ok(run().disabled);
    assert.match(text('[data-field=problem]')!, /^It doesn’t run: at \(HH:MM\)/);
  });
});

describe('Delete…', () => {
  const del = async (): Promise<void> => {
    await openOne('digest', twoOk());
    await tap('[data-action=schedule-delete]');
  };
  const confirm = (id: string) => fire(() => document.querySelector<HTMLElement>(id)!.click());

  it('asks first', async () => {
    await del();
    assert.match(document.querySelector('#cf-ok')!.closest('.mantine-Modal-content')!.textContent!, /^Delete “Evening summary”\?/);
  });

  it('sends nothing when cancelled', async () => {
    await del();
    await confirm('#cf-cancel');
    assert.equal(patches().length, 0);
  });

  it('saves the list without it', async () => {
    await del();
    await confirm('#cf-ok');
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, schedules: { desk: 'personal', list: [list()[1]] } }]);
  });

  it('shows the list once saved', async () => {
    await del();
    await confirm('#cf-ok');
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', withList((l) => [l[1]]));
    assert.ok(container.querySelector('[data-schedule-editor]') === null);
    assert.deepEqual([...container.querySelectorAll('[data-schedule]')].map((r) => r.getAttribute('data-schedule')), ['reviews']);
  });

  it('takes out the row it was opened from when two have one id', async () => {
    await open(withList((l) => [l[0], { ...l[0], label: 'Copy', problem: 'id: digest is there twice' }]));
    await tap('[data-schedule=digest]:nth-child(2) [data-action=schedule-open]');
    await tap('[data-action=schedule-delete]');
    await confirm('#cf-ok');
    assert.deepEqual(patches()[0].schedules.list, [list()[0]]);
  });
});
