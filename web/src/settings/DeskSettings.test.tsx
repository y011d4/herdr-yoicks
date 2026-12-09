// @vitest-environment happy-dom
// Settings' Desks: a Desk's rules and schedules rows, then its entry (DeskSettings.tsx), and the form for one more Desk.
// The recorded config: personal (label Personal, the default account) and work (its two directories, another env
// variable, an account directory that isn't there).
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, STORAGE_DESK } from '../shared/store.ts';
import type { AppState } from '../types.ts';
import { openSettings } from '../app/nav.ts';
import { addDesk, NEW_DESK } from './DeskSettings.tsx';
import { Modals } from '../app/Modals.tsx';
import { RulesSheet } from './Rules.tsx';
import { SchedulesSheet } from '../schedules/Schedules.tsx';
import { Settings } from './Settings.tsx';
import { SettingsSheet } from './SettingsSheet.tsx';
import { config as recorded, state as recordedState } from '../../test/contract.gen.ts';
import { fire, render } from '../../test/render.ts';

interface Req { method: string; url: string; body: any; answered: boolean; answer: (status: number, body: unknown) => void }
let reqs: Req[];
async function reply(r: Req, body: unknown, status = 200): Promise<void> {
  r.answered = true;
  await act(async () => { r.answer(status, body); for (let i = 0; i < 20; i++) await Promise.resolve(); });
}
async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}` === match);
  assert.ok(r, `no open request ${match} (open: ${reqs.filter((q) => !q.answered).map((q) => `${q.method} ${q.url}`).join(', ')})`);
  await reply(r, body, status);
}
const patches = () => reqs.filter((q) => q.method === 'PATCH').map((q) => q.body);
const saved = { ok: true, rev: 'r2', restartNeeded: ['orchestrators'] };
const down = { error: { code: 'error', message: 'down' } };
const conflict = { error: { code: 'conflict', message: 'config.json changed on disk since it was read' } };
const withStale = (keys: string[], edit: (s: AppState) => void = () => {}): AppState => {
  const s = structuredClone(recordedState);
  s.configStale = keys;
  s.orchestrators[0].paneId = null; // none running, unless the test says
  edit(s);
  return s;
};
/** The recorded file with work's entry changed. */
const withWork = (rev: string, change: Partial<typeof recorded.orchestrators[number]>) =>
  ({ ...recorded, rev, orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, ...change } : o)) });
// the recorded file's Desks, as the form sends them (a label that is the name's stand-in is none)
const personal = { name: 'personal', label: 'Personal', claudeConfigDir: '', codexHome: '' };
const work = { name: 'work', label: '', claudeConfigDir: '~/.config/claude/work', codexHome: '~/.config/codex/work' };

let container: HTMLElement;
let unmount: (() => Promise<void>) | null = null;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const field = (name: string) => $<HTMLInputElement>(`[data-desk-editor] [data-field=${name}]`);
const act1 = (action: string) => fire(() => $(`[data-desk-editor] [data-action=${action}]`).click());
const button = (action: string) => $<HTMLButtonElement>(`[data-desk-editor] [data-action=${action}]`);
const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> => fire(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const confirm = (id: string) => fire(() => document.querySelector<HTMLElement>(id)!.click());
/** The Desk Settings shows ('+': the form for one more), as its chips mark it. */
const title = () => container.querySelector('[data-settings-desk][aria-current]')!.textContent;
const formTitle = () => $('[data-desk-editor]').closest('.settings-section')!.querySelector('.settings-section-title')!.textContent;
/** Settings (in its sheet with `sheet`) opened on `name` (null: as ⚙ opens it, on the Desk on screen; NEW_DESK: the form
 *  for one more Desk), its read answered with `config` unless that is null. */
async function open(name: string | null, state = withStale([]), config: typeof recorded | null = recorded, sheet = false): Promise<void> {
  await close();
  setAppState(state);
  if (name === NEW_DESK) addDesk(); else openSettings(name);
  const settings = <Settings onSignedOut={() => {}} />;
  ({ container, unmount } = await render(<>{sheet ? <SettingsSheet open>{settings}</SettingsSheet> : settings}<RulesSheet /><SchedulesSheet /><Modals /></>));
  if (config) await answer('GET /api/config', config);
}
async function close(): Promise<void> {
  await unmount?.();
  unmount = null;
}

beforeEach(async () => {
  reqs = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)), answered: false,
      answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  localStorage.clear();
  clearToasts();
  setAppState(withStale([]));
});
afterEach(async () => {
  await close();
  openSettings(null); // ⚙'s: on the Desk on screen
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a Desk’s settings', () => {
  it('are titled by its name, which stays', async () => {
    await open('work');
    assert.equal(title(), 'work');
    assert.equal(formTitle(), 'Label, account and environment');
    assert.ok(field('name') === null);
    assert.equal(field('fixed-name').textContent, 'Name work: its directory and its address in the app');
  });

  it('are titled by its label where it has one', async () => {
    await open('personal');
    assert.equal(title(), 'Personal');
  });

  for (const [name, values] of [['work', ['', '~/.config/claude/work', '~/.config/codex/work']], ['personal', ['Personal', '', '']]] as const) {
    it(`have ${name}’s fields from the file, no other Desk’s`, async () => {
      await open(name);
      assert.equal(container.querySelectorAll('[data-desk-editor]').length, 1);
      assert.deepEqual(['label', 'claude', 'codex'].map((f) => field(f).value), [...values]);
    });
  }

  it('have its repositories one per line', async () => {
    await open('personal');
    assert.equal(field('repos').value, '/home/me/src/app\n/home/me/src/site');
  });

  for (const [name, place, earlier, later] of [['personal', '1 of 2', false, true], ['work', '2 of 2', true, false]] as const) {
    it(`say ${name}’s place among the Desks, moving it only where it can go`, async () => {
      await open(name);
      assert.equal(field('place').textContent, `${place} in the list of Desks`);
      assert.deepEqual([!button('desk-up').disabled, !button('desk-down').disabled], [earlier, later]);
    });
  }

  it('list its env’s other variables by name alone', async () => {
    await open('work');
    assert.deepEqual([...container.querySelectorAll<HTMLElement>('[data-env-var]')].map((e) => e.textContent), ['GH_HOST••••ReplaceTake out']);
  });

  it('offer to add a variable where its env has none', async () => {
    await open('personal');
    assert.ok(!container.querySelector('[data-env-var]') && button('env-add'));
  });

  it('say what is wrong with the Desk', async () => {
    await open('work');
    assert.equal($('[data-field=problem]').textContent, 'its CLAUDE_CONFIG_DIR isn\'t a directory (yet)');
  });

  it('say the bridge reads its Desks when it starts', async () => {
    await open('work');
    assert.match($('#desk-settings-note').textContent!, /The bridge reads its Desks when it starts/);
  });

  it('show the banner of what the bridge hasn’t taken up, with its restart', async () => {
    await open('work', withStale(['orchestrators']));
    assert.match($('#config-stale').textContent!, /^config\.json changed: the Desks\. The bridge takes it up when it restarts\./);
    assert.ok($('#btn-restart-bridge'));
  });

  it('lock a file the app can’t edit, and say why', async () => {
    await open('work', withStale([]), { ...recorded, problem: 'config.json isn\'t a regular file (a symlink?): edit it where it lives' });
    assert.ok(button('desk-save').disabled && button('desk-up').disabled && button('desk-remove').disabled);
    assert.match($('#desk-settings-note').textContent!, /isn't a regular file/);
  });

  it('say a failed read in place of the form', async () => {
    await open('work', withStale([]), null);
    await answer('GET /api/config', { error: { code: 'error', message: 'boom' } }, 500);
    assert.equal($('#desk-settings-note').textContent, 'boom');
    assert.ok(container.querySelector('[data-desk-editor]') === null);
  });
});

describe('its env’s other variables', () => {
  const envRow = (name: string, action: string) => $<HTMLButtonElement>(`[data-env-var="${name}"] [data-action=${action}]`);
  const value = () => field('env-value');
  const replace = async (): Promise<void> => {
    await open('work');
    await fire(() => envRow('GH_HOST', 'env-replace').click());
  };
  const setHost = async (): Promise<void> => {
    await open('work');
    await type(field('label'), 'Typed');
    await fire(() => envRow('GH_HOST', 'env-replace').click());
    await type(value(), ' github.example.com ');
    await act1('env-set');
  };
  const takeOut = async (): Promise<void> => {
    await open('work');
    await fire(() => envRow('GH_HOST', 'env-remove').click());
  };
  const addVar = async (name: string, val: string): Promise<void> => {
    await open('work');
    await act1('env-add');
    await type(field('env-name'), name);
    await type(value(), val);
    await act1('env-set');
  };

  it('are replaced in a field for the new value alone', async () => {
    await replace();
    assert.equal($('[data-env-editor]').dataset.envEditor, 'GH_HOST');
    assert.ok(!field('env-name') && value().value === '', 'its old value is not there to edit: the bridge never sent it');
  });

  it('take a value hidden as it is typed, a new password no saved one fills', async () => {
    // a browser fills in no saved password (the token, say) on new-password, which off doesn't stop on a password field
    await replace();
    assert.ok(value().type === 'password' && value().autocomplete === 'new-password');
  });

  it('take a value whose eye, reached from the keyboard, shows it and hides it again', async () => {
    await replace();
    const eye = $<HTMLButtonElement>('[data-env-editor] [aria-label="Toggle password visibility"]');
    assert.ok(eye.tabIndex !== -1, 'as the token screen’s');
    const press = () => fire(() => eye.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))); // Mantine toggles on the press
    await press();
    assert.ok(value().type === 'text', 'shown');
    await press();
    assert.ok(value().type === 'password', 'hidden again');
  });

  it('are not set to nothing', async () => {
    await replace();
    await act1('env-set');
    assert.match($('[data-env-editor]').textContent!, /A value/);
    assert.equal(patches().length, 0);
  });

  it('are set anew with the fields as typed', async () => {
    await setHost();
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, { ...work, repos: [], label: 'Typed', env: { GH_HOST: 'github.example.com' } }] }]);
  });

  it('leave their value nowhere once saved', async () => {
    await setHost();
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', withWork('r2', { label: 'Typed' }));
    assert.ok(!container.querySelector('[data-env-editor]') && !document.body.innerHTML.includes('github.example.com'));
    assert.equal(field('label').value, 'Typed');
  });

  it('send nothing on Cancel', async () => {
    await replace();
    await type(value(), 'x');
    await act1('env-cancel');
    assert.ok(!container.querySelector('[data-env-editor]') && patches().length === 0);
  });

  it('are taken out only after a word, as the app can’t bring one back', async () => {
    await takeOut();
    assert.match(document.body.textContent!, /Take GH_HOST out of work’s env\?Its value can’t be shown here, so the app can’t bring it back/);
    await confirm('#cf-cancel');
    assert.equal(patches().length, 0);
  });

  it('are taken out by name with no value', async () => {
    await takeOut();
    await confirm('#cf-ok');
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, { ...work, repos: [], env: { GH_HOST: null } }] }]);
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', withWork('r2', { otherEnv: [] }));
    assert.ok(container.querySelector('[data-env-var]') === null);
  });

  for (const [name, val, why] of [['', 'v', /Letters, digits and _/], ['1ST', 'v', /Letters, digits and _/], ['A-B', 'v', /Letters, digits and _/],
    ['GH_HOST', 'v', /It is there: replace its value/], ['GH_PAGER', '', /A value/]] as const) {
    it(`are not added as ${name}=${val}`, async () => {
      await addVar(name, val);
      assert.match($('[data-env-editor=""]').textContent!, why);
      assert.equal(patches().length, 0);
    });
  }

  it('are added by name and value', async () => {
    await addVar('ANTHROPIC_API_KEY', 'sk');
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, { ...work, repos: [], env: { ANTHROPIC_API_KEY: 'sk' } }] }]);
  });

  it('show the bridge’s refusal under the one added, kept to change', async () => {
    await addVar('ANTHROPIC_API_KEY', 'sk');
    const refusal = 'orchestrators[1].env: ANTHROPIC_API_KEY: a headless orchestrator never runs with billing or auth variables';
    await answer('PATCH /api/config', { error: { code: 'invalid_params', message: refusal } }, 400);
    assert.equal(field('env-error').textContent, refusal);
    assert.equal(field('env-name').value, 'ANTHROPIC_API_KEY');
  });

  it('list one added once saved, its value nowhere', async () => {
    await addVar('GH_ENTERPRISE_TOKEN', 'ghe_s3cret');
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', withWork('r2', { otherEnv: ['GH_ENTERPRISE_TOKEN', 'GH_HOST'] }));
    assert.deepEqual([...container.querySelectorAll<HTMLElement>('[data-env-var]')].map((e) => e.dataset.envVar), ['GH_ENTERPRISE_TOKEN', 'GH_HOST']);
    assert.ok(!document.body.innerHTML.includes('ghe_s3cret') && !container.querySelector('[data-env-editor]'));
  });

  it('are none to change on a new Desk until it is added', async () => {
    await open(NEW_DESK);
    assert.ok(container.querySelector('[data-env]') === null);
  });
});

describe('Settings opened from the repository picker’s Edit…', () => {
  const openAsked = async (): Promise<void> => {
    await close();
    setAppState(withStale([]));
    openSettings('work', 'repos');
    ({ container, unmount } = await render(<><Settings onSignedOut={() => {}} /><Modals /></>));
  };
  const focused = () => document.activeElement === field('repos');

  it('focuses that Desk’s Repositories', async () => {
    await openAsked();
    await answer('GET /api/config', recorded);
    assert.equal($('[data-desk-editor]').dataset.deskEditor, 'work');
    assert.ok(focused());
  });

  it('asks it once: a later open focuses nothing there', async () => {
    await openAsked();
    await answer('GET /api/config', recorded);
    await open('work');
    assert.ok(!focused());
  });

  it('drops the ask when + is picked before the read lands', async () => {
    await openAsked();
    await fire(() => $('[data-settings-desk="+"]').click());
    await answer('GET /api/config', recorded); // the first form's read
    await answer('GET /api/config', recorded); // the form for one more's
    assert.equal($('[data-desk-editor]').dataset.deskEditor, '');
    await fire(() => $('[data-settings-desk="work"]').click());
    await answer('GET /api/config', recorded);
    assert.equal($('[data-desk-editor]').dataset.deskEditor, 'work');
    assert.ok(!focused());
  });

  it('drops the ask when General is shown before the read lands', async () => {
    await openAsked();
    await fire(() => $('[data-part=general]').click());
    await fire(() => $('[data-part=desks]').click());
    for (const _ of reqs.filter((r) => !r.answered && r.url === '/api/config')) await answer('GET /api/config', recorded);
    assert.equal($('[data-desk-editor]').dataset.deskEditor, 'work');
    assert.ok(!focused());
  });
});

describe('a Desk’s Save', () => {
  const after = withWork('r2', { label: 'Work', claudeConfigDir: '', codexHome: '/srv/codex' });
  const saveWork = async (): Promise<void> => {
    await open('work');
    await type(field('label'), ' Work ');
    await type(field('claude'), '');
    await type(field('codex'), '/srv/codex');
    await act1('desk-save');
  };
  const savedWork = async (): Promise<void> => {
    await saveWork();
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', after);
  };
  const saveRepos = async (text: string): Promise<void> => {
    await open('personal');
    await type(field('repos'), text);
    await act1('desk-save');
  };

  it('sends no directory that is no path', async () => {
    await open('work');
    await type(field('claude'), 'relative/dir');
    await act1('desk-save');
    assert.equal(patches().length, 0);
    assert.match($('[data-desk-editor]').textContent!, /A path starting with \/ or ~\//);
  });

  it('sends every Desk, that one changed and trimmed', async () => {
    await saveWork();
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, { name: 'work', label: 'Work', claudeConfigDir: '', codexHome: '/srv/codex', repos: [] }] }]);
  });

  it('shows what the bridge refuses, what was typed kept', async () => {
    await saveWork();
    await answer('PATCH /api/config', { error: { code: 'invalid_params', message: 'orchestrators[1].label: at most 40 characters, on one line' } }, 400);
    assert.equal(field('error').textContent, 'orchestrators[1].label: at most 40 characters, on one line');
    assert.equal(field('label').value, ' Work ');
  });

  it('is held until the file is read again', async () => {
    await saveWork();
    await answer('PATCH /api/config', saved);
    assert.ok(button('desk-save').disabled);
  });

  it('fills the fields again from the file once saved, and says so', async () => {
    await savedWork();
    assert.deepEqual(['label', 'claude', 'codex'].map((f) => field(f).value), ['Work', '', '/srv/codex']);
    assert.equal(field('saved').textContent, 'Saved.');
    assert.ok(!button('desk-save').disabled);
  });

  it('takes Saved. back once something is typed', async () => {
    await savedWork();
    await type(field('label'), 'Work 2');
    assert.ok(container.querySelector('[data-field=saved]') === null);
  });

  it('goes next over the file as saved', async () => {
    await savedWork();
    await act1('desk-save');
    assert.equal(patches()[1].baseRev, 'r2');
  });

  it('sends no repository line that is no path', async () => {
    await saveRepos('/home/me/src/app\n\n  ~/src/new  \nsrc/rel');
    assert.equal(patches().length, 0);
    assert.match($('[data-desk-editor]').textContent!, /Each line a path starting with \/ or ~\//);
  });

  it('sends the repositories one per line, trimmed, blank lines dropped', async () => {
    await saveRepos('/home/me/src/app\n\n  ~/src/new  ');
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [{ ...personal, repos: ['/home/me/src/app', '~/src/new'] }, work] }]);
  });

  for (const [action, file, want] of [
    ['desk-up', recorded.orchestrators, [{ ...work, label: 'First', repos: [] }, personal]],
    ['desk-down', [recorded.orchestrators[1], recorded.orchestrators[0]], [personal, { ...work, label: 'First', repos: [] }]],
  ] as const) {
    it(`is made by ${action}, with what is typed, at the Desk’s new place`, async () => {
      await open('work', withStale([]), { ...recorded, orchestrators: [...file] });
      await type(field('label'), 'First');
      await act1(action);
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: want }]);
    });
  }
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
    assert.match($('#config-stale').textContent!, /^config\.json changed: the Desks\./);
  });

  it('leaves the next save over the rev the fields came from', async () => {
    await act1('desk-save');
    assert.equal(patches()[0].baseRev, recorded.rev);
  });

  it('is shown as it is after the save’s conflict, to save over', async () => {
    await act1('desk-save');
    await answer('PATCH /api/config', conflict, 409);
    assert.deepEqual(getToasts().map((t) => t.title), ['config.json changed on the PC']);
    await answer('GET /api/config', theirs);
    assert.deepEqual(['label', 'codex'].map((f) => field(f).value), ['', '~/elsewhere']);
    assert.ok(container.querySelector('[data-field=saved]') === null);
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
    await answer('PATCH /api/config', saved);
  });
  const failed = async (): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await answer('GET /api/config', down, 502);
  };
  const landed = async (): Promise<void> => {
    await failed();
    await act(async () => { vi.advanceTimersByTime(1500); });
    await answer('GET /api/config', savedW);
    vi.useRealTimers();
  };

  it('holds the form until the file as saved is read', async () => {
    await failed();
    assert.equal(field('label').value, 'W');
    assert.ok(button('desk-save').disabled && button('desk-up').disabled && button('desk-remove').disabled);
  });

  it('reads it again, the file as it lands filling the fields, nothing toasted', async () => {
    await landed();
    assert.ok(!button('desk-save').disabled && field('label').value === 'W');
    assert.deepEqual(getToasts(), []);
  });

  it('goes next over the file that landed', async () => {
    await landed();
    await act1('desk-save');
    assert.equal(patches()[1].baseRev, 'r2');
  });

  it('goes on from a newer read that landed first', async () => {
    await fire(() => setAppState(withStale(['orchestrators']))); // the State moves on while the save's read is out
    const [own, newer] = reqs.filter((q) => !q.answered);
    assert.ok(own && newer, 'two reads out');
    await reply(newer, savedW);
    await reply(own, down, 502);
    assert.ok(!button('desk-save').disabled && field('saved'), 'saved, and free');
    await act1('desk-save');
    assert.equal(patches()[1].baseRev, 'r2');
  });
});

describe('a Desk’s Take out…', () => {
  const one = { ...recorded, rev: 'r2', orchestrators: [recorded.orchestrators[0]] };
  const ask = async (): Promise<void> => {
    await open('work');
    await act1('desk-remove');
  };

  it('is off for a running Desk', async () => {
    await open('personal', withStale([], (s) => { s.orchestrators[0].paneId = 'hl:personal'; }));
    assert.ok(button('desk-remove').disabled && button('desk-remove').textContent === 'Stop it to take it out');
  });

  it('is off for the only Desk', async () => {
    await open('personal', withStale([]), one);
    assert.ok(button('desk-remove').disabled);
  });

  it('says first where the Desk’s directory goes', async () => {
    await ask();
    assert.match(document.body.textContent!, /Take work out\?Its directory \(desks\/work\/ in yoicks\x27s data directory on the PC\), with its rules \(local\.md\), to-do list, session and env, moves to removed\//);
  });

  it('sends nothing when cancelled', async () => {
    await ask();
    await confirm('#cf-cancel');
    assert.equal(patches().length, 0);
  });

  it('saves the Desks without it', async () => {
    await ask();
    await confirm('#cf-ok');
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal] }]);
  });

  it('says the Desk is gone once saved', async () => {
    await ask();
    await confirm('#cf-ok');
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', one);
    assert.ok(container.querySelector('[data-desk-editor]') === null);
    assert.match($('#desk-settings-gone').textContent!, /^work is no longer a Desk on the PC: it leaves the app when the bridge restarts\./);
  });
});

describe('Escape over a Desk’s settings', () => {
  const escape = (isComposing = false) => fire(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing })); });
  const settle = () => act(() => new Promise<void>((r) => { setTimeout(r, 0); })); // happy-dom's hashchange, on a timer
  const settingsShown = async (): Promise<boolean> => { await settle(); return location.hash === '#/settings'; };
  beforeEach(async () => {
    await open('work', withStale(['orchestrators']), recorded, true);
    await settle();
    await type(field('label'), 'Typed');
  });

  for (const [name, ask] of [['Take out…', () => act1('desk-remove')], ['Restart the bridge…', () => fire(() => $('#btn-restart-bridge').click())]] as const) {
    it(`closes the confirm of ${name} alone, Settings and what was typed staying`, async () => {
      await ask();
      assert.ok(document.querySelector('#cf-ok'), 'the confirm is up');
      await escape();
      assert.ok(document.querySelector('#cf-ok') === null);
      assert.ok(await settingsShown());
      assert.equal(field('label').value, 'Typed');
      assert.equal(patches().length + reqs.filter((q) => q.method === 'POST').length, 0, 'nothing was confirmed');
    });
  }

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
  const side = { name: 'side', label: '', claudeConfigDir: '~/.config/claude/side', codexHome: '', repos: [] };
  const withSide = { ...recorded, rev: 'r2', orchestrators: [...recorded.orchestrators, { ...side, label: 'side', otherEnv: [], problem: '' }] };
  const add = async (): Promise<void> => {
    await open(NEW_DESK);
    await type(field('name'), 'side');
    await type(field('claude'), '~/.config/claude/side');
    await act1('desk-save');
  };

  it('is a form titled New Desk, with no rules, schedules, place or Take out', async () => {
    await open(NEW_DESK);
    assert.equal(title(), '+');
    assert.equal(formTitle(), 'New Desk');
    assert.ok(!container.querySelector('[data-action=rules]'));
    assert.ok(!container.querySelector('[data-action=desk-up]') && !container.querySelector('[data-action=desk-remove]'));
    assert.equal(button('desk-save').textContent, 'Add');
  });

  for (const [name, why] of [['', /Letters, digits/], ['a b', /Letters, digits/], ['work', /There is a Desk of that name/]] as const) {
    it(`is not sent named ${JSON.stringify(name)}`, async () => {
      await open(NEW_DESK);
      await type(field('name'), name);
      await act1('desk-save');
      assert.match($('[data-desk-editor=""]').textContent!, why);
      assert.equal(patches().length, 0);
    });
  }

  it('is sent after the others', async () => {
    await add();
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, work, side] }]);
  });

  it('is that Desk’s settings once added, before the bridge has taken it up', async () => {
    await add();
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', withSide);
    assert.equal(title(), 'side');
    assert.equal($('[data-desk-editor]').dataset.deskEditor, 'side');
    assert.ok(field('name') === null);
    assert.deepEqual([field('claude').value, field('place').textContent, button('desk-save').textContent], ['~/.config/claude/side', '3 of 3 in the list of Desks', 'Save']);
    assert.equal(field('saved').textContent, 'Saved.');
  });

  it('stays the form for one more after a conflict, filled again from the file', async () => {
    await add();
    await answer('PATCH /api/config', conflict, 409);
    await answer('GET /api/config', { ...recorded, rev: 'r9' });
    assert.equal(title(), '+');
    assert.equal(field('name').value, '');
  });

  describe('added while the file as saved can’t be read yet', () => {
    beforeEach(async () => {
      await add();
      await answer('PATCH /api/config', saved);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await answer('GET /api/config', down, 502);
    });

    it('says it reads it again, not that the Desk is gone', () => {
      assert.equal(title(), 'side', 'picked, before the bridge has taken it up');
      assert.equal($('#desk-settings-reading').textContent, 'Saved. Reading it again…');
      assert.ok(!container.querySelector('#desk-settings-gone') && !container.querySelector('[data-desk-editor]'));
    });

    it('is that Desk’s form once the read lands', async () => {
      await act(async () => { vi.advanceTimersByTime(1500); });
      await answer('GET /api/config', withSide);
      vi.useRealTimers();
      assert.ok(!container.querySelector('#desk-settings-reading') && $('[data-desk-editor]').dataset.deskEditor === 'side');
      assert.equal(field('place').textContent, '3 of 3 in the list of Desks');
    });
  });
});

describe('Settings’ Desks', () => {
  const picks = () => [...container.querySelectorAll<HTMLElement>('[data-settings-desk]')].map((e) => e.dataset.settingsDesk);
  const row = (action: string) => $(`[data-action=${action}]`);
  const rowValue = (action: string) => row(action).querySelector('.settings-row-value');
  const runningOnOld = () => withStale([], (s) => { s.orchestrators[0].paneId = 'hl:personal'; s.orchestrators[0].headless.rulesStale = true; });

  it('open on the last Desk opened here when ⚙ names none', async () => {
    localStorage.setItem(STORAGE_DESK, 'work');
    await open(null);
    assert.equal(title(), 'work');
  });

  it('list every Desk, then one more', async () => {
    await open('work');
    assert.deepEqual(picks(), ['personal', 'work', '+']);
  });

  it('title a running Desk’s rows by its label and state', async () => {
    await open('personal', runningOnOld());
    assert.equal(row('rules').closest('.settings-section')!.querySelector('.settings-section-title')!.textContent, 'Personal · running');
  });

  it('say a Desk running on old rules hasn’t read its new ones yet', async () => {
    await open('personal', runningOnOld());
    assert.equal(rowValue('rules')!.textContent, 'not read yet');
  });

  it('count a Desk’s schedules on and failing', async () => {
    await open('personal', runningOnOld());
    assert.equal(rowValue('schedules')!.textContent, '2 of 2 / 1 failing', 'the recorded reviews\' check failed');
  });

  it('mark no rules of a stopped Desk, and count its schedules none', async () => {
    await open('work');
    assert.ok(rowValue('rules') === null);
    assert.equal(rowValue('schedules')!.textContent, 'none');
  });

  for (const [action, sheet, close] of [['rules', '.rules-sheet', '#btn-rules-close'], ['schedules', '.schedules-sheet', '#btn-schedules-close']] as const) {
    it(`open a Desk’s ${action} in a sheet over Settings`, async () => {
      await open('personal', runningOnOld());
      await fire(() => row(action).click());
      assert.ok(document.querySelector(sheet));
      await fire(() => document.querySelector<HTMLElement>(close)!.click());
    });
  }

  it('pick another Desk by its chip', async () => {
    await open('personal');
    await fire(() => $('[data-settings-desk=work]').click());
    await answer('GET /api/config', recorded);
    assert.equal(title(), 'work');
    assert.equal($('[data-desk-editor]').dataset.deskEditor, 'work');
  });

  it('pick the form for one more by +', async () => {
    await open('personal');
    await fire(() => $('[data-settings-desk="+"]').click());
    await answer('GET /api/config', recorded);
    assert.equal($('[data-desk-editor]').dataset.deskEditor, '');
  });

  it('are not in General', async () => {
    await open('personal');
    await fire(() => $('[data-part=general]').click());
    await answer('GET /api/config', recorded);
    assert.ok($('#settings-general #config-note') && !container.querySelector('[data-desk-editor], [data-settings-desk]'));
  });

  it('come back from General on the one they were on', async () => {
    await open(NEW_DESK);
    await fire(() => $('[data-part=general]').click());
    await answer('GET /api/config', recorded);
    await fire(() => $('[data-part=desks]').click());
    await answer('GET /api/config', recorded);
    assert.equal($('[data-desk-editor]').dataset.deskEditor, '');
  });

  describe('on a PC', () => {
    const list = () => $('nav[aria-label=Settings]');
    beforeEach(async () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
      await open('work');
    });

    it('are a list at its left with their state, then Add a Desk and General', () => {
      assert.deepEqual([...list().querySelectorAll('button')].map((b) => b.textContent), ['Personalstopped', 'workstopped', '+Add a Desk', '⚙GeneralThis device, the bridge, launch profiles']);
    });

    it('mark the one on show', () => {
      assert.ok(list().querySelector('[data-settings-desk=work]')!.matches('[data-active]'));
    });

    it('have General picked from that list', async () => {
      await fire(() => list().querySelector<HTMLElement>('[data-part=general]')!.click());
      await answer('GET /api/config', recorded);
      assert.ok($('#settings-general') && list().querySelector('[data-part=general]')!.closest('[data-active]'));
    });
  });
});
