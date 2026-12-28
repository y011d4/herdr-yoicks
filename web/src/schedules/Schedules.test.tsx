// @vitest-environment happy-dom
// The recorded config: personal's digest (18:00 on weekdays), reviews (every 5 min between 09:00 and 19:00, Asia/Tokyo,
// a check on new lines) and old (one the bridge can't run); the recorded State: personal running, digest's last run
// fine, reviews' check failed.

import assert from 'node:assert/strict';
import { afterEach, beforeAll, beforeEach, describe, it, type MockInstance, vi } from 'vitest';
import { config as contract } from '../../test/contract.gen.ts';
import { fire } from '../../test/render.ts';
import {
  $,
  answer,
  configWith,
  confirm,
  container,
  draw,
  escape,
  fail,
  patches,
  saved,
  settingsTests,
  shown,
  stateWith,
  tap,
  text,
  type,
} from '../../test/settings.ts';
import { prefetchScreens } from '../app/lazy.tsx';
import { Modals } from '../app/Modals.tsx';
import { setAppState } from '../shared/store.ts';
import type { AppState, ConfigSchedule, ScheduleFields } from '../types.ts';
import { openSchedules, SchedulesSheet } from './SchedulesSheet.tsx';

settingsTests();

// the recorded file, its schedules as `edit` changes them; reviews' check approved (in the recording it waits for approval:
// 'a check a Desk set' below)
const withList = (edit: (l: ConfigSchedule[]) => ConfigSchedule[], rev = contract.rev) =>
  configWith((c) => {
    c.orchestrators[0].schedules = edit(c.orchestrators[0].schedules.map(({ pending: _, ...s }) => s));
  }, rev);
const recorded = withList((l) => l);
// the recorded file's schedules as the form sends them (without the bridge's problem)
const list = (): ScheduleFields[] => recorded.orchestrators[0].schedules.map(({ problem: _, ...f }) => f);
const twoOk = () => withList((l) => l.slice(0, 2));
const withCopy = () => withList((l) => [l[0], { ...l[0], label: 'Copy', problem: 'id: digest is there twice' }]);
const running = (on: boolean): AppState =>
  stateWith((s) => {
    if (!on) s.orchestrators[0].paneId = null;
  });

const ed = <T extends HTMLElement = HTMLElement>(sel: string) => $<T>(`[data-schedule-editor] ${sel}`);
const field = <T extends HTMLElement = HTMLInputElement>(name: string) => ed(`[data-field=${name}]`) as T;
const radio = (name: string, value: string) => ed<HTMLInputElement>(`[data-field=${name}] input[value=${value}]`);
const pick = (name: string, value: string) => fire(() => radio(name, value).click());
const save = () => tap('[data-action=schedule-save]');
const switchOf = (id: string) => $<HTMLInputElement>(`[data-schedule=${id}] input[type=checkbox]`);
const ids = () => [...container.querySelectorAll('[data-schedule]')].map((r) => r.getAttribute('data-schedule'));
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
const openReviewsAlone = () =>
  openOne(
    'reviews',
    withList((l) => [l[1]]),
  );
/** The copy that shares digest's id, opened from its own row. */
async function openCopy(): Promise<void> {
  await open(withCopy());
  await tap('[data-schedule=digest]:nth-child(2) [data-action=schedule-open]');
}

beforeEach(async () => {
  setAppState(running(true));
  await draw(
    <>
      <SchedulesSheet />
      <Modals />
    </>,
  );
});
afterEach(() => fire(() => container.querySelector<HTMLElement>('#btn-schedules-close')?.click()));

// the lazy screens (app/lazy.tsx) loaded, as the app has them a moment after it starts: drawn at once
beforeAll(() => prefetchScreens());

describe('a Desk’s schedules', () => {
  describe('as the file has them', () => {
    beforeEach(() => open());

    it('are titled by the Desk’s label', () => assert.equal(text('.settings-sheet-title'), 'Schedules · Personal'));
    it('are listed in the file’s order', () => assert.deepEqual(ids(), ['digest', 'reviews', 'old']));
    it('show each one’s name', () =>
      assert.equal(text('[data-schedule=digest] [data-action=schedule-open] p'), 'Evening summary'));
    it('show when each runs', () =>
      assert.equal(
        text('[data-schedule=reviews] [data-field=when]'),
        'every 5 min · 09:00–19:00 · every day · Asia/Tokyo',
      ));
    it('show each one’s switch', () => assert.ok(switchOf('digest').checked));
    it('say what each did last', () =>
      assert.match(text('[data-schedule=digest] [data-field=status]')!, / · woke its Desk: its instruction · /));
    it('say whose time zone their times are in', () =>
      assert.match(text('#schedules-note')!, /the PC's \(Asia\/Tokyo\)/));

    it('mark a failure', () => {
      assert.match(
        text('[data-schedule=reviews] [data-field=status]')!,
        /^⚠ .* · its check failed: it exited with 1: gh: not logged in$/,
      );
      assert.ok($('[data-schedule=reviews] [data-field=status]').hasAttribute('data-failed'));
    });

    it('say why one the bridge can’t run doesn’t, its switch off until its editor fixes it', () => {
      assert.equal(text('[data-schedule=old] [data-field=status]'), '⚠ at (HH:MM) or every (minutes): one of the two');
      assert.ok(switchOf('old').disabled);
    });

    it('opened again while on show stay one sheet', async () => {
      await fire(() => openSchedules('personal'));
      assert.equal(container.querySelectorAll('.schedules-sheet').length, 1);
    });
  });

  it('say so when there are none', async () => {
    await open(withList(() => []));
    assert.match(text('[data-field=none]')!, /^None yet/);
  });

  it('take no more than ten, from a template neither', async () => {
    await open(withList((l) => Array.from({ length: 10 }, (_, i) => ({ ...l[0], id: `s${i}` }))));
    assert.ok(
      $<HTMLButtonElement>('[data-action=schedule-add]').disabled &&
        $<HTMLButtonElement>('[data-action=schedule-from-template]').disabled,
    );
    assert.equal(text('[data-action=schedule-add]'), 'At most 10 per Desk');
  });

  it('in a file the app can’t edit say why, their switches off', async () => {
    await open({ ...twoOk(), problem: 'config.json is a symbolic link' });
    assert.equal(text('#schedules-note'), 'config.json is a symbolic link');
    assert.ok(switchOf('digest').disabled);
  });
});

describe('a switch', () => {
  it('saves nothing while another schedule is one the bridge can’t run', async () => {
    // sent back as the form reads it, that one would be rewritten (or refused)
    await open();
    await fire(() => switchOf('digest').click());
    assert.equal(patches().length, 0);
    assert.equal(
      text('[data-field=error]'),
      '“old” first (fix it in its desk.json, or delete it): at (HH:MM) or every (minutes): one of the two',
    );
    assert.ok(switchOf('digest').checked);
  });

  describe('turned off', () => {
    beforeEach(async () => {
      await open(twoOk());
      await fire(() => switchOf('reviews').click());
    });

    it('saves the whole list at once over the rev it was read at', () => {
      assert.deepEqual(patches(), [
        { baseRev: recorded.rev, schedules: { desk: 'personal', list: [list()[0], { ...list()[1], enabled: false }] } },
      ]);
    });

    it('holds the other switches while it saves', () => assert.ok(switchOf('digest').disabled));

    it('shows the file as read after its save', async () => {
      await saved(withList((l) => [l[0], { ...l[1], enabled: false }]));
      assert.deepEqual(
        [switchOf('reviews').checked, text('[data-schedule=reviews] [data-field=status]'), text('[data-field=error]')],
        [false, 'Off', null],
      );
    });
  });
});

describe('a check a Desk set', () => {
  // reviews' command as the recording has it: set by its Desk, waiting for the user's approval
  const hash = contract.orchestrators[0].schedules[1].pending!;
  const waiting = () => withList((l) => l.slice(0, 2).map((c) => (c.id === 'reviews' ? { ...c, pending: hash } : c)));

  it('is marked on its row', async () => {
    await open(waiting());
    assert.equal(text('[data-schedule=reviews] [data-field=status]'), '⚠ Its check command waits for your approval');
  });

  describe('opened', () => {
    beforeEach(() => openOne('reviews', waiting()));

    it('shows the command in full, as it will run, and doesn’t run it', () => {
      assert.equal(ed('[data-field=pending] pre').textContent, list()[1].command);
      assert.ok(ed<HTMLButtonElement>('[data-action=schedule-run]').disabled);
    });

    it('is approved by its Approve alone, which names that command and that schedule', async () => {
      await tap('[data-action=schedule-approve]');
      assert.deepEqual(patches(), [
        {
          baseRev: recorded.rev,
          schedules: { desk: 'personal', list: list().slice(0, 2), approve: { reviews: hash } },
        },
      ]);
      await saved(twoOk());
      assert.equal(ed('[data-field=pending]'), null);
    });

    it('stays waiting through a save of the schedule, which what is typed needs first', async () => {
      const approve = () => ed<HTMLButtonElement>('[data-action=schedule-approve]');
      assert.ok(!approve().disabled);
      await type(field('label'), 'Reviews');
      assert.deepEqual([approve().disabled, approve().textContent], [true, 'Save first']);
      await save();
      assert.equal(patches()[0].schedules.approve, undefined);
    });
  });
});

describe('a schedule’s editor', () => {
  describe('of reviews', () => {
    beforeEach(() => openOne('reviews', twoOk()));

    it('has its fields', () => {
      assert.deepEqual(
        ['label', 'every', 'from', 'to', 'tz'].map((f) => field(f).value),
        ['Review requests', '5', '09:00', '19:00', 'Asia/Tokyo'],
      );
    });
    it('has its window, its check and new lines picked', () => {
      assert.ok(field('window').checked && radio('trigger', 'check').checked && radio('wake-on', 'new_lines').checked);
    });
    it('has every day pressed', () =>
      assert.equal(container.querySelectorAll('[data-day][aria-pressed=true]').length, 7));
    it('has its check’s command', () => assert.equal(field<HTMLTextAreaElement>('command').value, list()[1].command));
    it('says what it did last', () => assert.match(text('[data-field=last]')!, /its check failed/));

    it.each([
      [
        'names the example wake-up by its id while it has no name, as the bridge does',
        '',
        /^\[yoicks\] schedule "reviews" at /,
      ],
      [
        'writes the example wake-up from what is typed',
        'PRs to review',
        /^\[yoicks\] schedule "PRs to review" at \d\d:\d\d: its check found 2 new lines\n\[yoicks\] > /,
      ],
    ])('%s', async (_, label, example) => {
      await type(field('label'), label);
      assert.match(text('[data-field=example]')!, example);
    });

    describe('saved', () => {
      beforeEach(async () => {
        await type(field('label'), 'PRs to review');
        await tap('[data-day=sat]');
        await tap('[data-day=sun]');
        await save();
      });

      it('saves its schedule in its place, the others as they were', () => {
        const want = [list()[0], { ...list()[1], label: 'PRs to review', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }];
        assert.deepEqual(patches(), [{ baseRev: recorded.rev, schedules: { desk: 'personal', list: want } }]);
      });

      it('takes nothing typed while a save is on its way', () =>
        assert.ok(ed<HTMLFieldSetElement>('fieldset').disabled));

      describe('and read again', () => {
        // the file as the bridge wrote it: a new rev, and its own words
        beforeEach(() =>
          saved(
            withList(
              (l) => [l[0], { ...l[1], label: 'PRs to review.', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }],
              'r2',
            ),
          ),
        );

        it('is filled again from the file, and says so', () => {
          assert.deepEqual(
            [field('label').value, ed<HTMLFieldSetElement>('fieldset').disabled, text('[data-field=saved]')],
            ['PRs to review.', false, 'Saved.'],
          );
        });

        it('takes Saved. back once something is typed', async () => {
          await type(field('label'), 'More');
          assert.equal(text('[data-field=saved]'), null);
        });

        it('goes back to the list as saved', async () => {
          await tap('[data-action=schedule-back]');
          assert.equal(text('[data-schedule=reviews] [data-action=schedule-open] p'), 'PRs to review.');
        });

        it('saves next over the file as read after its save', async () => {
          await tap('[data-action=schedule-back]');
          await tap('[data-schedule=reviews] [data-action=schedule-open]');
          await save();
          assert.equal(patches()[1].baseRev, 'r2');
        });
      });
    });
  });

  it('is locked in a file the app can’t edit, but for its way back', async () => {
    await openOne('digest', { ...twoOk(), problem: 'config.json is a symbolic link' });
    assert.ok(ed<HTMLFieldSetElement>('fieldset').disabled);
    assert.equal(ed<HTMLButtonElement>('[data-action=schedule-back]').disabled, false);
    await tap('[data-action=schedule-back]');
    assert.ok(shown('[data-schedule=reviews]'));
  });

  it('opens the row it is from when two have one id', async () => {
    await openCopy();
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

  it('opens a blank editor titled New schedule, with no Run now', () => {
    assert.deepEqual([text('.settings-section-title'), field('label').value], ['New schedule', '']);
    assert.ok(!shown('[data-schedule-editor] [data-action=schedule-run]'));
  });

  it.each([
    ['without a time or an instruction', async () => {}, [/A time/, /What the Desk is to do/]],
    [
      'every more than 1440 minutes',
      async () => {
        await pick('mode', 'every');
        await type(field('every'), '1441');
      },
      [/1 to 1440 minutes/],
    ],
    ['with a check but no command', () => pick('trigger', 'check'), [/A command to run, or pick Every time/]],
  ])('is not sent %s', async (_, steps, said) => {
    await steps();
    await save();
    assert.equal(patches().length, 0);
    for (const why of said) assert.match(text('[data-schedule-editor]')!, why);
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

  it('wakes its Desk every time, its check hidden', () => assert.ok(field('check').classList.contains('hidden')));

  it('shows the check once picked, counting new lines', async () => {
    await pick('trigger', 'check');
    assert.ok(!field('check').classList.contains('hidden') && radio('wake-on', 'new_lines').checked);
  });

  describe('filled in and saved', () => {
    beforeEach(async () => {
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
    });
    const refused = (message: string) => answer('PATCH /api/config', fail('invalid_params', message), 400);

    it('is added after the others, trimmed, under a new id', () => {
      const [p] = patches();
      const added = p.schedules.list.at(-1);
      assert.deepEqual(p.schedules.list.slice(0, 2), list().slice(0, 2));
      assert.match(added.id, /^[0-9a-f]{8}$/);
      assert.deepEqual(
        { ...added, id: '' },
        {
          id: '',
          label: '',
          enabled: true,
          at: '',
          every: 15,
          days: ['tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
          between: ['22:00', '02:00'],
          tz: '',
          command: 'ls ~/inbox',
          wakeOn: 'new_lines',
          prompt: 'Tell me what came in.',
        },
      );
    });

    it('shows the bridge’s 400 for it under the field it names, what was typed kept', async () => {
      await refused(
        'schedules.list[2].command: a command or script for sh (or one starting with #!), at most 8000 bytes',
      );
      assert.equal(
        text('[data-field=command] + .mantine-InputWrapper-error') ?? text('.mantine-Textarea-error'),
        'a command or script for sh (or one starting with #!), at most 8000 bytes',
      );
      assert.equal(field<HTMLTextAreaElement>('prompt').value, ' Tell me what came in. ');
    });

    it.each([
      ['that names no field', 'x', 'x'],
      [
        'for another schedule, by that one’s name',
        "schedules.list[0].tz: a time zone's name, as Asia/Tokyo (empty: the PC's)",
        "“Evening summary” (fix or delete it first): a time zone's name, as Asia/Tokyo (empty: the PC's)",
      ],
    ])('shows a 400 %s beside Save', async (_, message, said) => {
      await refused(message);
      assert.equal(text('[data-schedule-editor] [data-field=error]'), said);
    });
  });
});

describe('Add from template…', () => {
  const [template] = recorded.orchestrators[0].templates;
  const menu = async (config = twoOk()): Promise<void> => {
    await open(config);
    await tap('[data-action=schedule-from-template]');
  };

  it('lists the templates behind it, each with what it does', async () => {
    await open(twoOk());
    assert.ok(!shown('[data-template]'));
    await tap('[data-action=schedule-from-template]');
    assert.match(text('[data-template=todo-watch]')!, /^To-do watch.*merged, closed or no longer ready/);
  });

  it('leaves the sheet on Escape with its menu up', async () => {
    await menu();
    await escape();
    assert.ok(shown('#screen-schedules'));
  });

  it('adds one the bridge sends with no id (the Desk has it already) under a new id', async () => {
    const c = twoOk();
    c.orchestrators[0].templates[0].fields.id = '';
    await menu(c);
    await tap('[data-template=todo-watch]');
    await save();
    assert.match(patches()[0].schedules.list.at(-1).id, /^[0-9a-f]{8}$/);
  });

  describe('picked', () => {
    beforeEach(async () => {
      await menu();
      await tap('[data-template=todo-watch]');
    });

    it('opens a new one filled for this Desk', () => {
      assert.deepEqual(
        [text('.settings-section-title'), field('label').value, field('every').value],
        ['New schedule', 'To-do watch', '60'],
      );
      assert.ok(
        !shown('[data-schedule-editor] [data-template]') &&
          radio('mode', 'every').checked &&
          radio('wake-on', 'new_lines').checked,
      );
    });
    it('has its check', () => {
      assert.match(
        field<HTMLTextAreaElement>('command').value,
        /^#!\/bin\/sh\n# yoicks todo-status <desk>.*\n"\$YOICKS_BIN" todo-status personal$/s,
      );
    });
    it('has its instruction', () =>
      assert.match(
        field<HTMLTextAreaElement>('prompt').value,
        /^Each line the check found is an item on your to-do list/,
      ));

    describe('saved with what is typed over it', () => {
      beforeEach(async () => {
        await type(field('every'), '2');
        await save();
      });

      it('is added so', () =>
        assert.deepEqual(patches()[0].schedules.list, [...list().slice(0, 2), { ...template.fields, every: 2 }]));

      it('makes a schedule as any', async () => {
        await saved(withList((l) => [...l.slice(0, 2), { ...template.fields, every: 2, problem: '' }], 'r2'));
        assert.deepEqual([text('.settings-section-title'), field('every').value], ['Schedule', '2']);
      });
    });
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
    assert.ok(!shown('input[type=time]'), 'a native picker follows the locale, AM/PM in some');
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

  it.each([
    [
      'of At a time leaves every’s fields out of the save',
      async () => {
        await pick('mode', 'at');
        await type(field('at'), '07:30');
      },
      { at: '07:30', every: 0, between: null },
    ],
    ['of Every time leaves the check out of the save', () => pick('trigger', 'always'), { command: '', wakeOn: '' }],
  ])('%s', async (_, steps, changed) => {
    await steps();
    await save();
    assert.deepEqual(patches()[0].schedules.list, [{ ...list()[1], ...changed }]);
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

  it('opens on the check’s command, unwrapped', () =>
    assert.deepEqual([big().value, big().getAttribute('wrap')], [list()[1].command, 'off']));
  it('opens on a history entry of its own, over the sheet’s', () =>
    assert.deepEqual(history.state, { ...sheet, checkEditor: true }));

  it('types into the check’s field, unsaved', async () => {
    await type(big(), 'gh pr list');
    assert.deepEqual([command().value, text('[data-field=run-why]')], ['gh pr list', 'Save first: it runs as saved']);
  });

  it('types four spaces for Tab', async () => {
    await type(big(), 'gh pr list');
    big().setSelectionRange(0, 0);
    await fire(() =>
      big().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })),
    );
    assert.deepEqual([big().value, command().value], ['    gh pr list', '    gh pr list']);
  });

  it.each([
    ['closes on Done, its entry taken off', () => tap('[data-action=check-done]'), 1],
    ['closes alone on Escape, the sheet staying on this schedule', escape, 1],
    [
      'closes on the phone’s Back off its entry, with no second Back',
      () => {
        history.replaceState(sheet, '');
        return fire(() => dispatchEvent(new PopStateEvent('popstate')));
      },
      0,
    ],
  ])('%s', async (_, close, backs) => {
    await close();
    assert.ok(!shown('[data-check-editor]') && shown('[data-schedule-editor]'));
    assert.equal(back.mock.calls.length, backs);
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
  beforeEach(() =>
    openOne(
      'reviews',
      withList((l) => [
        { ...l[1], wakeOn: 'lines' as ScheduleFields['wakeOn'], problem: 'wake_on: change or new_lines' },
      ]),
    ),
  );

  it('shows neither as picked', () => assert.ok(!shown('[data-schedule-editor] [data-field=wake-on] input:checked')));

  it('is replaced by either pick', async () => {
    await pick('wake-on', 'new_lines');
    assert.ok(radio('wake-on', 'new_lines').checked);
    await save();
    assert.equal(patches()[0].schedules.list[0].wakeOn, 'new_lines');
  });
});

describe('Run now', () => {
  const run = () => ed<HTMLButtonElement>('[data-action=schedule-run]');

  // on while saved: 'says it is running until it answers' clicks it
  it.each([
    ['while its Desk isn’t running', 'digest', false, false, '[data-field=run-why]', /^Its Desk isn’t running$/],
    ['while what is typed isn’t saved', 'digest', true, true, '[data-field=run-why]', /^Save first: it runs as saved$/],
    [
      'for one the bridge can’t run, which says why',
      'old',
      true,
      false,
      '[data-field=problem]',
      /^It doesn’t run: at \(HH:MM\)/,
    ],
  ])('is off %s', async (_, id, on, typed, why, said) => {
    await openOne(id, recorded, running(on));
    if (typed) await type(field('label'), 'Typed');
    assert.ok(run().disabled);
    assert.match(text(why)!, said);
  });

  describe('clicked', () => {
    beforeEach(async () => {
      await openOne('digest');
      await fire(() => run().click());
    });

    it('says it is running until it answers', () => assert.equal(run().textContent, 'Running…'));

    it.each([
      [
        'says what its run did, and saves nothing',
        { ok: true, result: { at: 1, ok: true, text: 'on its way to its Desk: its instruction' } },
        200,
        'on its way to its Desk: its instruction',
      ],
      [
        'says why the bridge refused it',
        fail('pending', "its last run's wake-up is on its way to the Desk: try again once it got it"),
        409,
        "⚠ its last run's wake-up is on its way to the Desk: try again once it got it",
      ],
      // turned off or deleted on another device while its check ran
      [
        'says the schedule changed meanwhile when no result comes',
        { ok: true, result: null },
        200,
        '⚠ it was turned off, deleted or changed meanwhile',
      ],
    ])('%s', async (_, body, status, said) => {
      await answer('POST /api/orchestrators/personal/schedules/digest/run', body, status);
      assert.deepEqual([text('[data-field=run-result]'), patches().length], [said, 0]);
    });
  });
});

describe('Delete…', () => {
  describe('asked for', () => {
    beforeEach(async () => {
      await openOne('digest', twoOk());
      await tap('[data-action=schedule-delete]');
    });

    it('asks first', () =>
      assert.match(
        document.querySelector('#cf-ok')!.closest('.mantine-Modal-content')!.textContent!,
        /^Delete “Evening summary”\?/,
      ));

    it.each([
      ['sends nothing when cancelled', '#cf-cancel', []],
      [
        'saves the list without it',
        '#cf-ok',
        [{ baseRev: recorded.rev, schedules: { desk: 'personal', list: [list()[1]] } }],
      ],
    ])('%s', async (_, button, want) => {
      await confirm(button);
      assert.deepEqual(patches(), want);
    });

    it('shows the list once saved', async () => {
      await confirm('#cf-ok');
      await saved(withList((l) => [l[1]], 'r2'));
      assert.ok(!shown('[data-schedule-editor]'));
      assert.deepEqual(ids(), ['reviews']);
    });
  });

  it('takes out the row it was opened from when two have one id', async () => {
    await openCopy();
    await tap('[data-action=schedule-delete]');
    await confirm('#cf-ok');
    assert.deepEqual(patches()[0].schedules.list, [list()[0]]);
  });
});
