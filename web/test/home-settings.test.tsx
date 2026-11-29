// @vitest-environment happy-dom
// ui/HomeSettings.tsx, a Home's own settings (its ⋮'s Home settings…) and the sheet for one more Home: its entry of
// config.json's orchestrators, saved over the file its fields were filled from. The recorded config: personal (label
// Personal, the default account) and work (its two directories, another env variable, an account directory that
// isn't there); the recorded State: personal running, work stopped.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clearToasts, getToasts } from '../src/notify.ts';
import { setAppState } from '../src/store.ts';
import type { AppState } from '../src/types.ts';
import { addHome, HomeSettingsSheet, homeSettingsOpen, openHomeSettings } from '../src/ui/HomeSettings.tsx';
import { Modals } from '../src/ui/Modals.tsx';
import { config as recorded, state as recordedState } from './contract.gen.ts';
import { fire, render } from './render.ts';

interface Req { method: string; url: string; body: any; answered: boolean; answer: (status: number, body: unknown) => void }
let reqs: Req[];
async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}` === match);
  assert.ok(r, `no open request ${match} (open: ${reqs.filter((q) => !q.answered).map((q) => `${q.method} ${q.url}`).join(', ')})`);
  r.answered = true;
  await act(async () => { r.answer(status, body); for (let i = 0; i < 20; i++) await Promise.resolve(); });
}
const patches = () => reqs.filter((q) => q.method === 'PATCH').map((q) => q.body);
const saved = { ok: true, rev: 'r2', restartNeeded: ['orchestrators'] };
const withStale = (keys: string[], edit: (s: AppState) => void = () => {}): AppState => {
  const s = structuredClone(recordedState);
  s.configStale = keys;
  s.orchestrators[0].paneId = null; // none running, unless the test says
  edit(s);
  return s;
};
// the recorded file's Homes, as the form sends them (a label that is the name's stand-in is none)
const personal = { name: 'personal', label: 'Personal', claudeConfigDir: '', codexHome: '' };
const work = { name: 'work', label: '', claudeConfigDir: '~/.config/claude/work', codexHome: '~/.config/codex/work' };

let container: HTMLElement;
let unmount: () => Promise<void>;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const field = (name: string) => $<HTMLInputElement>(`[data-home-editor] [data-field=${name}]`);
const act1 = (action: string) => fire(() => $(`[data-home-editor] [data-action=${action}]`).click());
const button = (action: string) => $<HTMLButtonElement>(`[data-home-editor] [data-action=${action}]`);
const type = (el: HTMLInputElement, text: string): Promise<void> => fire(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const title = () => container.querySelector('.settings-sheet-title')!.textContent;
/** Opens `name`'s sheet (null: the one for one more Home) and answers its read. */
async function open(name: string | null, state = withStale([]), config = recorded): Promise<void> {
  setAppState(state);
  await fire(() => (name === null ? addHome() : openHomeSettings(name)));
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
  clearToasts();
  setAppState(withStale([]));
  ({ container, unmount } = await render(<><HomeSettingsSheet /><Modals /></>));
});
afterEach(async () => {
  await fire(() => container.querySelector<HTMLElement>('#btn-home-settings-close')?.click());
  await unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a Home\'s settings', () => {
  it('is that Home\'s entry of config.json: its fields, its place, what else its env has, what is wrong with it', async () => {
    await open('work');
    assert.equal(title(), 'Home settings · work');
    assert.equal(container.querySelector('.settings-section-title')!.textContent, 'This Home');
    assert.equal(field('name'), null, 'its name stays');
    assert.equal(field('fixed-name').textContent, 'Name work: its directory and its address in the app');
    assert.deepEqual(['label', 'claude', 'codex'].map((f) => field(f).value), ['', '~/.config/claude/work', '~/.config/codex/work']);
    assert.equal(field('place').textContent, '2 of 2 in the list of Homes');
    assert.ok(!button('home-up').disabled && button('home-down').disabled, 'the last one');
    assert.deepEqual([...container.querySelectorAll<HTMLElement>('[data-env-var]')].map((e) => e.textContent), ['GH_HOST••••ReplaceTake out'], 'by name alone: its value is hidden');
    assert.equal($('[data-field=problem]').textContent, 'its CLAUDE_CONFIG_DIR isn\'t a directory (yet)');
    assert.match($('#home-settings-note').textContent!, /The bridge reads its Homes when it starts/);
    assert.equal(container.querySelector('#config-stale'), null, 'nothing waits for a restart');
  });

  it('is titled by its label; no other Home\'s fields are there', async () => {
    await open('personal');
    assert.equal(title(), 'Home settings · Personal');
    assert.equal(container.querySelectorAll('[data-home-editor]').length, 1);
    assert.deepEqual(['label', 'claude', 'codex'].map((f) => field(f).value), ['Personal', '', '']);
    assert.equal(field('place').textContent, '1 of 2 in the list of Homes');
    assert.ok(!container.querySelector('[data-env-var]') && button('env-add'), 'no other variable yet: one can be added');
  });

  describe('its env’s other variables', () => {
    const envRow = (name: string, action: string) => $<HTMLButtonElement>(`[data-env-var="${name}"] [data-action=${action}]`);

    it('Replace sets one’s value anew, with the fields as typed; the value typed is nowhere once it is saved', async () => {
      await open('work');
      await type(field('label'), 'Typed');
      await fire(() => envRow('GH_HOST', 'env-replace').click());
      assert.equal($('[data-env-editor]').dataset.envEditor, 'GH_HOST');
      assert.ok(!field('env-name') && field('env-value').value === '', 'its old value is not there to edit: the bridge never sent it');
      await act1('env-set');
      assert.match($('[data-env-editor]').textContent!, /A value/);
      assert.equal(patches().length, 0, 'nothing to set: not sent');
      await type(field('env-value'), ' github.example.com ');
      await act1('env-set');
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, { ...work, label: 'Typed', env: { GH_HOST: 'github.example.com' } }] }]);
      await answer('PATCH /api/config', saved);
      await answer('GET /api/config', { ...recorded, rev: 'r2', orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, label: 'Typed' } : o)) });
      assert.ok(!container.querySelector('[data-env-editor]') && !document.body.innerHTML.includes('github.example.com'), 'saved: its field is gone, and its value with it');
      assert.equal(field('label').value, 'Typed');
      // Cancel sends nothing
      await fire(() => envRow('GH_HOST', 'env-replace').click());
      await type(field('env-value'), 'x');
      await act1('env-cancel');
      assert.ok(!container.querySelector('[data-env-editor]') && patches().length === 1);
    });

    it('Take out asks first (the app can’t bring it back), then names it with no value', async () => {
      await open('work');
      await fire(() => envRow('GH_HOST', 'env-remove').click());
      assert.match(document.body.textContent!, /Take GH_HOST out of work’s env\?Its value can’t be shown here, so the app can’t bring it back/);
      await fire(() => document.querySelector<HTMLElement>('#cf-cancel')!.click());
      assert.equal(patches().length, 0);
      await fire(() => envRow('GH_HOST', 'env-remove').click());
      await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, { ...work, env: { GH_HOST: null } }] }]);
      await answer('PATCH /api/config', saved);
      await answer('GET /api/config', { ...recorded, rev: 'r2', orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, otherEnv: [] } : o)) });
      assert.equal(container.querySelector('[data-env-var]'), null);
    });

    it('Add a variable asks for a name that is one and isn’t there, and a value; what the bridge refuses shows there', async () => {
      await open('work');
      await act1('env-add');
      for (const [name, value, why] of [['', 'v', /Letters, digits and _/], ['1ST', 'v', /Letters, digits and _/], ['A-B', 'v', /Letters, digits and _/],
        ['GH_HOST', 'v', /It is there: replace its value/], ['GH_PAGER', '', /A value/]] as const) {
        await type(field('env-name'), name);
        await type(field('env-value'), value);
        await act1('env-set');
        assert.match($('[data-env-editor=""]').textContent!, why, `${name}=${value}`);
      }
      assert.equal(patches().length, 0);
      await type(field('env-name'), 'ANTHROPIC_API_KEY');
      await type(field('env-value'), 'sk');
      await act1('env-set');
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, { ...work, env: { ANTHROPIC_API_KEY: 'sk' } }] }]);
      const refusal = 'orchestrators[1].env: ANTHROPIC_API_KEY: a headless orchestrator never runs with billing or auth variables';
      await answer('PATCH /api/config', { error: { code: 'invalid_params', message: refusal } }, 400);
      assert.equal(field('env-error').textContent, refusal);
      assert.equal(field('env-name').value, 'ANTHROPIC_API_KEY', 'still there to change');
      await type(field('env-name'), 'GH_ENTERPRISE_TOKEN');
      await type(field('env-value'), 'ghe_s3cret');
      await act1('env-set');
      assert.deepEqual(patches()[1].orchestrators[1].env, { GH_ENTERPRISE_TOKEN: 'ghe_s3cret' });
      await answer('PATCH /api/config', saved);
      await answer('GET /api/config', { ...recorded, rev: 'r2', orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, otherEnv: ['GH_ENTERPRISE_TOKEN', 'GH_HOST'] } : o)) });
      assert.deepEqual([...container.querySelectorAll<HTMLElement>('[data-env-var]')].map((e) => e.dataset.envVar), ['GH_ENTERPRISE_TOKEN', 'GH_HOST']);
      assert.ok(!document.body.innerHTML.includes('ghe_s3cret') && !container.querySelector('[data-env-editor]'));
    });

    it('a new Home has none to change until it is added', async () => {
      await open(null);
      assert.equal(container.querySelector('[data-env]'), null);
    });
  });

  it('Save sends every Home, that one changed; what the bridge refuses shows; saved, the fields are the file\'s again', async () => {
    await open('work');
    await type(field('label'), ' Work ');
    await type(field('claude'), 'relative/dir');
    await act1('home-save');
    assert.equal(patches().length, 0, 'a path that is none: not sent');
    assert.match($('[data-home-editor]').textContent!, /A path starting with \/ or ~\//);
    await type(field('claude'), '');
    await type(field('codex'), '/srv/codex');
    await act1('home-save');
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, { name: 'work', label: 'Work', claudeConfigDir: '', codexHome: '/srv/codex' }] }]);
    await answer('PATCH /api/config', { error: { code: 'invalid_params', message: 'orchestrators[1].label: at most 40 characters, on one line' } }, 400);
    assert.equal(field('error').textContent, 'orchestrators[1].label: at most 40 characters, on one line');
    assert.equal(field('label').value, ' Work ', 'what was typed stays');
    await act1('home-save');
    await answer('PATCH /api/config', saved);
    assert.ok(button('home-save').disabled, 'held until the file is read again');
    const after = { ...recorded, rev: 'r2', orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, label: 'Work', claudeConfigDir: '', codexHome: '/srv/codex' } : o)) };
    await answer('GET /api/config', after);
    assert.deepEqual(['label', 'claude', 'codex'].map((f) => field(f).value), ['Work', '', '/srv/codex']);
    assert.equal(field('saved').textContent, 'Saved.');
    assert.ok(!button('home-save').disabled);
    // typing on takes the word back; the next save is over the new rev
    await type(field('label'), 'Work 2');
    assert.equal(container.querySelector('[data-field=saved]'), null);
    await act1('home-save');
    assert.equal(patches()[2].baseRev, 'r2');
    await answer('PATCH /api/config', { ...saved, rev: 'r3' });
    await answer('GET /api/config', { ...after, rev: 'r3' });
  });

  it('saves over the file its fields came from: one read in under it meanwhile is a conflict, not a loss, then the file as it is shows', async () => {
    await open('work');
    await type(field('label'), 'Mine');
    // edited at the PC meanwhile: the bridge's look finds it, the State says so, the sheet reads the file again
    await fire(() => setAppState(withStale(['orchestrators'])));
    const theirs = { ...recorded, rev: 'r9', orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, codexHome: '~/elsewhere' } : o)) };
    await answer('GET /api/config', theirs);
    assert.equal(field('label').value, 'Mine', 'what is typed stays');
    assert.match($('#config-stale').textContent!, /^config\.json changed: the Homes\./);
    await act1('home-save');
    assert.equal(patches()[0].baseRev, recorded.rev, 'the rev its fields came from');
    await answer('PATCH /api/config', { error: { code: 'conflict', message: 'config.json changed on disk since it was read' } }, 409);
    assert.deepEqual(getToasts().map((t) => t.title), ['config.json changed on the PC']);
    await answer('GET /api/config', theirs);
    assert.deepEqual(['label', 'codex'].map((f) => field(f).value), ['', '~/elsewhere'], 'the file as it is now');
    assert.equal(container.querySelector('[data-field=saved]'), null);
    await act1('home-save');
    assert.equal(patches()[1].baseRev, 'r9');
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', { ...theirs, rev: 'r2' });
  });

  it('a save whose read failed: held, read again, and the file as it lands fills the fields (no save over the old rev meanwhile)', async () => {
    await open('work');
    await type(field('label'), 'W');
    await act1('home-save');
    await answer('PATCH /api/config', saved);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await answer('GET /api/config', { error: { code: 'error', message: 'down' } }, 502);
    assert.equal(field('label').value, 'W');
    assert.ok(button('home-save').disabled && button('home-up').disabled && button('home-remove').disabled, 'held: the file as saved isn\'t read yet');
    await act(async () => { vi.advanceTimersByTime(1500); });
    await answer('GET /api/config', { ...recorded, rev: 'r2', orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, label: 'W' } : o)) });
    vi.useRealTimers();
    assert.ok(!button('home-save').disabled && field('label').value === 'W');
    assert.deepEqual(getToasts(), []);
    await act1('home-save');
    assert.equal(patches()[1].baseRev, 'r2', 'on from the file as saved');
    await answer('PATCH /api/config', { ...saved, rev: 'r3' });
    await answer('GET /api/config', { ...recorded, rev: 'r3' });
  });

  it('a move saves what is typed with it, at its new place', async () => {
    await open('work');
    await type(field('label'), 'First');
    await act1('home-up');
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [{ ...work, label: 'First' }, personal] }]);
    await answer('PATCH /api/config', saved);
    const [p, w] = recorded.orchestrators;
    await answer('GET /api/config', { ...recorded, rev: 'r2', orchestrators: [{ ...w, label: 'First' }, p] });
    assert.equal(field('place').textContent, '1 of 2 in the list of Homes');
    assert.ok(button('home-up').disabled && !button('home-down').disabled);
    await act1('home-down');
    assert.deepEqual(patches()[1], { baseRev: 'r2', orchestrators: [personal, { ...work, label: 'First' }] });
    await answer('PATCH /api/config', { ...saved, rev: 'r3' });
    await answer('GET /api/config', { ...recorded, rev: 'r3' });
  });

  it('takes it out after asking, then says it is gone; not a running one, nor the last', async () => {
    await open('personal', withStale([], (s) => { s.orchestrators[0].paneId = 'hl:personal'; }));
    assert.ok(button('home-remove').disabled && button('home-remove').textContent === 'Stop it to take it out');
    await fire(() => $('#btn-home-settings-close').click());
    await open('work');
    await act1('home-remove');
    assert.match(document.body.textContent!, /Take work out of config\.json\?Its directory with its rules \(local\.md\), its to-do list and its session stay on disk/);
    await fire(() => document.querySelector<HTMLElement>('#cf-cancel')!.click());
    assert.equal(patches().length, 0, 'cancelled: nothing sent');
    await act1('home-remove');
    await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal] }]);
    await answer('PATCH /api/config', saved);
    const one = { ...recorded, rev: 'r2', orchestrators: [recorded.orchestrators[0]] };
    await answer('GET /api/config', one);
    assert.equal(container.querySelector('[data-home-editor]'), null);
    assert.match($('#home-settings-gone').textContent!, /^work is no longer in config\.json: it leaves the app when the bridge restarts\./);
    await fire(() => $('#btn-home-settings-close').click());
    await open('personal', withStale([]), one);
    assert.ok(button('home-remove').disabled, 'the only Home stays');
  });

  it('Escape closes it, but not with a confirm over it: that one closes alone, and what was typed stays', async () => {
    const escape = () => fire(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await open('work', withStale(['orchestrators']));
    await type(field('label'), 'Typed');
    for (const ask of [() => act1('home-remove'), () => fire(() => $('#btn-restart-bridge').click())]) {
      await ask();
      assert.ok(document.querySelector('#cf-ok'), 'the confirm is up');
      await escape();
      assert.equal(document.querySelector('#cf-ok'), null, 'the confirm is gone');
      assert.equal(homeSettingsOpen(), 'work', 'the sheet stays');
      assert.equal(field('label').value, 'Typed');
    }
    assert.equal(patches().length + reqs.filter((q) => q.method === 'POST').length, 0, 'nothing was confirmed');
    await fire(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true })); });
    assert.equal(homeSettingsOpen(), 'work', 'an IME’s own Escape is not it');
    await escape();
    assert.equal(homeSettingsOpen(), null, 'with nothing over it, Escape is the sheet’s');
  });

  it('has the banner for what the bridge hasn\'t taken up, with its restart', async () => {
    await open('work', withStale(['orchestrators']));
    assert.match($('#config-stale').textContent!, /^config\.json changed: the Homes\. The bridge takes it up when it restarts\./);
    assert.ok($('#btn-restart-bridge'));
  });

  it('a file that can\'t be edited says why, its fields\' buttons off; a failed read says so', async () => {
    await open('work', withStale([]), { ...recorded, problem: 'config.json isn\'t a regular file (a symlink?): edit it where it lives' });
    assert.ok(button('home-save').disabled && button('home-up').disabled && button('home-remove').disabled);
    assert.match($('#home-settings-note').textContent!, /isn't a regular file/);
    await fire(() => $('#btn-home-settings-close').click());
    setAppState(withStale([]));
    await fire(() => openHomeSettings('work'));
    await answer('GET /api/config', { error: { code: 'error', message: 'boom' } }, 500);
    assert.equal($('#home-settings-note').textContent, 'boom');
    assert.equal(container.querySelector('[data-home-editor]'), null);
  });
});

describe('one more Home', () => {
  it('asks for a name no Home has, sends it after the others, and is that Home\'s settings from then on', async () => {
    await open(null);
    assert.equal(title(), 'Add a Home');
    assert.equal(container.querySelector('.settings-section-title')!.textContent, 'New Home');
    assert.ok(!container.querySelector('[data-action=home-up]') && !container.querySelector('[data-action=home-remove]'), 'no place, nothing to take out yet');
    for (const [name, why] of [['', /Letters, digits/], ['a b', /Letters, digits/], ['work', /There is a Home of that name/]] as const) {
      await type(field('name'), name);
      await act1('home-save');
      assert.match($('[data-home-editor=""]').textContent!, why);
    }
    assert.equal(patches().length, 0);
    await type(field('name'), 'side');
    await type(field('claude'), '~/.config/claude/side');
    assert.equal(button('home-save').textContent, 'Add');
    await act1('home-save');
    const side = { name: 'side', label: '', claudeConfigDir: '~/.config/claude/side', codexHome: '' };
    assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, work, side] }]);
    await answer('PATCH /api/config', saved);
    await answer('GET /api/config', { ...recorded, rev: 'r2', orchestrators: [...recorded.orchestrators, { ...side, label: 'side', otherEnv: [], problem: '' }] });
    assert.equal(title(), 'Home settings · side');
    assert.equal($('[data-home-editor]').dataset.homeEditor, 'side');
    assert.equal(field('name'), null);
    assert.deepEqual([field('claude').value, field('place').textContent, button('home-save').textContent], ['~/.config/claude/side', '3 of 3 in the list of Homes', 'Save']);
    assert.equal(field('saved').textContent, 'Saved.');
  });

  it('added, but the file as saved couldn’t be read yet: it says so, not that the Home is gone, until the read lands', async () => {
    await open(null);
    await type(field('name'), 'side');
    await act1('home-save');
    await answer('PATCH /api/config', saved);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await answer('GET /api/config', { error: { code: 'error', message: 'down' } }, 502);
    assert.equal(title(), 'Home settings · side');
    assert.equal($('#home-settings-reading').textContent, 'Saved. Reading config.json again…');
    assert.ok(!container.querySelector('#home-settings-gone') && !container.querySelector('[data-home-editor]'));
    await act(async () => { vi.advanceTimersByTime(1500); });
    await answer('GET /api/config', { ...recorded, rev: 'r2', orchestrators: [...recorded.orchestrators, { name: 'side', label: 'side', claudeConfigDir: '', codexHome: '', otherEnv: [], problem: '' }] });
    vi.useRealTimers();
    assert.ok(!container.querySelector('#home-settings-reading') && $('[data-home-editor]').dataset.homeEditor === 'side');
    assert.equal(field('place').textContent, '3 of 3 in the list of Homes');
  });

  it('a save whose own read failed after a newer one had landed goes on from that one: no save over the old rev', async () => {
    await open('work');
    await type(field('label'), 'W');
    await act1('home-save');
    await answer('PATCH /api/config', saved);
    await fire(() => setAppState(withStale(['orchestrators']))); // the State moves on while the save's read is out: one more read
    const [own, newer] = reqs.filter((q) => !q.answered);
    assert.ok(own && newer, 'two reads out');
    const after = { ...recorded, rev: 'r2', orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, label: 'W' } : o)) };
    newer.answered = true;
    await act(async () => { newer.answer(200, after); for (let i = 0; i < 20; i++) await Promise.resolve(); });
    own.answered = true;
    await act(async () => { own.answer(502, { error: { code: 'error', message: 'down' } }); for (let i = 0; i < 20; i++) await Promise.resolve(); });
    assert.ok(!button('home-save').disabled && field('saved'), 'saved, and free');
    await act1('home-save');
    assert.equal(patches()[1].baseRev, 'r2', 'on from the file as saved');
    await answer('PATCH /api/config', { ...saved, rev: 'r3' });
    await answer('GET /api/config', { ...after, rev: 'r3' });
  });

  it('a name taken on the PC meanwhile is a conflict: still the sheet for one more', async () => {
    await open(null);
    await type(field('name'), 'side');
    await act1('home-save');
    await answer('PATCH /api/config', { error: { code: 'conflict', message: 'config.json changed on disk since it was read' } }, 409);
    await answer('GET /api/config', { ...recorded, rev: 'r9' });
    assert.equal(title(), 'Add a Home');
    assert.equal(field('name').value, '', 'filled again from the file: make the change again');
  });
});
