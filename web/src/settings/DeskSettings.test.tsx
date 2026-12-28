// @vitest-environment happy-dom
// Settings' Desks: a Desk's rules and schedules rows, then its entry (DeskSettings.tsx), and the form for one more Desk.
// The recorded config: personal (label Personal, the default account) and work (its two directories, another env
// variable, an account directory that isn't there).

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, it, vi } from 'vitest';
import { config as recorded } from '../../test/contract.gen.ts';
import { fire } from '../../test/render.ts';
import {
  $,
  answer,
  confirm,
  conflict,
  container,
  down,
  draw,
  escape,
  fail,
  hashSettled,
  patches,
  pending,
  reply,
  reqs,
  saved,
  savedAt,
  settingsTests,
  shown,
  stateWith,
  tap,
  text,
  type,
} from '../../test/settings.ts';
import { prefetchScreens } from '../app/lazy.tsx';
import { Modals } from '../app/Modals.tsx';
import { addDesk, NEW_DESK, openSettings } from '../app/nav.ts';
import { SchedulesSheet } from '../schedules/SchedulesSheet.tsx';
import { getToasts } from '../shared/notify.ts';
import { STORAGE_DESK, setAppState } from '../shared/store.ts';
import type { AppState } from '../types.ts';
import { RulesSheet } from './RulesSheet.tsx';
import { Settings } from './Settings.tsx';
import { SettingsSheet } from './SettingsSheet.tsx';

settingsTests();

const withStale = (keys: string[], edit: (s: AppState) => void = () => {}): AppState =>
  stateWith((s) => {
    s.configStale = keys;
    s.orchestrators[0].paneId = null; // none running, unless the test says
    edit(s);
  });
/** The recorded file with work's entry changed. */
const withWork = (rev: string, change: Partial<(typeof recorded.orchestrators)[number]>) => ({
  ...recorded,
  rev,
  orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, ...change } : o)),
});
// the recorded file's Desks, as the form sends them (a label that is the name's stand-in is none)
const personal = { name: 'personal', label: 'Personal', claudeConfigDir: '', codexHome: '', color: '' };
const work = {
  name: 'work',
  label: '',
  claudeConfigDir: '~/.config/claude/work',
  codexHome: '~/.config/codex/work',
  color: '',
};

const field = (name: string) => $<HTMLInputElement>(`[data-desk-editor] [data-field=${name}]`);
const act1 = (action: string) => tap(`[data-desk-editor] [data-action=${action}]`);
const button = (action: string) => $<HTMLButtonElement>(`[data-desk-editor] [data-action=${action}]`);
const envVars = () => [...container.querySelectorAll<HTMLElement>('[data-env-var]')];
/** The Desk Settings shows ('+': the form for one more), as its chips mark it. */
const title = () => text('[data-settings-desk][aria-current]');
const formTitle = () =>
  $('[data-desk-editor]').closest('.settings-section')!.querySelector('.settings-section-title')!.textContent;
/** The Desk whose form shows ('': the form for one more). */
const editing = () => $('[data-desk-editor]').dataset.deskEditor;
/** Settings (in its sheet with `sheet`) opened on `name` (null: as ⚙ opens it, on the Desk on screen; NEW_DESK: the form
 *  for one more Desk), its read answered with `config` unless that is null. */
async function open(
  name: string | null,
  state = withStale([]),
  config: typeof recorded | null = recorded,
  sheet = false,
): Promise<void> {
  setAppState(state);
  if (name === NEW_DESK) addDesk();
  else openSettings(name);
  const settings = <Settings onSignedOut={() => {}} />;
  await draw(
    <>
      {sheet ? <SettingsSheet open>{settings}</SettingsSheet> : settings}
      <RulesSheet />
      <SchedulesSheet />
      <Modals />
    </>,
  );
  if (config) await answer('GET /api/config', config);
}

beforeEach(() => setAppState(withStale([])));
afterEach(() => openSettings(null)); // ⚙'s: on the Desk on screen

// the lazy screens (app/lazy.tsx) loaded, as the app has them a moment after it starts: drawn at once
beforeAll(() => prefetchScreens());

describe('work’s settings', () => {
  beforeEach(() => open('work'));

  it('are titled by its name, which stays', () => {
    assert.deepEqual(
      [title(), formTitle(), field('fixed-name').textContent],
      ['work', 'Label, account and environment', 'Name work: its directory and its address in the app'],
    );
    assert.ok(field('name') === null);
  });

  it('have its fields from the file, no other Desk’s', () => {
    assert.equal(container.querySelectorAll('[data-desk-editor]').length, 1);
    assert.deepEqual(
      ['label', 'claude', 'codex'].map((f) => field(f).value),
      ['', '~/.config/claude/work', '~/.config/codex/work'],
    );
  });

  it('say its place among the Desks, moving it only earlier', () => {
    assert.deepEqual(
      [field('place').textContent, button('desk-up').disabled, button('desk-down').disabled],
      ['2 of 2 in the list of Desks', false, true],
    );
  });

  it('list its env’s other variables by name alone', () =>
    assert.deepEqual(
      envVars().map((e) => e.textContent),
      ['GH_HOST••••ReplaceTake out'],
    ));
  it('say what is wrong with the Desk', () =>
    assert.equal(text('[data-field=problem]'), "its CLAUDE_CONFIG_DIR isn't a directory (yet)"));
  it('say the bridge reads its Desks when it starts', () =>
    assert.match(text('#desk-settings-note')!, /The bridge reads its Desks when it starts/));
});

describe('personal’s settings', () => {
  beforeEach(() => open('personal'));

  it('are titled by its label', () => assert.equal(title(), 'Personal'));
  it('have its repositories one per line', () =>
    assert.equal(field('repos').value, '/home/me/src/app\n/home/me/src/site'));
  it('offer to add a variable where its env has none', () => assert.ok(envVars().length === 0 && button('env-add')));

  it('have its fields from the file, no other Desk’s', () => {
    assert.equal(container.querySelectorAll('[data-desk-editor]').length, 1);
    assert.deepEqual(
      ['label', 'claude', 'codex'].map((f) => field(f).value),
      ['Personal', '', ''],
    );
  });

  it('say its place among the Desks, moving it only later', () => {
    assert.deepEqual(
      [field('place').textContent, button('desk-up').disabled, button('desk-down').disabled],
      ['1 of 2 in the list of Desks', true, false],
    );
  });
});

describe('a Desk’s settings', () => {
  it('lock a file the app can’t edit, and say why', async () => {
    await open('work', withStale([]), {
      ...recorded,
      problem: "config.json isn't a regular file (a symlink?): edit it where it lives",
    });
    assert.ok(button('desk-save').disabled && button('desk-up').disabled && button('desk-remove').disabled);
    assert.match(text('#desk-settings-note')!, /isn't a regular file/);
  });

  it('say a failed read in place of the form', async () => {
    await open('work', withStale([]), null);
    await answer('GET /api/config', fail('error', 'boom'), 500);
    assert.deepEqual([text('#desk-settings-note'), shown('[data-desk-editor]')], ['boom', false]);
  });
});

describe('its env’s other variables', () => {
  const envRow = (name: string, action: string) => tap(`[data-env-var="${name}"] [data-action=${action}]`);
  const value = () => field('env-value');
  const eye = () => $<HTMLButtonElement>('[data-env-editor] [aria-label="Toggle password visibility"]');
  const pressEye = () =>
    fire(() => eye().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))); // Mantine toggles on the press
  const setHost = async (): Promise<void> => {
    await open('work');
    await type(field('label'), 'Typed');
    await envRow('GH_HOST', 'env-replace');
    await type(value(), ' github.example.com ');
    await act1('env-set');
  };
  const addVar = async (name: string, val: string): Promise<void> => {
    await open('work');
    await act1('env-add');
    await type(field('env-name'), name);
    await type(value(), val);
    await act1('env-set');
  };

  describe('replaced', () => {
    beforeEach(async () => {
      await open('work');
      await envRow('GH_HOST', 'env-replace');
    });

    it('are in a field for the new value alone', () => {
      assert.equal($('[data-env-editor]').dataset.envEditor, 'GH_HOST');
      assert.ok(
        !field('env-name') && value().value === '',
        'its old value is not there to edit: the bridge never sent it',
      );
    });

    it('take a value hidden as it is typed, a new password no saved one fills', () => {
      // a browser fills in no saved password (the token, say) on new-password, which off doesn't stop on a password field
      assert.ok(value().type === 'password' && value().autocomplete === 'new-password');
    });

    it('take a value whose eye, reached from the keyboard, shows it and hides it again', async () => {
      assert.ok(eye().tabIndex !== -1, 'as the token screen’s');
      await pressEye();
      assert.ok(value().type === 'text', 'shown');
      await pressEye();
      assert.ok(value().type === 'password', 'hidden again');
    });

    it('are not set to nothing', async () => {
      await act1('env-set');
      assert.match(text('[data-env-editor]')!, /A value/);
      assert.equal(patches().length, 0);
    });

    it('send nothing on Cancel', async () => {
      await type(value(), 'x');
      await act1('env-cancel');
      assert.ok(!shown('[data-env-editor]') && patches().length === 0);
    });
  });

  it.each([
    ['are set anew with the fields as typed', setHost, { label: 'Typed', env: { GH_HOST: 'github.example.com' } }],
    ['are added by name and value', () => addVar('ANTHROPIC_API_KEY', 'sk'), { env: { ANTHROPIC_API_KEY: 'sk' } }],
  ])('%s', async (_, steps, change) => {
    await steps();
    assert.deepEqual(patches(), [
      { baseRev: recorded.rev, orchestrators: [personal, { ...work, repos: [], autoCompact: 0, ...change }] },
    ]);
  });

  it('leave their value nowhere once saved', async () => {
    await setHost();
    await saved(withWork('r2', { label: 'Typed' }));
    assert.ok(!shown('[data-env-editor]') && !document.body.innerHTML.includes('github.example.com'));
    assert.equal(field('label').value, 'Typed');
  });

  describe('left with a value typed', () => {
    const typed = 'made-up-value';
    const replacing = async (name: string): Promise<void> => {
      await envRow(name, 'env-replace');
      assert.deepEqual([$('[data-env-editor]').dataset.envEditor, value().value, value().type], [name, '', 'password']);
    };
    beforeEach(() => open('work', withStale([]), withWork(recorded.rev, { otherEnv: ['GH_HOST', 'GH_PAGER'] })));

    it.each([
      ['a replaced one', () => envRow('GH_HOST', 'env-replace')],
      ['one being added', () => act1('env-add')],
    ])('take nothing of %s’s for another', async (_, first) => {
      await first();
      await type(value(), typed);
      await pressEye();
      await replacing('GH_PAGER');
      await act1('env-set');
      assert.equal(patches().length, 0);
    });

    it('take nothing of one’s the bridge refused, kept there to change, for another', async () => {
      await replacing('GH_HOST');
      await type(value(), typed);
      await act1('env-set');
      await answer('PATCH /api/config', fail('invalid_params', 'refused'), 400);
      assert.equal(value().value, typed);
      await replacing('GH_PAGER');
    });

    it.each<[string, () => Promise<void>]>([
      ['Cancel', () => act1('env-cancel')],
      ['another Desk', () => tap('[data-settings-desk=personal]')],
      ['General', () => tap('[data-part=general]')],
    ])('start empty again after %s, nothing kept', async (_, leave) => {
      await replacing('GH_HOST');
      await type(value(), typed);
      await leave();
      assert.ok(!shown('[data-env-editor]'));
      assert.ok(!JSON.stringify([location.href, { ...localStorage }, { ...sessionStorage }]).includes(typed));
      await tap('[data-part=desks]');
      await tap('[data-settings-desk=work]');
      for (const _ of pending()) await answer('GET /api/config', recorded);
      await replacing('GH_HOST');
    });
  });

  it('take no more of a value on its way, which its eye still hides', async () => {
    await setHost();
    await pressEye();
    assert.deepEqual([value().readOnly, value().type], [true, 'text']);
    await pressEye();
    assert.equal(value().type, 'password');
  });

  it('leave their value nowhere once saved as it was, the file’s rev the same', async () => {
    await open('work');
    await envRow('GH_HOST', 'env-replace');
    await type(value(), 'github.example.com');
    await act1('env-set');
    await saved(recorded);
    assert.ok(!shown('[data-env-editor]'));
  });

  describe('taken out', () => {
    beforeEach(async () => {
      await open('work');
      await envRow('GH_HOST', 'env-remove');
    });

    it('are asked about first, as the app can’t bring one back', () => {
      assert.match(
        document.body.textContent!,
        /Take GH_HOST out of work’s env\?Its value can’t be shown here, so the app can’t bring it back/,
      );
    });

    it('send nothing when that is cancelled', async () => {
      await confirm('#cf-cancel');
      assert.equal(patches().length, 0);
    });

    it('are sent by name with no value', async () => {
      await confirm('#cf-ok');
      assert.deepEqual(patches(), [
        {
          baseRev: recorded.rev,
          orchestrators: [personal, { ...work, repos: [], autoCompact: 0, env: { GH_HOST: null } }],
        },
      ]);
      await saved(withWork('r2', { otherEnv: [] }));
      assert.equal(envVars().length, 0);
    });
  });

  it.each([
    ['', 'v', /Letters, digits and _/],
    ['1ST', 'v', /Letters, digits and _/],
    ['A-B', 'v', /Letters, digits and _/],
    ['GH_HOST', 'v', /It is there: replace its value/],
    ['GH_PAGER', '', /A value/],
  ])('are not added as %s=%s', async (name, val, why) => {
    await addVar(name, val);
    assert.match(text('[data-env-editor=""]')!, why);
    assert.equal(patches().length, 0);
  });

  it('show the bridge’s refusal under the one added, kept to change', async () => {
    await addVar('ANTHROPIC_API_KEY', 'sk');
    const refusal =
      'orchestrators[1].env: ANTHROPIC_API_KEY: a headless orchestrator never runs with billing or auth variables';
    await answer('PATCH /api/config', fail('invalid_params', refusal), 400);
    assert.deepEqual([field('env-error').textContent, field('env-name').value], [refusal, 'ANTHROPIC_API_KEY']);
  });

  it('list one added once saved, its value nowhere', async () => {
    await addVar('GH_ENTERPRISE_TOKEN', 'ghe_s3cret');
    await saved(withWork('r2', { otherEnv: ['GH_ENTERPRISE_TOKEN', 'GH_HOST'] }));
    assert.deepEqual(
      envVars().map((e) => e.dataset.envVar),
      ['GH_ENTERPRISE_TOKEN', 'GH_HOST'],
    );
    assert.ok(!document.body.innerHTML.includes('ghe_s3cret') && !shown('[data-env-editor]'));
  });
});

describe('Settings opened from the repository picker’s Edit…', () => {
  /** Settings as the picker's Edit… opens it, on work's Repositories; its read answered unless `read` is false. */
  const openAsked = async (read = true): Promise<void> => {
    openSettings('work', 'repos');
    await draw(
      <>
        <Settings onSignedOut={() => {}} />
        <Modals />
      </>,
    );
    if (read) await answer('GET /api/config', recorded);
  };
  const focused = () => document.activeElement === field('repos');

  it('focuses that Desk’s Repositories', async () => {
    await openAsked();
    assert.deepEqual([editing(), focused()], ['work', true]);
  });

  it('asks it once: a later open focuses nothing there', async () => {
    await openAsked();
    await open('work');
    assert.ok(!focused());
  });

  it('drops the ask when + is picked before the read lands', async () => {
    await openAsked(false);
    await tap('[data-settings-desk="+"]');
    await answer('GET /api/config', recorded); // the first form's read
    await answer('GET /api/config', recorded); // the form for one more's
    assert.equal(editing(), '');
    await tap('[data-settings-desk="work"]');
    await answer('GET /api/config', recorded);
    assert.deepEqual([editing(), focused()], ['work', false]);
  });

  it('drops the ask when General is shown before the read lands', async () => {
    await openAsked(false);
    await tap('[data-part=general]');
    await tap('[data-part=desks]');
    for (const _ of pending().filter((r) => r.url === '/api/config')) await answer('GET /api/config', recorded);
    assert.deepEqual([editing(), focused()], ['work', false]);
  });
});

describe('a Desk’s Save', () => {
  /** `name`'s form saved with `typed` in its fields. */
  const saveTyped = async (name: string, typed: Record<string, string>): Promise<void> => {
    await open(name);
    for (const [f, value] of Object.entries(typed)) await type(field(f), value);
    await act1('desk-save');
  };
  const saveWork = () => saveTyped('work', { label: ' Work ', claude: '', codex: '/srv/codex' });

  it.each([
    ['directory', 'work', { claude: 'relative/dir' }, /A path starting with \/ or ~\//],
    [
      'repository line',
      'personal',
      { repos: '/home/me/src/app\n\n  ~/src/new  \nsrc/rel' },
      /Each line a path starting with \/ or ~\//,
    ],
  ])('sends no %s that is no path', async (_, name, typed, why) => {
    await saveTyped(name, typed);
    assert.equal(patches().length, 0);
    assert.match(text('[data-desk-editor]')!, why);
  });

  it.each([
    [
      'sends every Desk, that one changed and trimmed',
      'work',
      { label: ' Work ', claude: '', codex: '/srv/codex' },
      [
        personal,
        {
          name: 'work',
          label: 'Work',
          claudeConfigDir: '',
          codexHome: '/srv/codex',
          color: '',
          repos: [],
          autoCompact: 0,
        },
      ],
    ],
    [
      'sends the repositories one per line, trimmed, blank lines dropped',
      'personal',
      { repos: '/home/me/src/app\n\n  ~/src/new  ' },
      [{ ...personal, repos: ['/home/me/src/app', '~/src/new'], autoCompact: 150_000 }, work],
    ],
  ])('%s', async (_, name, typed, orchestrators) => {
    await saveTyped(name, typed);
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators }]);
  });

  it('shows its early compaction as the file has it: on at its tokens, or off', async () => {
    await open('personal');
    assert.deepEqual([field('auto-compact').checked, field('auto-compact-at').value], [true, '150000']);
    await open('work'); // (its auto_compact 0)
    assert.deepEqual([field('auto-compact').checked, field('auto-compact-at').value], [false, '150000']);
  });

  it.each([
    ['at the tokens typed', { 'auto-compact-at': '80000' }, false, 80_000],
    ['off: 0, whatever is typed', { 'auto-compact-at': '1000' }, true, 0],
  ])('sends its early compaction %s', async (_, typed, toggle, autoCompact) => {
    await open('personal');
    for (const [f, value] of Object.entries(typed)) await type(field(f), value);
    if (toggle) await tap('[data-desk-editor] [data-field=auto-compact]');
    await act1('desk-save');
    assert.deepEqual(patches()[0].orchestrators![0], {
      ...personal,
      repos: ['/home/me/src/app', '/home/me/src/site'],
      autoCompact,
    });
  });

  it.each([
    ['under its least', '1000'],
    ['none, while on', ''],
  ])('sends no early compaction %s', async (_, typed) => {
    await saveTyped('personal', { 'auto-compact-at': typed });
    assert.equal(patches().length, 0);
    assert.match(text('[data-desk-editor]')!, /A whole number of tokens, at least 50000/);
  });

  const swatches = () => [
    ...container.querySelectorAll<HTMLInputElement>('[data-desk-editor] [data-field=color] input[type=radio]'),
  ];
  it('offers its color among none and the eight, the file’s picked', async () => {
    await open('work', withStale([]), withWork('r1', { color: 'cyan' }));
    assert.deepEqual(
      swatches().map((s) => [s.getAttribute('aria-label'), s.checked]),
      [
        ['none', false],
        ...['red', 'orange', 'lime', 'green', 'cyan', 'blue', 'violet', 'pink'].map((c) => [c, c === 'cyan']),
      ],
    );
    await open('personal');
    assert.deepEqual(
      swatches()
        .filter((s) => s.checked)
        .map((s) => s.value),
      [''],
    );
  });

  it.each([
    ['picked', 'blue'],
    ['none, taking it out', ''],
  ])('sends its color %s', async (_, color) => {
    await open('work', withStale([]), withWork('r1', { color: 'cyan' }));
    await tap(`[data-desk-editor] [data-field=color] input[value="${color}"]`);
    await act1('desk-save');
    assert.deepEqual(patches()[0].orchestrators![1], { ...work, repos: [], autoCompact: 0, color });
  });

  it('shows what the bridge refuses, what was typed kept', async () => {
    await saveWork();
    await answer(
      'PATCH /api/config',
      fail('invalid_params', 'orchestrators[1].label: at most 40 characters, on one line'),
      400,
    );
    assert.deepEqual(
      [field('error').textContent, field('label').value],
      ['orchestrators[1].label: at most 40 characters, on one line', ' Work '],
    );
  });

  it('is held until the file is read again, nothing typed meanwhile', async () => {
    const held = () => [
      button('desk-save').disabled,
      ...[...container.querySelectorAll<HTMLInputElement>('[data-desk-editor] :is(input, textarea)')].map(
        (i) => i.disabled || i.readOnly,
      ),
    ];
    await saveWork();
    await answer('PATCH /api/config', savedAt());
    assert.ok(held().every((h) => h));
    await answer('GET /api/config', withWork('r2', {}));
    assert.ok(!held().some((h) => h));
  });

  describe('once saved', () => {
    beforeEach(async () => {
      await saveWork();
      await saved(withWork('r2', { label: 'Work', claudeConfigDir: '', codexHome: '/srv/codex' }));
    });

    it('fills the fields again from the file, and says so', () => {
      assert.deepEqual(
        ['label', 'claude', 'codex'].map((f) => field(f).value),
        ['Work', '', '/srv/codex'],
      );
      assert.deepEqual([field('saved').textContent, button('desk-save').disabled], ['Saved.', false]);
    });

    it('takes Saved. back once something is typed', async () => {
      await type(field('label'), 'Work 2');
      assert.ok(!shown('[data-field=saved]'));
    });

    it('goes next over the file as saved', async () => {
      await act1('desk-save');
      assert.equal(patches()[1].baseRev, 'r2');
    });
  });

  it.each([
    ['desk-up', recorded.orchestrators, [{ ...work, label: 'First', repos: [], autoCompact: 0 }, personal]],
    [
      'desk-down',
      [recorded.orchestrators[1], recorded.orchestrators[0]],
      [personal, { ...work, label: 'First', repos: [], autoCompact: 0 }],
    ],
  ])('is made by %s, with what is typed, at the Desk’s new place', async (action, file, want) => {
    await open('work', withStale([]), { ...recorded, orchestrators: [...file] });
    await type(field('label'), 'First');
    await act1(action);
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: want }]);
  });
});

describe('a file read in under a Desk’s form', () => {
  const theirs = withWork('r9', { codexHome: '~/elsewhere' });
  beforeEach(async () => {
    await open('work');
    await type(field('label'), 'Mine');
    // edited at the PC meanwhile: the bridge's look finds it, the State says so, the sheet reads the file again
    await fire(() => setAppState(withStale(['orchestrators'])));
    await answer('GET /api/config', theirs);
  });

  it('leaves what is typed, under the banner', () => {
    assert.equal(field('label').value, 'Mine');
    assert.match(text('#config-stale')!, /^config\.json changed: the Desks\./);
  });

  it('leaves the next save over the rev the fields came from', async () => {
    await act1('desk-save');
    assert.equal(patches()[0].baseRev, recorded.rev);
  });

  it('is shown as it is after the save’s conflict, to save over', async () => {
    await act1('desk-save');
    await answer('PATCH /api/config', conflict, 409);
    assert.deepEqual(
      getToasts().map((t) => t.title),
      ['config.json changed on the PC'],
    );
    await answer('GET /api/config', theirs);
    assert.deepEqual(
      ['label', 'codex'].map((f) => field(f).value),
      ['', '~/elsewhere'],
    );
    assert.ok(!shown('[data-field=saved]'));
    await act1('desk-save');
    assert.equal(patches()[1].baseRev, 'r9');
  });
});

describe('a Desk’s save whose own read failed', () => {
  const savedW = withWork('r2', { label: 'W' });
  beforeEach(async () => {
    await open('work');
    await type(field('label'), 'W');
    await act1('desk-save');
    await answer('PATCH /api/config', savedAt());
  });

  it('goes on from a newer read that landed first', async () => {
    await fire(() => setAppState(withStale(['orchestrators']))); // the State moves on while the save's read is out
    const [own, newer] = pending();
    assert.ok(own && newer, 'two reads out');
    await reply(newer, savedW);
    assert.ok(field('label').readOnly, 'its own may still fill the fields');
    await reply(own, down, 502);
    assert.ok(!button('desk-save').disabled && field('saved'), 'saved, and free');
    await act1('desk-save');
    assert.equal(patches()[1].baseRev, 'r2');
  });

  describe('failing', () => {
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await answer('GET /api/config', down, 502);
    });

    it('holds the form until the file as saved is read', () => {
      assert.equal(field('label').value, 'W');
      assert.ok(button('desk-save').disabled && button('desk-up').disabled && button('desk-remove').disabled);
    });

    describe('then landing', () => {
      beforeEach(async () => {
        await act(async () => {
          vi.advanceTimersByTime(1500);
        });
        await answer('GET /api/config', savedW);
        vi.useRealTimers();
      });

      it('fills the fields with the file as it lands, nothing toasted', () => {
        assert.deepEqual([button('desk-save').disabled, field('label').value, getToasts()], [false, 'W', []]);
      });

      it('goes next over the file that landed', async () => {
        await act1('desk-save');
        assert.equal(patches()[1].baseRev, 'r2');
      });
    });
  });
});

describe('a Desk’s Take out…', () => {
  const one = { ...recorded, rev: 'r2', orchestrators: [recorded.orchestrators[0]] };

  it.each([
    [
      'a running Desk',
      withStale([], (s) => {
        s.orchestrators[0].paneId = 'hl:personal';
      }),
      recorded,
      'Stop it to take it out',
    ],
    ['the only Desk', withStale([]), one, 'Take out…'],
  ])('is off for %s', async (_, state, config, label) => {
    await open('personal', state, config);
    assert.deepEqual([button('desk-remove').disabled, button('desk-remove').textContent], [true, label]);
  });

  describe('asked for', () => {
    beforeEach(async () => {
      await open('work');
      await act1('desk-remove');
    });

    it('says first where the Desk’s directory goes', () => {
      assert.match(
        document.body.textContent!,
        new RegExp(
          "Take work out\\?Its directory \\(desks/work/ in yoicks's data directory on the PC\\), " +
            'with its rules \\(local\\.md\\), to-do list, session and env, moves to removed/',
        ),
      );
    });

    it.each([
      ['sends nothing when cancelled', '#cf-cancel', []],
      ['saves the Desks without it', '#cf-ok', [{ baseRev: recorded.rev, orchestrators: [personal] }]],
    ])('%s', async (_, choice, want) => {
      await confirm(choice);
      assert.deepEqual(patches(), want);
    });

    it('says the Desk is gone once saved', async () => {
      await confirm('#cf-ok');
      await saved(one);
      assert.ok(!shown('[data-desk-editor]'));
      assert.match(
        text('#desk-settings-gone')!,
        /^work is no longer a Desk on the PC: it leaves the app when the bridge restarts\./,
      );
    });
  });
});

describe('Escape over a Desk’s settings', () => {
  const settingsShown = async (): Promise<boolean> => {
    await hashSettled();
    return location.hash === '#/settings';
  };
  beforeEach(async () => {
    await open('work', withStale(['orchestrators']), recorded, true);
    await hashSettled();
    await type(field('label'), 'Typed');
  });

  it.each([
    ['Take out…', () => act1('desk-remove')],
    ['Restart the bridge…', () => tap('#btn-restart-bridge')],
  ])('closes the confirm of %s alone, Settings and what was typed staying', async (_, ask) => {
    await ask();
    assert.ok(document.querySelector('#cf-ok'), 'the confirm is up');
    await escape();
    assert.ok(document.querySelector('#cf-ok') === null);
    assert.ok(await settingsShown());
    assert.equal(field('label').value, 'Typed');
    assert.equal(patches().length + reqs.filter((q) => q.method === 'POST').length, 0, 'nothing was confirmed');
  });

  it('of an IME’s own is not Settings’', async () => {
    await escape(true);
    assert.ok(await settingsShown());
  });

  it('closes Settings with nothing over it', async () => {
    await escape();
    assert.ok(!(await settingsShown()));
  });
});

describe('one more Desk', () => {
  const side = {
    name: 'side',
    label: '',
    claudeConfigDir: '~/.config/claude/side',
    codexHome: '',
    color: '',
    repos: [],
    autoCompact: 150_000,
  };
  const withSide = {
    ...recorded,
    rev: 'r2',
    orchestrators: [
      ...recorded.orchestrators,
      { ...side, label: 'side', otherEnv: [], problem: '', schedules: [], templates: [] },
    ],
  };
  beforeEach(() => open(NEW_DESK));

  it('is a form titled New Desk, with no rules, schedules, place or Take out', () => {
    assert.deepEqual([title(), formTitle(), button('desk-save').textContent], ['+', 'New Desk', 'Add']);
    assert.ok(!shown('[data-action=rules], [data-action=desk-up], [data-action=desk-remove]'));
  });

  it('has no env to change until it is added', () => assert.ok(!shown('[data-env]')));

  it('is what Settings comes back to from General', async () => {
    await tap('[data-part=general]');
    await answer('GET /api/config', recorded);
    await tap('[data-part=desks]');
    await answer('GET /api/config', recorded);
    assert.equal(editing(), '');
  });

  it.each([
    ['', /Letters, digits/],
    ['a b', /Letters, digits/],
    ['work', /There is a Desk of that name/],
  ])('is not sent named %j', async (name, why) => {
    await type(field('name'), name);
    await act1('desk-save');
    assert.match(text('[data-desk-editor=""]')!, why);
    assert.equal(patches().length, 0);
  });

  describe('added', () => {
    beforeEach(async () => {
      await type(field('name'), 'side');
      await type(field('claude'), '~/.config/claude/side');
      await act1('desk-save');
    });

    it('is sent after the others', () =>
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, work, side] }]));

    it('is that Desk’s settings once saved, before the bridge has taken it up', async () => {
      await saved(withSide);
      assert.deepEqual([title(), editing()], ['side', 'side']);
      assert.ok(field('name') === null);
      assert.deepEqual(
        [
          field('claude').value,
          field('place').textContent,
          button('desk-save').textContent,
          field('saved').textContent,
        ],
        ['~/.config/claude/side', '3 of 3 in the list of Desks', 'Save', 'Saved.'],
      );
    });

    it('stays the form for one more after a conflict, filled again from the file', async () => {
      await answer('PATCH /api/config', conflict, 409);
      await answer('GET /api/config', { ...recorded, rev: 'r9' });
      assert.deepEqual([title(), field('name').value], ['+', '']);
    });

    describe('while the file as saved can’t be read yet', () => {
      beforeEach(async () => {
        await answer('PATCH /api/config', savedAt());
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await answer('GET /api/config', down, 502);
      });

      it('says it reads it again, not that the Desk is gone', () => {
        assert.equal(title(), 'side', 'picked, before the bridge has taken it up');
        assert.equal(text('#desk-settings-reading'), 'Saved. Reading it again…');
        assert.ok(!shown('#desk-settings-gone') && !shown('[data-desk-editor]'));
      });

      it('is that Desk’s form once the read lands', async () => {
        await act(async () => {
          vi.advanceTimersByTime(1500);
        });
        await answer('GET /api/config', withSide);
        vi.useRealTimers();
        assert.ok(!shown('#desk-settings-reading') && editing() === 'side');
        assert.equal(field('place').textContent, '3 of 3 in the list of Desks');
      });
    });
  });
});

describe('Settings’ Desks', () => {
  const picks = () =>
    [...container.querySelectorAll<HTMLElement>('[data-settings-desk]')].map((e) => e.dataset.settingsDesk);
  const row = (action: string) => $(`[data-action=${action}]`);
  const rowValue = (action: string) => row(action).querySelector('.settings-row-value');

  it('open on the last Desk opened here when ⚙ names none', async () => {
    localStorage.setItem(STORAGE_DESK, 'work');
    await open(null);
    assert.equal(title(), 'work');
  });

  it('list every Desk, then one more', async () => {
    await open('work');
    assert.deepEqual(picks(), ['personal', 'work', '+']);
  });

  describe('of a Desk running on old rules', () => {
    beforeEach(() =>
      open(
        'personal',
        withStale([], (s) => {
          s.orchestrators[0].paneId = 'hl:personal';
          s.orchestrators[0].headless.rulesStale = true;
        }),
      ),
    );

    it('title its rows by its label and state', () => {
      assert.equal(
        row('rules').closest('.settings-section')!.querySelector('.settings-section-title')!.textContent,
        'Personal · running',
      );
    });
    it('say it hasn’t read its new rules yet', () => assert.equal(rowValue('rules')!.textContent, 'not read yet'));
    it('count its schedules on and failing', () =>
      assert.equal(rowValue('schedules')!.textContent, '2 of 2 / 1 failing')); // reviews' check failed

    it.each([
      ['rules', '.rules-sheet', '#btn-rules-close'],
      ['schedules', '.schedules-sheet', '#btn-schedules-close'],
    ])('open its %s in a sheet over Settings', async (action, sheet, close) => {
      await fire(() => row(action).click());
      assert.ok(document.querySelector(sheet));
      await fire(() => document.querySelector<HTMLElement>(close)!.click());
    });
  });

  it('mark no rules of a stopped Desk, and count its schedules none', async () => {
    await open('work');
    assert.ok(rowValue('rules') === null);
    assert.equal(rowValue('schedules')!.textContent, 'none');
  });

  it.each([
    ['another Desk by its chip', 'work', 'work'],
    ['the form for one more by +', '+', ''],
  ])('pick %s', async (_, chip, form) => {
    await open('personal');
    await tap(`[data-settings-desk="${chip}"]`);
    await answer('GET /api/config', recorded);
    assert.deepEqual([title(), editing()], [chip, form]);
  });

  it('are not in General', async () => {
    await open('personal');
    await tap('[data-part=general]');
    await answer('GET /api/config', recorded);
    assert.ok(shown('#settings-general #config-note') && !shown('[data-desk-editor], [data-settings-desk]'));
  });

  describe('on a PC', () => {
    const list = () => $('nav[aria-label=Settings]');
    beforeEach(async () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
      await open('work');
    });

    it('are a list at its left with their state, then Add a Desk and General', () => {
      assert.deepEqual(
        [...list().querySelectorAll('button')].map((b) => b.textContent),
        ['Personalstopped', 'workstopped', '+Add a Desk', '⚙GeneralThis device, the bridge, launch profiles'],
      );
    });

    it('mark the one on show', () =>
      assert.ok(list().querySelector('[data-settings-desk=work]')!.matches('[data-active]')));

    it('have General picked from that list', async () => {
      await fire(() => list().querySelector<HTMLElement>('[data-part=general]')!.click());
      await answer('GET /api/config', recorded);
      assert.ok(shown('#settings-general') && list().querySelector('[data-part=general]')!.closest('[data-active]'));
    });
  });
});
