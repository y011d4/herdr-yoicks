// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { getToken, setToken } from '../src/api.ts';
import { clearToasts, getToasts } from '../src/notify.ts';
import { emit, setAppState, store } from '../src/store.ts';
import type { AppState, ConfigResponse } from '../src/types.ts';
import { Modals } from '../src/ui/Modals.tsx';
import { Settings } from '../src/ui/Settings.tsx';
import { config as recorded, state as recordedState } from './contract.gen.ts';
import { fire, render } from './render.ts';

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
  afterEach(() => { vi.unstubAllGlobals(); });

  describe('the bridge\'s configuration', () => {
    const withStale = (keys: string[], edit: (s: AppState) => void = () => {}): AppState => {
      const s = structuredClone(recordedState);
      s.configStale = keys;
      edit(s);
      return s;
    };
    const section = (c: HTMLElement, title: string) => [...c.querySelectorAll('.settings-section')].find((e) => e.firstElementChild?.textContent === title);

    it('shows config.json as the bridge gives it: the Homes, the bridge\'s own, the launch profiles; ntfy\'s address masked', async () => {
      setAppState(withStale([]));
      const { container, unmount } = await render(<Settings onSignedOut={() => {}} />);
      assert.equal(section(container, 'Homes'), undefined, 'not before the bridge has answered');
      await answer('GET /api/config', recorded);
      assert.equal(section(container, 'Homes')!.querySelector('[data-home=personal]')!.textContent, 'Personal personalEditthe default account');
      const work = section(container, 'Homes')!.querySelector('[data-home=work]')!.textContent!;
      assert.match(work, /^workEdit~\/\.config\/claude\/workCodex home ~\/\.config\/codex\/workenv GH_HOSTits CLAUDE_CONFIG_DIR isn't a directory \(yet\)$/);
      assert.ok(container.querySelector<HTMLInputElement>('#config-pr-watch')!.checked && container.querySelector<HTMLInputElement>('#config-canary')!.checked);
      assert.equal(value(container, 'ntfy'), 'https://ntfy.example.net/\u2022\u2022\u2022\u2022');
      assert.equal(value(container, 'Public URL'), 'https://pc.example.ts.net');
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
      assert.deepEqual(['ntfy', 'Public URL', 'Listens on'].map((l) => value(container, l)), ['Off', 'Not set (Tailscale is found by itself)', '127.0.0.1:8390']);
      assert.match(container.querySelector('#config-note')!.textContent!, /isn't a regular file/);
      // nothing to save into: the switches are off and locked, no Home can be edited or added
      const pr = container.querySelector<HTMLInputElement>('#config-pr-watch')!, canary = container.querySelector<HTMLInputElement>('#config-canary')!;
      assert.ok(!pr.checked && pr.disabled && !canary.checked && canary.disabled);
      assert.ok(!container.querySelector('[data-action=home-edit]') && !container.querySelector('#btn-home-add'));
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
      assert.ok(section(container, 'Homes'));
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

    describe('its form', () => {
      const patches = () => reqs.filter((q) => q.method === 'PATCH').map((q) => q.body);
      const saved = { ok: true, rev: 'r2', restartNeeded: ['orchestrators'] };
      const type = (el: HTMLInputElement, text: string): Promise<void> => fire(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      // the recorded file's Homes, as the form sends them (a label that is the name's stand-in is none)
      const personal = { name: 'personal', label: 'Personal', claudeConfigDir: '', codexHome: '' };
      const work = { name: 'work', label: '', claudeConfigDir: '~/.config/claude/work', codexHome: '~/.config/codex/work' };
      let container: HTMLElement;
      let unmount: () => Promise<void>;
      const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
      const field = (home: string, name: string) => $<HTMLInputElement>(`[data-home-editor="${home}"] [data-field=${name}]`);
      const act1 = (home: string, action: string) => fire(() => $(`[data-home-editor="${home}"] [data-action=${action}]`).click());
      async function open(edit: (s: AppState) => void = () => {}): Promise<void> {
        setAppState(withStale([], (s) => { s.orchestrators[0].paneId = null; edit(s); })); // none running, unless the test says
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
        await unmount();
      });

      it('a Home\'s Edit opens its fields under its row; Save sends every Home, that one changed', async () => {
        await open();
        await fire(() => $('[data-home=work] [data-action=home-edit]').click());
        assert.equal(field('work', 'name'), null, 'its name stays');
        assert.deepEqual(['label', 'claude', 'codex'].map((f) => field('work', f).value), ['', '~/.config/claude/work', '~/.config/codex/work']);
        await type(field('work', 'label'), ' Work ');
        await type(field('work', 'claude'), 'relative/dir');
        await act1('work', 'home-save');
        assert.equal(patches().length, 0, 'a path that is none: not sent');
        assert.match($('[data-home-editor=work]').textContent!, /A path starting with \/ or ~\//);
        await type(field('work', 'claude'), '');
        await type(field('work', 'codex'), '/srv/codex');
        await act1('work', 'home-save');
        assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, { name: 'work', label: 'Work', claudeConfigDir: '', codexHome: '/srv/codex' }] }]);
        // what the bridge refuses shows in the editor, which stays
        await answer('PATCH /api/config', { error: { code: 'invalid_params', message: 'orchestrators[1].label: at most 40 characters, on one line' } }, 400);
        assert.equal(field('work', 'error').textContent, 'orchestrators[1].label: at most 40 characters, on one line');
        await act1('work', 'home-save');
        await answer('PATCH /api/config', saved);
        assert.equal(container.querySelector('[data-home-editor]'), null, 'saved: closed');
        await answer('GET /api/config', recorded);
        // Cancel sends nothing
        await fire(() => $('[data-home=personal] [data-action=home-edit]').click());
        await act1('personal', 'home-cancel');
        assert.ok(!container.querySelector('[data-home-editor]') && patches().length === 2);
        await unmount();
      });

      it('an editor saves over the file it was opened on: one read in under it meanwhile is a conflict, not a loss', async () => {
        await open();
        await fire(() => $('[data-home=work] [data-action=home-edit]').click());
        await type(field('work', 'label'), 'Mine');
        // edited at the PC meanwhile: the bridge's look finds it, the State says so, Settings reads the file again
        await fire(() => setAppState(withStale(['orchestrators'], (s) => { s.orchestrators[0].paneId = null; })));
        await answer('GET /api/config', { ...recorded, rev: 'r9', orchestrators: recorded.orchestrators.map((o) => (o.name === 'work' ? { ...o, codexHome: '~/elsewhere' } : o)) });
        assert.equal(field('work', 'label').value, 'Mine', 'what is typed stays');
        await act1('work', 'home-save');
        assert.equal(patches()[0].baseRev, recorded.rev, 'the rev its fields came from');
        await answer('PATCH /api/config', { error: { code: 'conflict', message: 'config.json changed on disk since it was read' } }, 409);
        assert.deepEqual(getToasts().map((t) => t.title), ['config.json changed on the PC']);
        assert.equal(container.querySelector('[data-home-editor]'), null);
        await answer('GET /api/config', { ...recorded, rev: 'r9' });
        await unmount();
      });

      it('an editor already behind the file stays behind when a switch is saved: its own save is still a conflict', async () => {
        await open();
        await fire(() => $('[data-home=work] [data-action=home-edit]').click());
        await fire(() => setAppState(withStale(['orchestrators'], (s) => { s.orchestrators[0].paneId = null; }))); // an edit at the PC, read in
        await answer('GET /api/config', { ...recorded, rev: 'r9' });
        await fire(() => $('#config-canary').click()); // over r9
        assert.equal(patches()[0].baseRev, 'r9');
        await answer('PATCH /api/config', { ok: true, rev: 'r10', restartNeeded: [] });
        await answer('GET /api/config', { ...recorded, rev: 'r10', canary: false });
        await act1('work', 'home-save');
        assert.equal(patches()[1].baseRev, recorded.rev, 'still the rev its fields came from');
        await answer('PATCH /api/config', { error: { code: 'conflict', message: 'config.json changed on disk since it was read' } }, 409);
        await unmount();
      });

      it('a read begun before a save lets nothing go: the form stays held until the save\'s own read', async () => {
        await open();
        await fire(() => setAppState(withStale(['pr_watch'], (s) => { s.orchestrators[0].paneId = null; }))); // the minute's look: a read begins
        await fire(() => $('#config-canary').click()); // …and a save, before it lands
        await answer('GET /api/config', recorded);
        assert.ok($<HTMLInputElement>('#config-pr-watch').disabled && $<HTMLButtonElement>('#btn-home-add').disabled
          && $<HTMLButtonElement>('[data-home=work] [data-action=home-edit]').disabled, 'the PATCH is still out');
        await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: ['pr_watch'] });
        assert.ok($<HTMLInputElement>('#config-pr-watch').disabled, 'until the file is read again');
        await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
        assert.ok(!$<HTMLInputElement>('#config-pr-watch').disabled && !$<HTMLButtonElement>('#btn-home-add').disabled);
        await unmount();
      });

      it('a switch flipped while an editor is open leaves it as it is, on the new rev', async () => {
        await open();
        await fire(() => $('[data-home=work] [data-action=home-edit]').click());
        await type(field('work', 'label'), 'Typed');
        await fire(() => $('#config-canary').click());
        assert.ok($<HTMLButtonElement>('[data-home-editor=work] [data-action=home-save]').disabled, 'no save over the old rev meanwhile');
        await answer('PATCH /api/config', { ok: true, rev: 'r2', restartNeeded: [] });
        await answer('GET /api/config', { ...recorded, rev: 'r2', canary: false });
        assert.equal(field('work', 'label').value, 'Typed');
        await act1('work', 'home-save');
        assert.deepEqual(patches()[1], { baseRev: 'r2', orchestrators: [personal, { ...work, label: 'Typed' }] });
        await answer('PATCH /api/config', saved);
        await unmount();
      });

      it('a move saves what is typed with it', async () => {
        await open();
        await fire(() => $('[data-home=work] [data-action=home-edit]').click());
        await type(field('work', 'label'), 'First');
        await act1('work', 'home-up');
        assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [{ ...work, label: 'First' }, personal] }]);
        await answer('PATCH /api/config', saved);
        assert.equal(container.querySelector('[data-home-editor]'), null, 'its own save: closed');
        await unmount();
      });

      it('Add a Home asks for a name no Home has, and sends it after the others', async () => {
        await open();
        await fire(() => $('#btn-home-add').click());
        for (const [name, why] of [['', /Letters, digits/], ['a b', /Letters, digits/], ['work', /There is a Home of that name/]] as const) {
          await type(field('', 'name'), name);
          await act1('', 'home-save');
          assert.match($('[data-home-editor=""]').textContent!, why);
        }
        assert.equal(patches().length, 0);
        await type(field('', 'name'), 'side');
        await type(field('', 'claude'), '~/.config/claude/side');
        await act1('', 'home-save');
        assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [personal, work, { name: 'side', label: '', claudeConfigDir: '~/.config/claude/side', codexHome: '' }] }]);
        await answer('PATCH /api/config', saved);
        await unmount();
      });

      it('moves a Home up or down, and takes one out after asking; not a running one, nor the last', async () => {
        await open((s) => { s.orchestrators[0].paneId = 'hl:personal'; });
        await fire(() => $('[data-home=work] [data-action=home-edit]').click());
        assert.ok($<HTMLButtonElement>('[data-home-editor=work] [data-action=home-down]').disabled, 'the last one');
        await act1('work', 'home-up');
        assert.deepEqual(patches(), [{ baseRev: recorded.rev, orchestrators: [work, personal] }]);
        await answer('PATCH /api/config', saved);
        await answer('GET /api/config', recorded);
        // personal runs: it must stop first
        await fire(() => $('[data-home=personal] [data-action=home-edit]').click());
        const out = $<HTMLButtonElement>('[data-home-editor=personal] [data-action=home-remove]');
        assert.ok(out.disabled && out.textContent === 'Stop it to take it out');
        await act1('personal', 'home-cancel');
        await fire(() => $('[data-home=work] [data-action=home-edit]').click());
        await act1('work', 'home-remove');
        assert.match(document.body.textContent!, /Take work out of config\.json\?Its directory with its rules \(local\.md\), its to-do list and its session stay on disk/);
        await fire(() => document.querySelector<HTMLElement>('#cf-cancel')!.click());
        assert.equal(patches().length, 1, 'cancelled: nothing sent');
        await act1('work', 'home-remove');
        await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
        assert.deepEqual(patches()[1], { baseRev: recorded.rev, orchestrators: [personal] });
        await answer('PATCH /api/config', saved);
        await answer('GET /api/config', { ...recorded, orchestrators: [recorded.orchestrators[0]] });
        await fire(() => $('[data-home=personal] [data-action=home-edit]').click());
        assert.ok($<HTMLButtonElement>('[data-home-editor=personal] [data-action=home-remove]').disabled, 'the only Home stays');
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
