// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act, type ReactNode } from 'react';
import { getToken, setToken } from '../src/api.ts';
import { clearToasts, getToasts } from '../src/notify.ts';
import { emit, setAppState, store } from '../src/store.ts';
import type { AppState, ConfigResponse } from '../src/types.ts';
import { Modals } from '../src/ui/Modals.tsx';
import { Settings } from '../src/ui/Settings.tsx';
import { config as recorded, state as recordedState } from './contract.gen.ts';
import { fire, render as draw } from './render.ts';

const state = (version: string) => ({ connected: true, herdr: { version, protocol: 22 }, workspaces: [], version: '0.1.0' }) as unknown as AppState;
const value = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('.settings-row')].find((r) => r.querySelector('.settings-row-label')?.textContent === label)
    ?.querySelector('.settings-row-value')?.textContent;

// the requests the screen makes, answered by the test (none answered: its config part stays out)
interface Req { method: string; url: string; body: any; answered: boolean; answer: (status: number, body: unknown) => void }
let reqs: Req[];
async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}` === match);
  assert.ok(r, `no open request ${match} (open: ${reqs.filter((q) => !q.answered).map((q) => `${q.method} ${q.url}`).join(', ')})`);
  r.answered = true;
  await act(async () => { r.answer(status, body); for (let i = 0; i < 20; i++) await Promise.resolve(); });
}

/** `node` (Settings in it) on Settings' General part: it opens on a Home's, whose read of config.json is let go. */
async function render(node: ReactNode): Promise<{ container: HTMLElement; unmount: () => Promise<void> }> {
  const r = await draw(node);
  for (const q of reqs) q.answered = true;
  await fire(() => r.container.querySelector<HTMLElement>('[data-part=general]')!.click());
  return r;
}

describe('Settings', () => {
  beforeEach(() => {
    localStorage.clear();
    setAppState(null);
    clearToasts();
    reqs = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
      reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)), answered: false,
        answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  describe('the bridge\'s configuration', () => {
    const withStale = (keys: string[], edit: (s: AppState) => void = () => {}): AppState => {
      const s = structuredClone(recordedState);
      s.configStale = keys;
      edit(s);
      return s;
    };
    const section = (c: HTMLElement, title: string) => [...c.querySelectorAll('.settings-section')].find((e) => e.firstElementChild?.textContent === title);

    it('shows config.json as the bridge gives it: the bridge\'s own keys and the launch profiles, ntfy\'s address masked; no Home (they are the other part)', async () => {
      setAppState(withStale([]));
      const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
      assert.equal(section(container, 'Bridge'), undefined, 'not before the bridge has answered');
      await answer('GET /api/config', recorded);
      assert.ok(section(container, 'Bridge') && !section(container, 'Homes') && !container.querySelector('[data-home], [data-home-editor], #btn-home-add'));
      assert.equal(container.querySelector('#config-note')!.textContent, 'config.json, the same for every device. ntfy and the address are changed at the PC; ntfy’s address is never shown.');
      assert.ok(container.querySelector<HTMLInputElement>('#config-pr-watch')!.checked && container.querySelector<HTMLInputElement>('#config-canary')!.checked);
      assert.equal(value(container, 'ntfy'), 'https://ntfy.example.net/\u2022\u2022\u2022\u2022');
      assert.equal(container.querySelector('#config-public-url')!.textContent, 'https://pc.example.ts.net');
      assert.equal(value(container, 'Listens on'), '127.0.0.1:8390 (port from the environment)');
      assert.equal(value(container, 'claude-sonnet'), 'claude --model sonnet');
      assert.equal(container.querySelector('#config-stale'), null, 'nothing waits for a restart');
      await unmount();
    });

    it('says what is off, and why the file can\'t be edited', async () => {
      setAppState(withStale([]));
      const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
      const off: ConfigResponse = { ...recorded, prWatch: false, canary: false, notifyUrl: null, publicUrl: '', problem: 'config.json isn\'t a regular file (a symlink?): edit it where it lives',
        listen: { host: '127.0.0.1', port: 8390, hostFrom: 'default', portFrom: 'default' } };
      await answer('GET /api/config', off);
      assert.deepEqual(['ntfy', 'Listens on'].map((l) => value(container, l)), ['Off', '127.0.0.1:8390']);
      assert.equal(container.querySelector('#config-public-url')!.textContent, 'Not set (Tailscale is found by itself)');
      assert.ok(container.querySelector<HTMLButtonElement>('#btn-public-url')!.disabled, 'nor the public URL');
      assert.match(container.querySelector('#config-note')!.textContent!, /isn't a regular file/);
      // nothing to save into: the switches are off and locked
      const pr = container.querySelector<HTMLInputElement>('#config-pr-watch')!, canary = container.querySelector<HTMLInputElement>('#config-canary')!;
      assert.ok(!pr.checked && pr.disabled && !canary.checked && canary.disabled);
      await unmount();
    });

    it('a failed read says so in place of the sections, and is made again once the app\'s link is back', async () => {
      setAppState(withStale([]));
      store.wsConnected = false;
      const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
      await answer('GET /api/config', { error: { code: 'error', message: 'boom' } }, 500);
      assert.equal(value(container, 'config.json'), 'boom');
      // the bridge's own link to herdr coming back isn't it
      await fire(() => setAppState(withStale([], (s) => { s.connected = !s.connected; })));
      assert.equal(reqs.filter((q) => !q.answered).length, 0);
      await fire(() => { store.wsConnected = true; emit(); });
      await answer('GET /api/config', recorded);
      assert.ok(section(container, 'Bridge')!.querySelector('#config-pr-watch'));
      store.wsConnected = false;
      await unmount();
    });

    it('what the bridge hasn\'t taken up: named, with its restart; read again when that changes', async () => {
      setAppState(withStale(['pr_watch', 'orchestrators']));
      store.wsConnected = true; // the link is up when the restart is asked for, as it is in the app
      const { container, unmount } = await render(<><Settings onSignedOut={() => {}} /><Modals /></>);
      await answer('GET /api/config', recorded);
      assert.match(container.querySelector('#config-stale')!.textContent!, /^config\.json changed: the PR watch, the Homes\. The bridge takes it up when it restarts\./);
      // nothing mid-turn: a plain question, then the request
      await fire(() => container.querySelector<HTMLElement>('#btn-restart-bridge')!.click());
      assert.match(document.body.textContent!, /Restart the bridge\?The Homes that run are resumed on their sessions\. The app reconnects in a few seconds\./);
      await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
      await answer('POST /api/bridge/restart', { ok: true });
      assert.deepEqual(getToasts().map((t) => t.title), ['Restarting the bridge']);
      // one restart at a time: the button is off until the link has dropped and come back
      const button = () => container.querySelector<HTMLButtonElement>('#btn-restart-bridge')!;
      assert.ok(button().disabled && button().textContent === 'Restarting\u2026');
      await fire(() => { store.wsConnected = false; emit(); }); // the bridge goes down
      await answer('GET /api/config', { error: { code: 'error', message: 'down' } }, 502); // the read the drop set off
      assert.ok(button().disabled, 'still on its way');
      await fire(() => { store.wsConnected = true; emit(); });
      await answer('GET /api/config', recorded); // read again over the new link
      assert.ok(!button().disabled && button().textContent === 'Restart the bridge\u2026', 'back, with something still to take up: it can be asked again');
      store.wsConnected = false;
      // back, with nothing left to take up: the banner goes and the config is read again
      await fire(() => setAppState(withStale([])));
      assert.equal(container.querySelector('#config-stale'), null);
      await answer('GET /api/config', { ...recorded, restartNeeded: [] });
      await unmount();
    });

    it('Escape with the restart\'s confirm up closes that alone: the sheet\'s own Escape waits for no dialog over it', async () => {
      const { SettingsSheet } = await import('../src/ui/SettingsSheet.tsx');
      setAppState(withStale(['pr_watch']));
      location.hash = '#/settings';
      const settle = () => act(() => new Promise<void>((r) => { setTimeout(r, 0); })); // happy-dom's hashchange, on a timer
      await settle();
      const { container, unmount } = await render(<><SettingsSheet open><Settings onSignedOut={() => {}} /></SettingsSheet><Modals /></>);
      try {
        const escape = () => fire(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        await fire(() => container.querySelector<HTMLElement>('#btn-restart-bridge')!.click());
        assert.ok(document.querySelector('#cf-ok'));
        await escape();
        await settle();
        assert.equal(document.querySelector('#cf-ok'), null, 'the confirm closes');
        assert.equal(location.hash, '#/settings', 'Settings stays');
        await escape();
        await settle();
        assert.notEqual(location.hash, '#/settings', 'then Escape is the sheet\'s: it leaves Settings');
      } finally {
        await unmount();
      }
    });

    it('a restart says which Home it cuts short, and a refusal says why', async () => {
      setAppState(withStale(['notify_url'], (s) => { s.orchestrators[0].headless.status = 'working'; }));
      const { container, unmount } = await render(<><Settings onSignedOut={() => {}} /><Modals /></>);
      assert.match(container.querySelector('#config-stale')!.textContent!, /^config\.json changed: ntfy\./);
      await fire(() => container.querySelector<HTMLElement>('#btn-restart-bridge')!.click());
      assert.match(document.body.textContent!, /Personal is in the middle of a turn: it is cut short, and told so\. /);
      await fire(() => document.querySelector<HTMLElement>('#cf-cancel')!.click());
      assert.equal(reqs.filter((q) => q.method === 'POST').length, 0, 'cancelled: nothing sent');
      await fire(() => container.querySelector<HTMLElement>('#btn-restart-bridge')!.click());
      await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
      await answer('POST /api/bridge/restart', { error: { code: 'config_unreadable', message: 'config.json isn\'t a JSON object' } }, 409);
      assert.deepEqual(getToasts().map((t) => [t.title, t.body]), [['Could not restart the bridge', 'config.json isn\'t a JSON object']]);
      await unmount();
    });

    describe('its switches', () => {
      const patches = () => reqs.filter((q) => q.method === 'PATCH').map((q) => q.body);
      const saved = { ok: true, rev: 'r2', restartNeeded: ['orchestrators'] };
      let container: HTMLElement;
      let unmount: () => Promise<void>;
      const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
      async function open(): Promise<void> {
        setAppState(withStale([]));
        ({ container, unmount } = await render(<><Settings onSignedOut={() => {}} /><Modals /></>));
        await answer('GET /api/config', recorded);
      }

      it('a switch saves its key over the file as read, then shows the file again', async () => {
        await open();
        await fire(() => $('#config-pr-watch').click());
        assert.deepEqual(patches(), [{ baseRev: recorded.rev, prWatch: false }]);
        assert.ok($<HTMLInputElement>('#config-canary').disabled, 'one save at a time');
        await answer('PATCH /api/config', saved);
        // still locked until the file is read again: a change now would name the old rev
        assert.ok($<HTMLInputElement>('#config-canary').disabled && $<HTMLInputElement>('#config-pr-watch').disabled);
        await answer('GET /api/config', { ...recorded, rev: 'r2', prWatch: false });
        assert.ok(!$<HTMLInputElement>('#config-pr-watch').checked && !$<HTMLInputElement>('#config-canary').disabled);
        await fire(() => $('#config-canary').click());
        assert.deepEqual(patches()[1], { baseRev: 'r2', canary: false });
        await answer('PATCH /api/config', saved);
        await unmount();
      });

      it('a file changed on the PC meanwhile is shown again, the change not made; another failure is said', async () => {
        await open();
        await fire(() => $('#config-pr-watch').click());
        await answer('PATCH /api/config', { error: { code: 'conflict', message: 'config.json changed on disk since it was read' } }, 409);
        assert.deepEqual(getToasts().map((t) => t.title), ['config.json changed on the PC']);
        await answer('GET /api/config', { ...recorded, rev: 'r9' });
        assert.ok($<HTMLInputElement>('#config-pr-watch').checked, 'as the file has it');
        await fire(() => $('#config-pr-watch').click());
        assert.equal(patches()[1].baseRev, 'r9');
        await answer('PATCH /api/config', { error: { code: 'not_editable', message: 'config.json isn\'t a regular file' } }, 409);
        assert.deepEqual(getToasts().map((t) => [t.title, t.body]).at(-1), ['Could not save config.json', 'config.json isn\'t a regular file']);
        assert.ok(!$<HTMLInputElement>('#config-canary').disabled, 'nothing was written: free again at once');
        await unmount();
      });

      it('a read begun before a save lets nothing go: the switches stay held until the save\'s own read', async () => {
        await open();
        await fire(() => setAppState(withStale(['pr_watch']))); // the minute's look: a read begins
        await fire(() => $('#config-canary').click()); // …and a save, before it lands
        await answer('GET /api/config', recorded);
        assert.ok($<HTMLInputElement>('#config-pr-watch').disabled, 'the PATCH is still out');
        await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: ['pr_watch'] });
        assert.ok($<HTMLInputElement>('#config-pr-watch').disabled, 'until the file is read again');
        await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
        assert.ok(!$<HTMLInputElement>('#config-pr-watch').disabled && !$<HTMLInputElement>('#config-canary').checked);
        await unmount();
      });

      it('a save whose own read fails keeps the switches held and reads again: no change over the old rev, which would read as one made on the PC', async () => {
        await open();
        await fire(() => $('#config-canary').click());
        await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: [] });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await answer('GET /api/config', { error: { code: 'error', message: 'down' } }, 502);
        assert.ok($<HTMLInputElement>('#config-canary').disabled && $<HTMLInputElement>('#config-pr-watch').disabled, 'what shows is from before the save');
        assert.equal(reqs.filter((q) => !q.answered).length, 0);
        await act(async () => { vi.advanceTimersByTime(1500); });
        // …and again while it keeps failing
        await answer('GET /api/config', { error: { code: 'error', message: 'down' } }, 502);
        assert.ok($<HTMLInputElement>('#config-canary').disabled);
        await act(async () => { vi.advanceTimersByTime(1500); });
        await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
        assert.ok(!$<HTMLInputElement>('#config-canary').checked && !$<HTMLInputElement>('#config-canary').disabled && !$<HTMLInputElement>('#config-pr-watch').disabled);
        await act(async () => { vi.advanceTimersByTime(5000); });
        assert.equal(reqs.filter((q) => !q.answered).length, 0, 'read: no more');
        await fire(() => $('#config-pr-watch').click());
        assert.equal(patches()[1].baseRev, 'r2');
        assert.deepEqual(getToasts(), []);
        await answer('PATCH /api/config', saved);
        await unmount();
      });

      it('a read that fails with no save behind it holds nothing', async () => {
        await open();
        await fire(() => setAppState(withStale(['pr_watch'])));
        await answer('GET /api/config', { error: { code: 'error', message: 'down' } }, 502);
        assert.ok(!$<HTMLInputElement>('#config-canary').disabled, 'the file as last read is still what a change goes over');
        await unmount();
      });

      it('the public URL is changed in a field under its row: what the bridge refuses shows there; empty is none', async () => {
        await open();
        assert.equal($('#config-public-url').textContent, 'https://pc.example.ts.net');
        await fire(() => $('#btn-public-url').click());
        const url = () => $<HTMLInputElement>('#public-url-editor [data-field=public-url]');
        const tap = (action: string) => fire(() => $(`#public-url-editor [data-action=${action}]`).click());
        assert.equal(url().value, 'https://pc.example.ts.net');
        assert.match($('#public-url-editor').textContent!, /Where the Connect phone QR points: the token goes to this address/);
        const type = (text: string): Promise<void> => fire(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(url(), text);
          url().dispatchEvent(new Event('input', { bubbles: true }));
        });
        await type(' ftp://pc.example ');
        await tap('public-url-save');
        assert.deepEqual(patches(), [{ baseRev: recorded.rev, publicUrl: 'ftp://pc.example' }]);
        await answer('PATCH /api/config', { error: { code: 'invalid_params', message: 'publicUrl: an http(s) address' } }, 400);
        assert.match($('#public-url-editor').textContent!, /publicUrl: an http\(s\) address/);
        assert.equal(url().value, 'ftp://pc.example', 'still there to change');
        await type('https://other.example.ts.net');
        await tap('public-url-save');
        await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: [] });
        await answer('GET /api/config', { ...recorded, rev: 'r2', publicUrl: 'https://other.example.ts.net' });
        assert.ok(!container.querySelector('#public-url-editor') && $('#config-public-url').textContent === 'https://other.example.ts.net');
        // Cancel sends nothing; empty takes it out
        await fire(() => $('#btn-public-url').click());
        await tap('public-url-cancel');
        assert.ok(!container.querySelector('#public-url-editor') && patches().length === 2);
        await fire(() => $('#btn-public-url').click());
        await type('');
        await tap('public-url-save');
        assert.deepEqual(patches()[2], { baseRev: 'r2', publicUrl: '' });
        await answer('PATCH /api/config', { ok: true, rev: 'r3', restartNeeded: [] });
        await answer('GET /api/config', { ...recorded, rev: 'r3', publicUrl: '' });
        assert.equal($('#config-public-url').textContent, 'Not set (Tailscale is found by itself)');
        await unmount();
      });

      it('a launch profile\'s command is changed under its row, one argument per line as typed; a conflict keeps the draft; one more is added, one of the file\'s taken out, a built-in one put back', async () => {
        await open();
        const ed = (n: string) => `[data-profile-editor="${n}"]`;
        const add = '[data-profile-new]';
        const tap = (sel: string) => fire(() => $(sel).click());
        const type = (sel: string, text: string): Promise<void> => fire(() => {
          const el = $<HTMLInputElement | HTMLTextAreaElement>(sel);
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const reread = (launchProfiles: ConfigResponse['launchProfiles'], rev: string) => answer('GET /api/config', { ...recorded, rev, launchProfiles });
        // a built-in one: its command alone (no name field: a name stays)
        await tap('[data-profile="claude"] [data-action=profile-edit]');
        assert.ok(!$(`${ed('claude')} [data-field=profile-name]`) && $<HTMLTextAreaElement>(`${ed('claude')} [data-field=profile-argv]`).value === 'claude');
        assert.equal($(`${ed('claude')} [data-action=profile-remove]`), null, 'nothing to put back yet');
        // the file moves on meanwhile: the save still goes over the file the editor opened on
        await fire(() => setAppState(withStale(['pr_watch'])));
        await answer('GET /api/config', { ...recorded, rev: 'r1' });
        for (const [text, why] of [['', /A command: the program on the first line/], ['claude --model sonnet', /The program alone on the first line/],
          ['claude\n\n--model\nsonnet', /no empty line/], ['claude\n--model\nsonnet\n', /no empty line, at the end either/]] as const) {
          await type(`${ed('claude')} [data-field=profile-argv]`, text);
          await tap(`${ed('claude')} [data-action=profile-save]`);
          assert.match($(ed('claude')).textContent!, why);
        }
        assert.equal(patches().length, 0, 'refused here: nothing sent');
        await type(`${ed('claude')} [data-field=profile-argv]`, 'claude\n--model\n sonnet ');
        await tap(`${ed('claude')} [data-action=profile-save]`);
        assert.deepEqual(patches(), [{ baseRev: recorded.rev, launchProfiles: { claude: ['claude', '--model', ' sonnet '] } }], 'as typed');
        // changed meanwhile (here, by the read above): the editor stays with what was typed, over the file as read again
        await answer('PATCH /api/config', { error: { code: 'conflict', message: 'config.json changed on disk since it was read' } }, 409);
        await reread(recorded.launchProfiles, 'r2');
        assert.equal($<HTMLTextAreaElement>(`${ed('claude')} [data-field=profile-argv]`).value, 'claude\n--model\n sonnet ');
        assert.match($(`${ed('claude')} [data-field=profile-error]`).textContent!, /changed meanwhile: the row above is what it has now, and what you do next goes over that/);
        await type(`${ed('claude')} [data-field=profile-argv]`, 'claude\n--model\nsonnet');
        await tap(`${ed('claude')} [data-action=profile-save]`);
        assert.deepEqual(patches()[1], { baseRev: 'r2', launchProfiles: { claude: ['claude', '--model', 'sonnet'] } });
        await answer('PATCH /api/config', { ok: true, rev: 'r3', restartNeeded: ['launch_profiles'] });
        await reread([{ name: 'claude', argv: ['claude', '--model', 'sonnet'], builtin: false }, recorded.launchProfiles[1]], 'r3');
        assert.ok(!container.querySelector('[data-profile-editor]') && value(container, 'claude') === 'claude --model sonnet');
        // …put back, after a word
        await tap('[data-profile="claude"] [data-action=profile-edit]');
        assert.equal($(`${ed('claude')} [data-action=profile-remove]`).textContent, 'Put back as built in…');
        await tap(`${ed('claude')} [data-action=profile-remove]`);
        assert.match(document.body.textContent!, /Put claude back as built in\?/);
        await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
        assert.deepEqual(patches()[2], { baseRev: 'r3', launchProfiles: { claude: null } });
        await answer('PATCH /api/config', { ok: true, rev: 'r4', restartNeeded: ['launch_profiles'] });
        await reread(recorded.launchProfiles, 'r4');
        // one of the file's: Take out…; what the bridge refuses shows in the editor
        await tap('[data-profile="claude-sonnet"] [data-action=profile-edit]');
        assert.equal($(`${ed('claude-sonnet')} [data-field=profile-name]`), null);
        await tap(`${ed('claude-sonnet')} [data-action=profile-remove]`);
        assert.match(document.body.textContent!, /Take claude-sonnet out of config\.json\?/);
        await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
        assert.deepEqual(patches()[3], { baseRev: 'r4', launchProfiles: { 'claude-sonnet': null } });
        await answer('PATCH /api/config', { error: { code: 'not_editable', message: 'config.json isn\'t a regular file' } }, 409);
        assert.match($(`${ed('claude-sonnet')} [data-field=profile-error]`).textContent!, /isn't a regular file/);
        await tap(`${ed('claude-sonnet')} [data-action=profile-cancel]`);
        // one more: a name that is taken or no word is refused here; the bridge refuses no program
        await tap('[data-action=profile-add]');
        await type(`${add} [data-field=profile-name]`, 'claude');
        await type(`${add} [data-field=profile-argv]`, 'gemini\n--yolo');
        await tap(`${add} [data-action=profile-save]`);
        assert.match($(add).textContent!, /There is a profile of that name/);
        await type(`${add} [data-field=profile-name]`, 'my tool');
        await tap(`${add} [data-action=profile-save]`);
        assert.match($(add).textContent!, /Letters, digits/);
        await type(`${add} [data-field=profile-name]`, 'my-tool');
        await tap(`${add} [data-action=profile-save]`);
        assert.deepEqual(patches()[4], { baseRev: 'r4', launchProfiles: { 'my-tool': ['gemini', '--yolo'] } });
        await answer('PATCH /api/config', { ok: true, rev: 'r5', restartNeeded: ['launch_profiles'] });
        await reread([...recorded.launchProfiles, { name: 'my-tool', argv: ['gemini', '--yolo'], builtin: false }], 'r5');
        assert.ok(!container.querySelector(add) && value(container, 'my-tool') === 'gemini --yolo');
        // a command the field can't show (an argument over two lines, set in the file): not saved from here, taken out still
        await fire(() => setAppState(withStale(['launch_profiles'])));
        await reread([...recorded.launchProfiles, { name: 'odd', argv: ['claude', '--append-system-prompt', 'one\ntwo'], builtin: false }, { name: 'cr', argv: ['claude', 'a\rb'], builtin: false }], 'r6');
        await tap('[data-profile="odd"] [data-action=profile-edit]');
        assert.ok($(`${ed('odd')} [data-field=profile-unshown]`) && $<HTMLButtonElement>(`${ed('odd')} [data-action=profile-save]`).disabled
          && !$<HTMLButtonElement>(`${ed('odd')} [data-action=profile-remove]`).disabled);
        // …however the file changes meanwhile: the field still holds the command as it opened
        await fire(() => setAppState(withStale(['launch_profiles', 'pr_watch'])));
        await reread([...recorded.launchProfiles, { name: 'odd', argv: ['claude'], builtin: false }], 'r7');
        assert.ok($<HTMLButtonElement>(`${ed('odd')} [data-action=profile-save]`).disabled);
        await tap(`${ed('odd')} [data-action=profile-cancel]`);
        await fire(() => setAppState(withStale(['launch_profiles'])));
        await reread([...recorded.launchProfiles, { name: 'cr', argv: ['claude', 'a\rb'], builtin: false }], 'r8');
        await tap('[data-profile="cr"] [data-action=profile-edit]'); // a carriage return is a line's end to the field
        assert.ok($(`${ed('cr')} [data-field=profile-unshown]`) && $<HTMLButtonElement>(`${ed('cr')} [data-action=profile-save]`).disabled);
        await unmount();
      });

      it('a read begun while the save\'s own is out is the one that counts: the older answer is dropped', async () => {
        await open();
        await fire(() => $('#config-canary').click());
        await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: [] });
        await fire(() => setAppState(withStale(['pr_watch']))); // the State moves on: one more read
        const [first, second] = reqs.filter((q) => !q.answered);
        assert.ok(first && second, 'two reads out');
        second.answered = true;
        await act(async () => { second.answer(200, { ...recorded, rev: 'r3', canary: false, prWatch: false }); for (let i = 0; i < 20; i++) await Promise.resolve(); });
        assert.ok(!$<HTMLInputElement>('#config-pr-watch').checked && !$<HTMLInputElement>('#config-pr-watch').disabled, 'the newer read shows, and frees the switches');
        first.answered = true;
        await act(async () => { first.answer(200, { ...recorded, rev: 'r2', canary: false }); for (let i = 0; i < 20; i++) await Promise.resolve(); });
        assert.ok(!$<HTMLInputElement>('#config-pr-watch').checked, 'the older one changes nothing');
        await fire(() => $('#config-pr-watch').click());
        assert.equal(patches()[1].baseRev, 'r3');
        await answer('PATCH /api/config', saved);
        await unmount();
      });
    });

    it('a changed host or port is the PC\'s to restart: no button', async () => {
      setAppState(withStale(['port', 'orchestrators']));
      const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
      assert.match(container.querySelector('#config-stale')!.textContent!, /the port, the Homes.*The host or port changed: restart it at the PC\.$/);
      assert.equal(container.querySelector('#btn-restart-bridge'), null);
      await unmount();
    });
  });

  it('saves the notification toggle', async () => {
    const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
    const toggle = container.querySelector<HTMLInputElement>('#toggle-notif')!;
    assert.equal(toggle.checked, false);
    await fire(() => toggle.click());
    assert.equal(localStorage.getItem('herdr_notifications'), 'true');
    assert.equal(toggle.checked, true);
    await fire(() => toggle.click());
    assert.equal(localStorage.getItem('herdr_notifications'), 'false');
    await unmount();
  });

  it('asks the browser for permission when turned on before it has asked, and only then', async () => {
    const requestPermission = vi.fn(async () => 'granted');
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
    const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
    assert.equal(value(container, 'Permission status'), 'Not asked yet');
    await fire(() => container.querySelector<HTMLInputElement>('#toggle-notif')!.click());
    assert.equal(requestPermission.mock.calls.length, 1);
    assert.equal(value(container, 'Permission status'), 'Allowed');
    assert.equal(localStorage.getItem('herdr_notifications'), 'true');
    await fire(() => container.querySelector<HTMLInputElement>('#toggle-notif')!.click()); // off
    await fire(() => container.querySelector<HTMLInputElement>('#toggle-notif')!.click()); // on again: asked already
    assert.equal(requestPermission.mock.calls.length, 1);
    await unmount();
  });

  it('turns itself back off when the browser says no', async () => {
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: async () => 'denied' });
    const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
    const toggle = container.querySelector<HTMLInputElement>('#toggle-notif')!;
    await fire(() => toggle.click());
    assert.equal(value(container, 'Permission status'), 'Blocked — change it in the browser settings');
    assert.equal(toggle.checked, false);
    assert.equal(localStorage.getItem('herdr_notifications'), 'false');
    await unmount();
  });

  it('signs out: drops the token and the State, then hands over once', async () => {
    setToken('tok');
    setAppState(state('0.9.5'));
    const onSignedOut = vi.fn();
    const { container, unmount } = await render(<Settings onSignedOut={onSignedOut} />);
    await fire(() => container.querySelector<HTMLElement>('#btn-clear-token')!.click());
    assert.equal(getToken(), null);
    assert.equal(localStorage.getItem('herdr_token'), null);
    assert.equal(store.appState, null);
    assert.equal(onSignedOut.mock.calls.length, 1);
    await unmount();
  });

  it('re-renders on a new State', async () => {
    setAppState(state('0.9.5'));
    const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
    assert.equal(value(container, 'herdr version'), '0.9.5 (protocol 22)');
    await fire(() => setAppState(state('0.9.6')));
    assert.equal(value(container, 'herdr version'), '0.9.6 (protocol 22)');
    await unmount();
  });

  it("shows the newest SW cache, again when a new SW takes over", async () => {
    let keys = ['herdr-yoicks-aaaaaaaa', 'other', 'herdr-yoicks-bbbbbbbb'];
    vi.stubGlobal('caches', { keys: async () => keys });
    const sw = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
    setAppState(state('0.9.5')); // the bridge's version: 0.1.0
    const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
    const shown = () => container.querySelector('#app-version')!.textContent;
    assert.match(shown()!, /^0\.1\.0 \(dev\) cache bbbbbbbb$/);
    keys = ['herdr-yoicks-bbbbbbbb'];
    await fire(() => sw.dispatchEvent(new Event('controllerchange')));
    assert.match(shown()!, /^0\.1\.0 \(dev\) cache bbbbbbbb$/);
    keys = ['herdr-yoicks-cccccccc'];
    await fire(() => sw.dispatchEvent(new Event('controllerchange')));
    assert.match(shown()!, /cache cccccccc$/);
    await unmount();
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  });
});
