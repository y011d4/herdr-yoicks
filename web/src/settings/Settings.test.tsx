// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { beforeEach, describe, it, vi } from 'vitest';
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
import { Modals } from '../app/Modals.tsx';
import { openSettings, settingsDesk, settingsFieldAsked } from '../app/nav.ts';
import { getToken, setToken } from '../shared/api.ts';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { getToasts } from '../shared/notify.ts';
import { emit, setAppState, store } from '../shared/store.ts';
import type { AppState, ConfigResponse } from '../types.ts';
import { Settings } from './Settings.tsx';
import { SettingsSheet } from './SettingsSheet.tsx';

settingsTests(false); // happy-dom's width: a PC's

const state = (version: string) =>
  ({ connected: true, herdr: { version, protocol: 22 }, workspaces: [], version: '0.1.0' }) as unknown as AppState;
const withStale = (keys: string[], edit: (s: AppState) => void = () => {}): AppState =>
  stateWith((s) => {
    s.configStale = keys;
    edit(s);
  });
const notEditable = fail('not_editable', "config.json isn't a regular file");
const value = (label: string) =>
  [...container.querySelectorAll('.settings-row')]
    .find((r) => r.querySelector('.settings-row-label')?.textContent === label)
    ?.querySelector('.settings-row-value')?.textContent;
const section = (title: string) =>
  [...container.querySelectorAll('.settings-section')].find((e) => e.firstElementChild?.textContent === title);
/** Settings (in its sheet with `sheet`) on its General part: it opens on a Desk's, whose read of config.json is let go. */
async function open(onSignedOut = () => {}, sheet = false): Promise<void> {
  const settings = <Settings onSignedOut={onSignedOut} />;
  await draw(
    <>
      {sheet ? <SettingsSheet open>{settings}</SettingsSheet> : settings}
      <Modals />
    </>,
  );
  for (const q of reqs) q.answered = true;
  await tap('[data-part=general]');
}
/** General with config.json read as `config`. */
async function openRead(config: ConfigResponse = recorded, s = withStale([])): Promise<void> {
  setAppState(s);
  await open();
  await answer('GET /api/config', config);
}

beforeEach(() => {
  setAppState(null);
  store.wsConnected = false;
});

describe('the bridge’s configuration', () => {
  const canary = () => $<HTMLInputElement>('#config-canary');
  const r2 = { ...recorded, rev: 'r2', canary: false };

  it('shows nothing before the bridge has answered', async () => {
    setAppState(withStale([]));
    await open();
    assert.ok(section('Bridge') === undefined);
  });

  describe('as read', () => {
    beforeEach(() => openRead());

    it('says where its keys are set, ntfy’s address never shown', () => {
      assert.equal(
        text('#config-note'),
        'config.json, the same for every device. ntfy and the address are changed at the PC; ntfy’s address is never shown.',
      );
    });
    it('shows its own keys, ntfy’s address masked', () => {
      assert.deepEqual(
        [canary().checked, text('#config-public-url'), ...['ntfy', 'Listens on', 'claude-sonnet'].map((l) => value(l))],
        [
          true,
          'https://pc.example.ts.net',
          'https://ntfy.example.net/••••',
          '127.0.0.1:8390 (port from the environment)',
          'claude --model sonnet',
        ],
      );
    });
    it('shows no Desk, the other part’s', () =>
      assert.ok(section('Bridge') && !section('Desks') && !shown('[data-desk], [data-desk-editor], #btn-desk-add')));
    it('has no banner while nothing waits for a restart', () => assert.ok(!shown('#config-stale')));
  });

  describe('with what is off, in a file the app can’t edit', () => {
    beforeEach(() =>
      openRead({
        ...recorded,
        canary: false,
        notifyUrl: null,
        publicUrl: '',
        problem: "config.json isn't a regular file (a symlink?): edit it where it lives",
        listen: { host: '127.0.0.1', port: 8390, hostFrom: 'default', portFrom: 'default' },
      }),
    );

    it('says what is off', () => {
      assert.deepEqual(
        [value('ntfy'), value('Listens on'), text('#config-public-url')],
        ['Off', '127.0.0.1:8390', 'Not set (Tailscale is found by itself)'],
      );
    });
    it('locks it', () =>
      assert.ok($<HTMLButtonElement>('#btn-public-url').disabled && !canary().checked && canary().disabled));
    it('says why', () => assert.match(text('#config-note')!, /isn't a regular file/));
  });

  describe('after a failed read', () => {
    beforeEach(async () => {
      setAppState(withStale([]));
      await open();
      await answer('GET /api/config', fail('error', 'boom'), 500);
    });

    it('says so in place of its sections', () => assert.equal(value('config.json'), 'boom'));

    it('reads nothing when the bridge’s own link to herdr comes back', async () => {
      await fire(() =>
        setAppState(
          withStale([], (s) => {
            s.connected = !s.connected;
          }),
        ),
      );
      assert.equal(pending().length, 0);
    });

    it('reads again once the app’s link to the bridge is back', async () => {
      await fire(() => {
        store.wsConnected = true;
        emit();
      });
      await answer('GET /api/config', recorded);
      assert.ok(section('Bridge')!.querySelector('#config-canary'));
    });
  });

  describe('the banner of what the bridge hasn’t taken up', () => {
    const restart = () => $<HTMLButtonElement>('#btn-restart-bridge');
    const openStale = (keys = ['orchestrators', 'launch_profiles'], edit?: (s: AppState) => void) =>
      openRead(recorded, withStale(keys, edit));
    const asked = async (keys?: string[], edit?: (s: AppState) => void): Promise<void> => {
      await openStale(keys, edit);
      await tap('#btn-restart-bridge');
    };
    const restarted = async (): Promise<void> => {
      store.wsConnected = true; // the link is up when the restart is asked for, as it is in the app
      await asked();
      await confirm('#cf-ok');
    };

    it.each([
      ['the Desks, the launch profiles', ['orchestrators', 'launch_profiles']],
      ['ntfy', ['notify_url']],
    ])('names %s', async (named, keys) => {
      await openStale(keys);
      assert.ok(
        text('#config-stale')!.startsWith(`config.json changed: ${named}. The bridge takes it up when it restarts.`),
      );
    });

    it.each([
      [
        'asks plainly before a restart with nothing mid-turn',
        () => {},
        /Restart the bridge\?The Desks that run are resumed on their sessions\. The app reconnects in a few seconds\./,
      ],
      [
        'names the Desk a restart cuts short',
        (s: AppState) => {
          s.orchestrators[0].headless.status = 'working';
        },
        /Personal is in the middle of a turn: it is cut short, and told so\. /,
      ],
    ])('%s', async (_, edit, said) => {
      await asked(['notify_url'], edit);
      assert.match(document.body.textContent!, said);
    });

    it('sends no restart when it is cancelled', async () => {
      await asked();
      await confirm('#cf-cancel');
      assert.equal(reqs.filter((q) => q.method === 'POST').length, 0);
    });

    it.each([
      [
        'says the bridge is restarting once confirmed',
        { ok: true },
        200,
        ['Restarting the bridge', 'The app reconnects in a few seconds'],
      ],
      [
        'says why a restart was refused',
        fail('config_unreadable', "config.json isn't a JSON object"),
        409,
        ['Could not restart the bridge', "config.json isn't a JSON object"],
      ],
    ])('%s', async (_, body, status, toast) => {
      await restarted();
      await answer('POST /api/bridge/restart', body, status);
      assert.deepEqual(
        getToasts().map((t) => [t.title, t.body]),
        [toast],
      );
    });

    it('holds its restart until the link has dropped and come back', async () => {
      await restarted();
      await answer('POST /api/bridge/restart', { ok: true });
      assert.ok(restart().disabled && restart().textContent === 'Restarting…');
      await fire(() => {
        store.wsConnected = false;
        emit();
      }); // the bridge goes down
      await answer('GET /api/config', down, 502); // the read the drop set off
      assert.ok(restart().disabled, 'still on its way');
      await fire(() => {
        store.wsConnected = true;
        emit();
      });
      await answer('GET /api/config', recorded);
      assert.ok(
        !restart().disabled && restart().textContent === 'Restart the bridge…',
        'something still to take up: it can be asked again',
      );
    });

    it('goes once nothing waits, the file read again', async () => {
      await openStale();
      await fire(() => setAppState(withStale([])));
      assert.ok(!shown('#config-stale'));
      await answer('GET /api/config', { ...recorded, restartNeeded: [] });
    });

    it('closes its restart’s confirm first on Escape, then Settings', async () => {
      setAppState(withStale(['notify_url']));
      location.hash = '#/settings';
      await hashSettled();
      await open(() => {}, true);
      await tap('#btn-restart-bridge');
      assert.ok(document.querySelector('#cf-ok'));
      await escape();
      await hashSettled();
      assert.ok(document.querySelector('#cf-ok') === null, 'the confirm closes');
      assert.equal(location.hash, '#/settings', 'Settings stays');
      await escape();
      await hashSettled();
      assert.notEqual(location.hash, '#/settings', "then Escape is the sheet's");
    });

    it('has no restart for a changed host or port, the PC’s to restart', async () => {
      setAppState(withStale(['port', 'orchestrators']));
      await open();
      assert.match(text('#config-stale')!, /the port, the Desks.*The host or port changed: restart it at the PC\.$/);
      assert.ok(!shown('#btn-restart-bridge'));
    });
  });

  describe('the periodic check’s switch', () => {
    const click = () => fire(() => canary().click());
    const held = () => canary().disabled && $<HTMLButtonElement>('#btn-public-url').disabled;
    beforeEach(() => openRead());

    it('is free after a failed read with no save behind it', async () => {
      await fire(() => setAppState(withStale(['notify_url'])));
      await answer('GET /api/config', down, 502);
      assert.ok(!canary().disabled, 'the file as last read is still what a change goes over');
    });

    it('stays held through a read begun before its save, until its own read', async () => {
      await fire(() => setAppState(withStale(['notify_url']))); // the minute's look: a read begins
      await click(); // …and a save, before it lands
      await answer('GET /api/config', recorded);
      assert.ok(canary().disabled, 'the PATCH is still out');
      await answer('PATCH /api/config', savedAt());
      assert.ok(canary().disabled, 'until the file is read again');
      await answer('GET /api/config', r2);
      assert.ok(!canary().disabled && !canary().checked);
    });

    describe('switched', () => {
      beforeEach(click);

      it('saves its key over the file as read', () =>
        assert.deepEqual(patches(), [{ baseRev: recorded.rev, canary: false }]));

      it('holds the form from its save until the file is read again', async () => {
        assert.ok(held());
        await answer('PATCH /api/config', savedAt());
        assert.ok(held(), 'a change now would name the old rev');
        await answer('GET /api/config', r2);
        assert.ok(!canary().checked && !canary().disabled);
      });

      it('saves next over the file as read after its save', async () => {
        await saved(r2);
        await click();
        assert.deepEqual(patches()[1], { baseRev: 'r2', canary: true });
      });

      it('shows the file as it is now after a conflict, to save over', async () => {
        await answer('PATCH /api/config', conflict, 409);
        assert.deepEqual(
          getToasts().map((t) => t.title),
          ['config.json changed on the PC'],
        );
        await answer('GET /api/config', { ...recorded, rev: 'r9' });
        assert.ok(canary().checked);
        await click();
        assert.equal(patches()[1].baseRev, 'r9');
      });

      it('says another failure, free again at once', async () => {
        await answer('PATCH /api/config', notEditable, 409);
        assert.deepEqual(
          getToasts()
            .map((t) => [t.title, t.body])
            .at(-1),
          ['Could not save config.json', "config.json isn't a regular file"],
        );
        assert.ok(!canary().disabled, 'nothing was written');
      });

      it('shows a read begun after its save’s own, the older answer dropped', async () => {
        await answer('PATCH /api/config', savedAt());
        await fire(() => setAppState(withStale(['notify_url']))); // the State moves on: one more read
        const [first, second] = pending();
        assert.ok(first && second, 'two reads out');
        await reply(second, { ...recorded, rev: 'r3', canary: false });
        assert.ok(!canary().checked && !canary().disabled, 'the newer read shows, and frees the switch');
        await reply(first, { ...recorded, rev: 'r2' });
        assert.ok(!canary().checked, 'the older one changes nothing');
        await click();
        assert.equal(patches()[1].baseRev, 'r3');
      });
    });

    describe('after a save whose own read failed', () => {
      const later = (ms = 1500) =>
        act(async () => {
          vi.advanceTimersByTime(ms);
        });
      beforeEach(async () => {
        await click();
        await answer('PATCH /api/config', savedAt());
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await answer('GET /api/config', down, 502);
      });

      it('stays held, showing the file from before the save', () => {
        assert.ok(canary().disabled && canary().checked);
        assert.equal(pending().length, 0);
      });

      it('reads again 1.5 s on, as long as it fails', async () => {
        await later();
        await answer('GET /api/config', down, 502);
        assert.ok(canary().disabled);
        await later();
        await answer('GET /api/config', r2);
        assert.ok(!canary().checked && !canary().disabled);
      });

      describe('once one lands', () => {
        beforeEach(async () => {
          await later();
          await answer('GET /api/config', r2);
        });

        it('reads no more', async () => {
          await later(5000);
          assert.equal(pending().length, 0);
        });

        it('saves next over the file that landed, nothing toasted', async () => {
          await click();
          assert.deepEqual([patches()[1].baseRev, getToasts()], ['r2', []]);
        });
      });
    });
  });

  describe('the public URL', () => {
    const url = () => $<HTMLInputElement>('#public-url-editor [data-field=public-url]');
    const saveAs = async (value: string): Promise<void> => {
      await type(url(), value);
      await tap('#public-url-editor [data-action=public-url-save]');
    };
    beforeEach(async () => {
      await openRead();
      await tap('#btn-public-url');
    });

    it('is edited in a field under its row, which says where the token goes', () => {
      assert.equal(url().value, 'https://pc.example.ts.net');
      assert.match(text('#public-url-editor')!, /Where the Connect phone QR points: the token goes to this address/);
    });

    // saved empty it is none, which a read shows as "Not set" (says what is off)
    it.each([
      [' ftp://pc.example ', 'ftp://pc.example'],
      ['', ''],
    ])('is saved %j as %j, trimmed', async (typed, sent) => {
      await saveAs(typed);
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, publicUrl: sent }]);
    });

    it('says in its field why the bridge refused it, what was typed kept', async () => {
      await saveAs('ftp://pc.example');
      await answer('PATCH /api/config', fail('invalid_params', 'publicUrl: an http(s) address'), 400);
      assert.match(text('#public-url-editor')!, /publicUrl: an http\(s\) address/);
      assert.equal(url().value, 'ftp://pc.example');
    });

    it('closes its field once saved, showing the new address', async () => {
      await saveAs('https://other.example.ts.net');
      await saved({ ...recorded, rev: 'r2', publicUrl: 'https://other.example.ts.net' });
      assert.ok(!shown('#public-url-editor') && text('#config-public-url') === 'https://other.example.ts.net');
    });

    it('closes its field on Cancel, nothing sent', async () => {
      await tap('#public-url-editor [data-action=public-url-cancel]');
      assert.ok(!shown('#public-url-editor') && patches().length === 0);
    });
  });

  describe('a launch profile', () => {
    const ed = (n: string) => `[data-profile-editor="${n}"]`;
    const NEW = '[data-profile-new]';
    const argv = (n: string) => $<HTMLTextAreaElement>(`${ed(n)} [data-field=profile-argv]`);
    const edit = (n: string) => tap(`[data-profile="${n}"] [data-action=profile-edit]`);
    const save = (n: string) => tap(`${ed(n)} [data-action=profile-save]`);
    const remove = (n: string) => tap(`${ed(n)} [data-action=profile-remove]`);
    const withProfiles = (launchProfiles: ConfigResponse['launchProfiles'], rev: string) => ({
      ...recorded,
      rev,
      launchProfiles,
    });
    /** The file read again (the State says it changed) with these profiles. */
    const changed = async (
      launchProfiles: ConfigResponse['launchProfiles'],
      rev: string,
      keys = ['launch_profiles'],
    ): Promise<void> => {
      await fire(() => setAppState(withStale(keys)));
      await answer('GET /api/config', withProfiles(launchProfiles, rev));
    };
    const sonnet = { name: 'claude', argv: ['claude', '--model', 'sonnet'], builtin: false };
    const addNamed = async (name: string): Promise<void> => {
      await tap('[data-action=profile-add]');
      await type($(`${NEW} [data-field=profile-name]`), name);
      await type($(`${NEW} [data-field=profile-argv]`), 'gemini\n--yolo');
      await tap(`${NEW} [data-action=profile-save]`);
    };
    beforeEach(() => openRead());

    describe('claude’s, built in, in its editor', () => {
      const saveClaude = async (value: string): Promise<void> => {
        await type(argv('claude'), value);
        await save('claude');
      };
      beforeEach(() => edit('claude'));

      it('opens on its command alone, with nothing to put back', () => {
        assert.ok(!shown(`${ed('claude')} [data-field=profile-name], ${ed('claude')} [data-action=profile-remove]`));
        assert.equal(argv('claude').value, 'claude');
      });

      it.each([
        ['', /A command: the program on the first line/],
        ['claude --model sonnet', /The program alone on the first line/],
        ['claude\n\n--model\nsonnet', /no empty line/],
        ['claude\n--model\nsonnet\n', /no empty line, at the end either/],
      ])('is not sent with the command %j', async (value, why) => {
        await saveClaude(value);
        assert.match(text(ed('claude'))!, why);
        assert.equal(patches().length, 0);
      });

      it('is saved one argument per line, as typed', async () => {
        await saveClaude('claude\n--model\n sonnet ');
        assert.deepEqual(patches(), [
          { baseRev: recorded.rev, launchProfiles: { claude: ['claude', '--model', ' sonnet '] } },
        ]);
      });

      it('is saved over the file its editor opened on', async () => {
        await changed(recorded.launchProfiles, 'r1', ['notify_url']);
        await save('claude');
        assert.equal(patches()[0].baseRev, recorded.rev);
      });

      it('keeps what was typed through a conflict, to save over the file as read again', async () => {
        await saveClaude('claude\n--model\n sonnet ');
        await answer('PATCH /api/config', conflict, 409);
        await answer('GET /api/config', withProfiles(recorded.launchProfiles, 'r2'));
        assert.equal(argv('claude').value, 'claude\n--model\n sonnet ');
        assert.match(
          text(`${ed('claude')} [data-field=profile-error]`)!,
          /changed meanwhile: the row above is what it has now, and what you do next goes over that/,
        );
        await saveClaude('claude\n--model\nsonnet');
        assert.deepEqual(patches()[1], { baseRev: 'r2', launchProfiles: { claude: ['claude', '--model', 'sonnet'] } });
      });

      it('closes once saved, its row showing its command', async () => {
        await saveClaude('claude\n--model\nsonnet');
        await saved(withProfiles([sonnet, recorded.launchProfiles[1]], 'r3'));
        assert.ok(!shown('[data-profile-editor]') && value('claude') === 'claude --model sonnet');
      });

      it('closes on Cancel, nothing sent', async () => {
        await tap(`${ed('claude')} [data-action=profile-cancel]`);
        assert.ok(!shown('[data-profile-editor]') && patches().length === 0);
      });
    });

    it.each([
      [
        'built in but set by the file is put back after a word',
        'claude',
        'r3',
        'Put back as built in…',
        /Put claude back as built in\?/,
      ],
      [
        'of the file’s own is taken out after a word',
        'claude-sonnet',
        recorded.rev,
        'Take out…',
        /Take claude-sonnet out of config\.json\?/,
      ],
    ])('%s', async (_, n, rev, label, ask) => {
      if (rev !== recorded.rev) await changed([sonnet, recorded.launchProfiles[1]], rev);
      await edit(n);
      assert.equal(text(`${ed(n)} [data-action=profile-remove]`), label);
      await remove(n);
      assert.match(document.body.textContent!, ask);
      await confirm('#cf-ok');
      assert.deepEqual(patches(), [{ baseRev: rev, launchProfiles: { [n]: null } }]);
    });

    it('says in its editor why a take-out was refused', async () => {
      await edit('claude-sonnet');
      await remove('claude-sonnet');
      await confirm('#cf-ok');
      await answer('PATCH /api/config', notEditable, 409);
      assert.match(text(`${ed('claude-sonnet')} [data-field=profile-error]`)!, /isn't a regular file/);
    });

    it.each([
      ['claude', /There is a profile of that name/],
      ['my tool', /Letters, digits/],
    ])('is not added under the name %j', async (name, why) => {
      await addNamed(name);
      assert.match(text(NEW)!, why);
      assert.equal(patches().length, 0);
    });

    it('is added with any program, its row showing it once saved', async () => {
      await addNamed('my-tool');
      assert.deepEqual(patches(), [{ baseRev: recorded.rev, launchProfiles: { 'my-tool': ['gemini', '--yolo'] } }]);
      await saved(
        withProfiles(
          [...recorded.launchProfiles, { name: 'my-tool', argv: ['gemini', '--yolo'], builtin: false }],
          'r5',
        ),
      );
      assert.ok(!shown(NEW) && value('my-tool') === 'gemini --yolo');
    });

    describe('whose command its field can’t show (an argument over two lines, set in the file)', () => {
      const odd = { name: 'odd', argv: ['claude', '--append-system-prompt', 'one\ntwo'], builtin: false };
      const button = (n: string, action: string) => $<HTMLButtonElement>(`${ed(n)} [data-action=${action}]`);

      it.each([
        ['is not saved from here, but can be taken out', odd],
        [
          'includes one with a carriage return, a line’s end to the field',
          { name: 'cr', argv: ['claude', 'a\rb'], builtin: false },
        ],
      ])('%s', async (_, p) => {
        await changed([...recorded.launchProfiles, p], 'r6');
        await edit(p.name);
        assert.ok(
          shown(`${ed(p.name)} [data-field=profile-unshown]`) &&
            button(p.name, 'profile-save').disabled &&
            !button(p.name, 'profile-remove').disabled,
        );
      });

      it('stays unsaved however the file changes meanwhile', async () => {
        await changed([...recorded.launchProfiles, odd], 'r6');
        await edit('odd');
        await changed([...recorded.launchProfiles, { name: 'odd', argv: ['claude'], builtin: false }], 'r7', [
          'launch_profiles',
          'notify_url',
        ]);
        assert.ok(button('odd', 'profile-save').disabled);
      });
    });
  });
});

describe('General', () => {
  const toggle = () => $<HTMLInputElement>('#toggle-notif');
  const flip = () => fire(() => toggle().click());

  it('saves the notification toggle', async () => {
    await open();
    assert.equal(toggle().checked, false);
    await flip();
    assert.deepEqual([localStorage.getItem('herdr_notifications'), toggle().checked], ['true', true]);
    await flip();
    assert.equal(localStorage.getItem('herdr_notifications'), 'false');
  });

  it('asks the browser for permission when turned on before it has asked, and only then', async () => {
    const requestPermission = vi.fn(async () => 'granted');
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
    await open();
    assert.equal(value('Permission status'), 'Not asked yet');
    await flip();
    assert.deepEqual(
      [requestPermission.mock.calls.length, value('Permission status'), localStorage.getItem('herdr_notifications')],
      [1, 'Allowed', 'true'],
    );
    await flip(); // off
    await flip(); // on again: asked already
    assert.equal(requestPermission.mock.calls.length, 1);
  });

  it('turns notifications back off when the browser says no', async () => {
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: async () => 'denied' });
    await open();
    await flip();
    assert.deepEqual(
      [value('Permission status'), toggle().checked, localStorage.getItem('herdr_notifications')],
      ['Blocked — change it in the browser settings', false, 'false'],
    );
  });

  it('keeps sounds on by default, and its switch turns them off on this device', async () => {
    const sound = () => $<HTMLInputElement>('#toggle-sound');
    await open();
    assert.equal(sound().checked, true);
    await fire(() => sound().click());
    assert.deepEqual([localStorage.getItem('herdr_sounds'), sound().checked], ['false', false]);
    await fire(() => sound().click());
    assert.deepEqual([localStorage.getItem('herdr_sounds'), sound().checked], ['true', true]);
  });

  it.each<[string, boolean, string]>([
    ['a phone', false, 'A Desk’s question, reply or new to-do item, while the app is open'],
    ['a PC, where no reply sounds', true, 'A Desk’s question or new to-do item, while the app is in use'],
  ])('says what sounds on %s', async (_, isPc, hint) => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: isPc && q === DESKTOP_QUERY,
      addEventListener() {},
      removeEventListener() {},
    }));
    await open();
    assert.equal($('#toggle-sound').closest('.settings-row')!.querySelector('[data-hint]')!.textContent, hint);
  });

  it("keeps a terminal's editing keys off by default, its switch turning them on on this device, its hint saying what Ctrl+W and Ctrl+A then do", async () => {
    const keys = () => $<HTMLInputElement>('#toggle-terminal-keys');
    await open();
    assert.equal(keys().checked, false);
    const hint = keys().closest('.settings-row')!.querySelector('[data-hint]')!.textContent!;
    assert.match(hint, /Ctrl\+A no longer selects all/);
    assert.match(hint, /Ctrl\+W only .*Chrome-family.*installed app or full screen/);
    await fire(() => keys().click());
    assert.deepEqual([localStorage.getItem('herdr_terminal_keys'), keys().checked], ['true', true]);
    await fire(() => keys().click());
    assert.deepEqual([localStorage.getItem('herdr_terminal_keys'), keys().checked], ['false', false]);
  });

  it('drops the token and the State on sign-out, then hands over once', async () => {
    setToken('tok');
    setAppState(state('0.9.5'));
    const onSignedOut = vi.fn();
    await open(onSignedOut);
    await tap('#btn-clear-token');
    assert.deepEqual(
      [getToken(), localStorage.getItem('herdr_token'), store.appState, onSignedOut.mock.calls.length],
      [null, null, null, 1],
    );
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
      assert.match(text('#app-version')!, /^0\.1\.0 \(dev\) cache bbbbbbbb$/);
      keys = ['herdr-yoicks-bbbbbbbb'];
      await fire(() => sw.dispatchEvent(new Event('controllerchange')));
      assert.match(text('#app-version')!, /^0\.1\.0 \(dev\) cache bbbbbbbb$/);
      keys = ['herdr-yoicks-cccccccc'];
      await fire(() => sw.dispatchEvent(new Event('controllerchange')));
      assert.match(text('#app-version')!, /cache cccccccc$/);
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    }
  });
});

describe('its sheet', () => {
  it('drops the Desk and the field openSettings asked for as it closes, read or not (its body still loading)', async () => {
    openSettings('personal', 'repos');
    let close = (): void => {};
    function Sheet() {
      const [open, setOpen] = useState(true);
      close = () => setOpen(false);
      return (
        <SettingsSheet open={open}>
          <p>loading</p>
        </SettingsSheet>
      );
    }
    await draw(<Sheet />);
    assert.ok(
      settingsDesk() === 'personal' && settingsFieldAsked() === 'repos',
      'kept while open: its body reads them as it mounts',
    );
    await fire(close);
    assert.ok(settingsDesk() === null && settingsFieldAsked() === null);
    history.replaceState(null, '', location.pathname);
  });
});
