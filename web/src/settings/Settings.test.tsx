// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { getToken, setToken } from '../shared/api.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { emit, setAppState, store } from '../shared/store.ts';
import type { AppState, ConfigResponse } from '../types.ts';
import { Modals } from '../app/Modals.tsx';
import { Settings } from './Settings.tsx';
import { SettingsSheet } from './SettingsSheet.tsx';
import { config as recorded, state as recordedState } from '../../test/contract.gen.ts';
import { fire, render } from '../../test/render.ts';

const state = (version: string) => ({ connected: true, herdr: { version, protocol: 22 }, workspaces: [], version: '0.1.0' }) as unknown as AppState;
const withStale = (keys: string[], edit: (s: AppState) => void = () => {}): AppState => {
  const s = structuredClone(recordedState);
  s.configStale = keys;
  edit(s);
  return s;
};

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
const down = { error: { code: 'error', message: 'down' } };
const conflict = { error: { code: 'conflict', message: 'config.json changed on disk since it was read' } };
const notEditable = { error: { code: 'not_editable', message: 'config.json isn\'t a regular file' } };

let container: HTMLElement;
let unmount: (() => Promise<void>) | null = null;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const value = (label: string) =>
  [...container.querySelectorAll('.settings-row')].find((r) => r.querySelector('.settings-row-label')?.textContent === label)
    ?.querySelector('.settings-row-value')?.textContent;
const section = (title: string) => [...container.querySelectorAll('.settings-section')].find((e) => e.firstElementChild?.textContent === title);
const confirm = (id: string) => fire(() => document.querySelector<HTMLElement>(id)!.click());
const escape = () => fire(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
/** Settings (in its sheet with `sheet`) on its General part: it opens on a Desk's, whose read of config.json is let go. */
async function open(onSignedOut = () => {}, sheet = false): Promise<void> {
  const settings = <Settings onSignedOut={onSignedOut} />;
  ({ container, unmount } = await render(<>{sheet ? <SettingsSheet open>{settings}</SettingsSheet> : settings}<Modals /></>));
  for (const q of reqs) q.answered = true;
  await fire(() => $('[data-part=general]').click());
}
/** General with config.json read as `config`. */
async function openRead(config: ConfigResponse = recorded, s = withStale([])): Promise<void> {
  setAppState(s);
  await open();
  await answer('GET /api/config', config);
}

beforeEach(() => {
  localStorage.clear();
  setAppState(null);
  clearToasts();
  store.wsConnected = false;
  reqs = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)), answered: false,
      answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
});
afterEach(async () => {
  await unmount?.();
  unmount = null;
  store.wsConnected = false;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the bridge’s configuration', () => {
  const canary = () => $<HTMLInputElement>('#config-canary');
  const off: ConfigResponse = { ...recorded, canary: false, notifyUrl: null, publicUrl: '', problem: 'config.json isn\'t a regular file (a symlink?): edit it where it lives',
    listen: { host: '127.0.0.1', port: 8390, hostFrom: 'default', portFrom: 'default' } };

  it('shows nothing before the bridge has answered', async () => {
    setAppState(withStale([]));
    await open();
    assert.ok(section('Bridge') === undefined);
  });

  it('shows the bridge’s own keys, ntfy’s address masked', async () => {
    await openRead();
    assert.equal($('#config-note').textContent, 'config.json, the same for every device. ntfy and the address are changed at the PC; ntfy’s address is never shown.');
    assert.ok(canary().checked);
    assert.equal(value('ntfy'), 'https://ntfy.example.net/••••');
    assert.equal($('#config-public-url').textContent, 'https://pc.example.ts.net');
    assert.equal(value('Listens on'), '127.0.0.1:8390 (port from the environment)');
    assert.equal(value('claude-sonnet'), 'claude --model sonnet');
  });

  it('shows no Desk, the other part’s', async () => {
    await openRead();
    assert.ok(section('Bridge') && !section('Desks') && !container.querySelector('[data-desk], [data-desk-editor], #btn-desk-add'));
  });

  it('says what is off', async () => {
    await openRead(off);
    assert.deepEqual(['ntfy', 'Listens on'].map((l) => value(l)), ['Off', '127.0.0.1:8390']);
    assert.equal($('#config-public-url').textContent, 'Not set (Tailscale is found by itself)');
  });

  it('locks a file the app can’t edit, and says why', async () => {
    await openRead(off);
    assert.ok($<HTMLButtonElement>('#btn-public-url').disabled);
    assert.ok(!canary().checked && canary().disabled);
    assert.match($('#config-note').textContent!, /isn't a regular file/);
  });

  describe('after a failed read', () => {
    beforeEach(async () => {
      setAppState(withStale([]));
      await open();
      await answer('GET /api/config', { error: { code: 'error', message: 'boom' } }, 500);
    });

    it('says so in place of its sections', () => {
      assert.equal(value('config.json'), 'boom');
    });

    it('reads nothing when the bridge’s own link to herdr comes back', async () => {
      await fire(() => setAppState(withStale([], (s) => { s.connected = !s.connected; })));
      assert.equal(reqs.filter((q) => !q.answered).length, 0);
    });

    it('reads again once the app’s link to the bridge is back', async () => {
      await fire(() => { store.wsConnected = true; emit(); });
      await answer('GET /api/config', recorded);
      assert.ok(section('Bridge')!.querySelector('#config-canary'));
    });
  });

  describe('the banner of what the bridge hasn’t taken up', () => {
    const restart = () => $<HTMLButtonElement>('#btn-restart-bridge');
    const openStale = (keys = ['orchestrators', 'launch_profiles'], edit?: (s: AppState) => void) => openRead(recorded, withStale(keys, edit));
    const restarted = async (): Promise<void> => {
      store.wsConnected = true; // the link is up when the restart is asked for, as it is in the app
      await openStale();
      await fire(() => restart().click());
      await confirm('#cf-ok');
    };

    for (const [keys, named] of [[['orchestrators', 'launch_profiles'], 'the Desks, the launch profiles'], [['notify_url'], 'ntfy']] as const) {
      it(`names ${named}`, async () => {
        await openStale([...keys]);
        assert.ok($('#config-stale').textContent!.startsWith(`config.json changed: ${named}. The bridge takes it up when it restarts.`));
      });
    }

    it('asks plainly before a restart with nothing mid-turn', async () => {
      await openStale();
      await fire(() => restart().click());
      assert.match(document.body.textContent!, /Restart the bridge\?The Desks that run are resumed on their sessions\. The app reconnects in a few seconds\./);
    });

    it('names the Desk a restart cuts short', async () => {
      await openStale(['notify_url'], (s) => { s.orchestrators[0].headless.status = 'working'; });
      await fire(() => restart().click());
      assert.match(document.body.textContent!, /Personal is in the middle of a turn: it is cut short, and told so\. /);
    });

    it('sends no restart when it is cancelled', async () => {
      await openStale();
      await fire(() => restart().click());
      await confirm('#cf-cancel');
      assert.equal(reqs.filter((q) => q.method === 'POST').length, 0);
    });

    it('says the bridge is restarting once confirmed', async () => {
      await restarted();
      await answer('POST /api/bridge/restart', { ok: true });
      assert.deepEqual(getToasts().map((t) => t.title), ['Restarting the bridge']);
    });

    it('says why a restart was refused', async () => {
      await restarted();
      await answer('POST /api/bridge/restart', { error: { code: 'config_unreadable', message: 'config.json isn\'t a JSON object' } }, 409);
      assert.deepEqual(getToasts().map((t) => [t.title, t.body]), [['Could not restart the bridge', 'config.json isn\'t a JSON object']]);
    });

    it('holds its restart until the link has dropped and come back', async () => {
      await restarted();
      await answer('POST /api/bridge/restart', { ok: true });
      assert.ok(restart().disabled && restart().textContent === 'Restarting…');
      await fire(() => { store.wsConnected = false; emit(); }); // the bridge goes down
      await answer('GET /api/config', down, 502); // the read the drop set off
      assert.ok(restart().disabled, 'still on its way');
      await fire(() => { store.wsConnected = true; emit(); });
      await answer('GET /api/config', recorded);
      assert.ok(!restart().disabled && restart().textContent === 'Restart the bridge…', 'something still to take up: it can be asked again');
    });

    it('goes once nothing waits, the file read again', async () => {
      await openStale();
      await fire(() => setAppState(withStale([])));
      assert.ok(container.querySelector('#config-stale') === null);
      await answer('GET /api/config', { ...recorded, restartNeeded: [] });
    });

    it('closes its restart’s confirm first on Escape, then Settings', async () => {
      setAppState(withStale(['notify_url']));
      location.hash = '#/settings';
      const settle = () => act(() => new Promise<void>((r) => { setTimeout(r, 0); })); // happy-dom's hashchange, on a timer
      await settle();
      await open(() => {}, true);
      await fire(() => restart().click());
      assert.ok(document.querySelector('#cf-ok'));
      await escape();
      await settle();
      assert.ok(document.querySelector('#cf-ok') === null, 'the confirm closes');
      assert.equal(location.hash, '#/settings', 'Settings stays');
      await escape();
      await settle();
      assert.notEqual(location.hash, '#/settings', 'then Escape is the sheet\'s');
    });

    it('has no restart for a changed host or port, the PC’s to restart', async () => {
      setAppState(withStale(['port', 'orchestrators']));
      await open();
      assert.match($('#config-stale').textContent!, /the port, the Desks.*The host or port changed: restart it at the PC\.$/);
      assert.ok(container.querySelector('#btn-restart-bridge') === null);
    });

    it('is not there while nothing waits for a restart', async () => {
      await openRead();
      assert.ok(container.querySelector('#config-stale') === null);
    });
  });

  describe('the periodic check’s switch', () => {
    const saved = { ok: true, rev: 'r2', restartNeeded: ['orchestrators'] };
    const click = () => fire(() => canary().click());
    const held = () => canary().disabled && $<HTMLButtonElement>('#btn-public-url').disabled;
    beforeEach(() => openRead());

    it('saves its key over the file as read', async () => {
      await click();
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, canary: false }]);
    });

    it('holds the form from its save until the file is read again', async () => {
      await click();
      assert.ok(held());
      await answer('PATCH /api/config', saved);
      assert.ok(held(), 'a change now would name the old rev');
      await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
      assert.ok(!canary().checked && !canary().disabled);
    });

    it('saves next over the file as read after its save', async () => {
      await click();
      await answer('PATCH /api/config', saved);
      await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
      await click();
      assert.deepEqual(patches()[1], { baseRev: 'r2', canary: true });
    });

    it('shows the file as it is now after a conflict, to save over', async () => {
      await click();
      await answer('PATCH /api/config', conflict, 409);
      assert.deepEqual(getToasts().map((t) => t.title), ['config.json changed on the PC']);
      await answer('GET /api/config', { ...recorded, rev: 'r9' });
      assert.ok(canary().checked);
      await click();
      assert.equal(patches()[1].baseRev, 'r9');
    });

    it('says another failure, free again at once', async () => {
      await click();
      await answer('PATCH /api/config', notEditable, 409);
      assert.deepEqual(getToasts().map((t) => [t.title, t.body]).at(-1), ['Could not save config.json', 'config.json isn\'t a regular file']);
      assert.ok(!canary().disabled, 'nothing was written');
    });

    it('stays held through a read begun before its save, until its own read', async () => {
      await fire(() => setAppState(withStale(['notify_url']))); // the minute's look: a read begins
      await click(); // …and a save, before it lands
      await answer('GET /api/config', recorded);
      assert.ok(canary().disabled, 'the PATCH is still out');
      await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: ['notify_url'] });
      assert.ok(canary().disabled, 'until the file is read again');
      await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
      assert.ok(!canary().disabled && !canary().checked);
    });

    it('shows a read begun after its save’s own, the older answer dropped', async () => {
      await click();
      await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: [] });
      await fire(() => setAppState(withStale(['notify_url']))); // the State moves on: one more read
      const [first, second] = reqs.filter((q) => !q.answered);
      assert.ok(first && second, 'two reads out');
      await reply(second, { ...recorded, rev: 'r3', canary: false });
      assert.ok(!canary().checked && !canary().disabled, 'the newer read shows, and frees the switch');
      await reply(first, { ...recorded, rev: 'r2' });
      assert.ok(!canary().checked, 'the older one changes nothing');
      await click();
      assert.equal(patches()[1].baseRev, 'r3');
    });

    it('is free after a failed read with no save behind it', async () => {
      await fire(() => setAppState(withStale(['notify_url'])));
      await answer('GET /api/config', down, 502);
      assert.ok(!canary().disabled, 'the file as last read is still what a change goes over');
    });

    describe('after a save whose own read failed', () => {
      const later = (ms = 1500) => act(async () => { vi.advanceTimersByTime(ms); });
      beforeEach(async () => {
        await click();
        await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: [] });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await answer('GET /api/config', down, 502);
      });

      it('stays held, showing the file from before the save', () => {
        assert.ok(canary().disabled && canary().checked);
        assert.equal(reqs.filter((q) => !q.answered).length, 0);
      });

      it('reads again 1.5 s on, as long as it fails', async () => {
        await later();
        await answer('GET /api/config', down, 502);
        assert.ok(canary().disabled);
        await later();
        await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
        assert.ok(!canary().checked && !canary().disabled);
      });

      it('reads no more once one lands', async () => {
        await later();
        await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
        await later(5000);
        assert.equal(reqs.filter((q) => !q.answered).length, 0);
      });

      it('saves next over the file that landed, nothing toasted', async () => {
        await later();
        await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
        await click();
        assert.equal(patches()[1].baseRev, 'r2');
        assert.deepEqual(getToasts(), []);
      });
    });
  });

  describe('the public URL', () => {
    const url = () => $<HTMLInputElement>('#public-url-editor [data-field=public-url]');
    const tap = (action: string) => fire(() => $(`#public-url-editor [data-action=${action}]`).click());
    const type = (text: string): Promise<void> => fire(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(url(), text);
      url().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const saveAs = async (text: string): Promise<void> => {
      await type(text);
      await tap('public-url-save');
    };
    beforeEach(async () => {
      await openRead();
      await fire(() => $('#btn-public-url').click());
    });

    it('is edited in a field under its row, which says where the token goes', () => {
      assert.equal(url().value, 'https://pc.example.ts.net');
      assert.match($('#public-url-editor').textContent!, /Where the Connect phone QR points: the token goes to this address/);
    });

    it('is saved trimmed', async () => {
      await saveAs(' ftp://pc.example ');
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, publicUrl: 'ftp://pc.example' }]);
    });

    it('says in its field why the bridge refused it, what was typed kept', async () => {
      await saveAs('ftp://pc.example');
      await answer('PATCH /api/config', { error: { code: 'invalid_params', message: 'publicUrl: an http(s) address' } }, 400);
      assert.match($('#public-url-editor').textContent!, /publicUrl: an http\(s\) address/);
      assert.equal(url().value, 'ftp://pc.example');
    });

    it('closes its field once saved, showing the new address', async () => {
      await saveAs('https://other.example.ts.net');
      await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: [] });
      await answer('GET /api/config', { ...recorded, rev: 'r2', publicUrl: 'https://other.example.ts.net' });
      assert.ok(!container.querySelector('#public-url-editor') && $('#config-public-url').textContent === 'https://other.example.ts.net');
    });

    it('closes its field on Cancel, nothing sent', async () => {
      await tap('public-url-cancel');
      assert.ok(!container.querySelector('#public-url-editor') && patches().length === 0);
    });

    it('is none when saved empty', async () => {
      await saveAs('');
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, publicUrl: '' }]);
      await answer('PATCH /api/config', { ok: true, rev: 'r3', restartNeeded: [] });
      await answer('GET /api/config', { ...recorded, rev: 'r3', publicUrl: '' });
      assert.equal($('#config-public-url').textContent, 'Not set (Tailscale is found by itself)');
    });
  });

  describe('a launch profile', () => {
    const ed = (n: string) => `[data-profile-editor="${n}"]`;
    const NEW = '[data-profile-new]';
    const argv = (n: string) => `${ed(n)} [data-field=profile-argv]`;
    const tap = (sel: string) => fire(() => $(sel).click());
    const type = (sel: string, text: string): Promise<void> => fire(() => {
      const el = $<HTMLInputElement | HTMLTextAreaElement>(sel);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const edit = (n: string) => tap(`[data-profile="${n}"] [data-action=profile-edit]`);
    const save = (n: string) => tap(`${ed(n)} [data-action=profile-save]`);
    const reread = (launchProfiles: ConfigResponse['launchProfiles'], rev: string) => answer('GET /api/config', { ...recorded, rev, launchProfiles });
    /** The file read again (the State says it changed) with these profiles. */
    const changed = async (launchProfiles: ConfigResponse['launchProfiles'], rev: string, keys = ['launch_profiles']): Promise<void> => {
      await fire(() => setAppState(withStale(keys)));
      await reread(launchProfiles, rev);
    };
    const saveClaude = async (text: string): Promise<void> => {
      await edit('claude');
      await type(argv('claude'), text);
      await save('claude');
    };
    const takeOutSonnet = async (): Promise<void> => {
      await edit('claude-sonnet');
      await tap(`${ed('claude-sonnet')} [data-action=profile-remove]`);
    };
    const addNamed = async (name: string): Promise<void> => {
      await tap('[data-action=profile-add]');
      await type(`${NEW} [data-field=profile-name]`, name);
      await type(`${NEW} [data-field=profile-argv]`, 'gemini\n--yolo');
      await tap(`${NEW} [data-action=profile-save]`);
    };
    beforeEach(() => openRead());

    it('built in opens on its command alone, with nothing to put back', async () => {
      await edit('claude');
      assert.ok(!$(`${ed('claude')} [data-field=profile-name]`) && $<HTMLTextAreaElement>(argv('claude')).value === 'claude');
      assert.ok($(`${ed('claude')} [data-action=profile-remove]`) === null);
    });

    for (const [text, why] of [['', /A command: the program on the first line/], ['claude --model sonnet', /The program alone on the first line/],
      ['claude\n\n--model\nsonnet', /no empty line/], ['claude\n--model\nsonnet\n', /no empty line, at the end either/]] as const) {
      it(`is not sent with the command ${JSON.stringify(text)}`, async () => {
        await saveClaude(text);
        assert.match($(ed('claude')).textContent!, why);
        assert.equal(patches().length, 0);
      });
    }

    it('is saved one argument per line, as typed', async () => {
      await saveClaude('claude\n--model\n sonnet ');
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, launchProfiles: { claude: ['claude', '--model', ' sonnet '] } }]);
    });

    it('is saved over the file its editor opened on', async () => {
      await edit('claude');
      await changed(recorded.launchProfiles, 'r1', ['notify_url']);
      await save('claude');
      assert.equal(patches()[0].baseRev, recorded.rev);
    });

    it('keeps what was typed through a conflict, to save over the file as read again', async () => {
      await saveClaude('claude\n--model\n sonnet ');
      await answer('PATCH /api/config', conflict, 409);
      await reread(recorded.launchProfiles, 'r2');
      assert.equal($<HTMLTextAreaElement>(argv('claude')).value, 'claude\n--model\n sonnet ');
      assert.match($(`${ed('claude')} [data-field=profile-error]`).textContent!, /changed meanwhile: the row above is what it has now, and what you do next goes over that/);
      await type(argv('claude'), 'claude\n--model\nsonnet');
      await save('claude');
      assert.deepEqual(patches()[1], { baseRev: 'r2', launchProfiles: { claude: ['claude', '--model', 'sonnet'] } });
    });

    it('closes once saved, its row showing its command', async () => {
      await saveClaude('claude\n--model\nsonnet');
      await answer('PATCH /api/config', { ok: true, rev: 'r3', restartNeeded: ['launch_profiles'] });
      await reread([{ name: 'claude', argv: ['claude', '--model', 'sonnet'], builtin: false }, recorded.launchProfiles[1]], 'r3');
      assert.ok(!container.querySelector('[data-profile-editor]') && value('claude') === 'claude --model sonnet');
    });

    it('closes on Cancel, nothing sent', async () => {
      await edit('claude');
      await tap(`${ed('claude')} [data-action=profile-cancel]`);
      assert.ok(!container.querySelector('[data-profile-editor]') && patches().length === 0);
    });

    it('built in but set by the file is put back after a word', async () => {
      await changed([{ name: 'claude', argv: ['claude', '--model', 'sonnet'], builtin: false }, recorded.launchProfiles[1]], 'r3');
      await edit('claude');
      assert.equal($(`${ed('claude')} [data-action=profile-remove]`).textContent, 'Put back as built in…');
      await tap(`${ed('claude')} [data-action=profile-remove]`);
      assert.match(document.body.textContent!, /Put claude back as built in\?/);
      await confirm('#cf-ok');
      assert.deepEqual(patches(), [{ baseRev: 'r3', launchProfiles: { claude: null } }]);
    });

    it('of the file’s own is taken out after a word', async () => {
      await takeOutSonnet();
      assert.ok($(`${ed('claude-sonnet')} [data-field=profile-name]`) === null);
      assert.match(document.body.textContent!, /Take claude-sonnet out of config\.json\?/);
      await confirm('#cf-ok');
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, launchProfiles: { 'claude-sonnet': null } }]);
    });

    it('says in its editor why a take-out was refused', async () => {
      await takeOutSonnet();
      await confirm('#cf-ok');
      await answer('PATCH /api/config', notEditable, 409);
      assert.match($(`${ed('claude-sonnet')} [data-field=profile-error]`).textContent!, /isn't a regular file/);
    });

    for (const [name, why] of [['claude', /There is a profile of that name/], ['my tool', /Letters, digits/]] as const) {
      it(`is not added under the name ${JSON.stringify(name)}`, async () => {
        await addNamed(name);
        assert.match($(NEW).textContent!, why);
        assert.equal(patches().length, 0);
      });
    }

    it('is added with any program, its row showing it once saved', async () => {
      await addNamed('my-tool');
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, launchProfiles: { 'my-tool': ['gemini', '--yolo'] } }]);
      await answer('PATCH /api/config', { ok: true, rev: 'r5', restartNeeded: ['launch_profiles'] });
      await reread([...recorded.launchProfiles, { name: 'my-tool', argv: ['gemini', '--yolo'], builtin: false }], 'r5');
      assert.ok(!container.querySelector(NEW) && value('my-tool') === 'gemini --yolo');
    });

    describe('whose command its field can’t show (an argument over two lines, set in the file)', () => {
      const odd = { name: 'odd', argv: ['claude', '--append-system-prompt', 'one\ntwo'], builtin: false };
      const button = (n: string, action: string) => $<HTMLButtonElement>(`${ed(n)} [data-action=${action}]`);

      it('is not saved from here, but can be taken out', async () => {
        await changed([...recorded.launchProfiles, odd], 'r6');
        await edit('odd');
        assert.ok($(`${ed('odd')} [data-field=profile-unshown]`) && button('odd', 'profile-save').disabled && !button('odd', 'profile-remove').disabled);
      });

      it('stays unsaved however the file changes meanwhile', async () => {
        await changed([...recorded.launchProfiles, odd], 'r6');
        await edit('odd');
        await changed([...recorded.launchProfiles, { name: 'odd', argv: ['claude'], builtin: false }], 'r7', ['launch_profiles', 'notify_url']);
        assert.ok(button('odd', 'profile-save').disabled);
      });

      it('includes one with a carriage return, a line’s end to the field', async () => {
        await changed([...recorded.launchProfiles, { name: 'cr', argv: ['claude', 'a\rb'], builtin: false }], 'r8');
        await edit('cr');
        assert.ok($(`${ed('cr')} [data-field=profile-unshown]`) && button('cr', 'profile-save').disabled);
      });
    });
  });
});

describe('General', () => {
  const toggle = () => $<HTMLInputElement>('#toggle-notif');

  it('saves the notification toggle', async () => {
    await open();
    assert.equal(toggle().checked, false);
    await fire(() => toggle().click());
    assert.equal(localStorage.getItem('herdr_notifications'), 'true');
    assert.equal(toggle().checked, true);
    await fire(() => toggle().click());
    assert.equal(localStorage.getItem('herdr_notifications'), 'false');
  });

  it('asks the browser for permission when turned on before it has asked, and only then', async () => {
    const requestPermission = vi.fn(async () => 'granted');
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
    await open();
    assert.equal(value('Permission status'), 'Not asked yet');
    await fire(() => toggle().click());
    assert.equal(requestPermission.mock.calls.length, 1);
    assert.equal(value('Permission status'), 'Allowed');
    assert.equal(localStorage.getItem('herdr_notifications'), 'true');
    await fire(() => toggle().click()); // off
    await fire(() => toggle().click()); // on again: asked already
    assert.equal(requestPermission.mock.calls.length, 1);
  });

  it('turns notifications back off when the browser says no', async () => {
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: async () => 'denied' });
    await open();
    await fire(() => toggle().click());
    assert.equal(value('Permission status'), 'Blocked — change it in the browser settings');
    assert.equal(toggle().checked, false);
    assert.equal(localStorage.getItem('herdr_notifications'), 'false');
  });

  it('drops the token and the State on sign-out, then hands over once', async () => {
    setToken('tok');
    setAppState(state('0.9.5'));
    const onSignedOut = vi.fn();
    await open(onSignedOut);
    await fire(() => $('#btn-clear-token').click());
    assert.equal(getToken(), null);
    assert.equal(localStorage.getItem('herdr_token'), null);
    assert.equal(store.appState, null);
    assert.equal(onSignedOut.mock.calls.length, 1);
  });

  it('shows herdr’s version from each new State', async () => {
    setAppState(state('0.9.5'));
    await open();
    assert.equal(value('herdr version'), '0.9.5 (protocol 22)');
    await fire(() => setAppState(state('0.9.6')));
    assert.equal(value('herdr version'), '0.9.6 (protocol 22)');
  });

  it('shows the newest SW cache, again when a new SW takes over', async () => {
    let keys = ['herdr-yoicks-aaaaaaaa', 'other', 'herdr-yoicks-bbbbbbbb'];
    vi.stubGlobal('caches', { keys: async () => keys });
    const sw = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
    try {
      setAppState(state('0.9.5')); // the bridge's version: 0.1.0
      await open();
      const shown = () => $('#app-version').textContent!;
      assert.match(shown(), /^0\.1\.0 \(dev\) cache bbbbbbbb$/);
      keys = ['herdr-yoicks-bbbbbbbb'];
      await fire(() => sw.dispatchEvent(new Event('controllerchange')));
      assert.match(shown(), /^0\.1\.0 \(dev\) cache bbbbbbbb$/);
      keys = ['herdr-yoicks-cccccccc'];
      await fire(() => sw.dispatchEvent(new Event('controllerchange')));
      assert.match(shown(), /cache cccccccc$/);
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    }
  });
});
