/** Settings (#/settings, drawn in SettingsSheet.tsx): a Desk's part and General. */
import {
  ActionIcon,
  Button,
  Group,
  Image,
  NavLink,
  Paper,
  SegmentedControl,
  Switch,
  Text,
  Textarea,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import { Fragment, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { confirmModal } from '../app/Modals.tsx';
import { NEW_DESK, type SettingsField, settingsDesk, settingsFieldAsked, settingsOpened } from '../app/nav.ts';
import { defaultDesk } from '../app/routes.ts';
import { orchestratorLabel, relativeTime } from '../desk/AgentRow.tsx';
import { openSchedules } from '../schedules/SchedulesSheet.tsx';
import { countText } from '../schedules/schedules.ts';
import { clearToken } from '../shared/api.ts';
import { setTerminalKeys, terminalKeysOn } from '../shared/composer-keys.ts';
import { orchestratorStatus } from '../shared/dashboard-group.ts';
import { STORAGE_NOTIF, showToast } from '../shared/notify.ts';
import { StatusDot } from '../shared/Status.tsx';
import { setSounds, soundsOn } from '../shared/sound.ts';
import { findPane, lastDesk, setAppState, store, subscribe } from '../shared/store.ts';
import { wsSignOut } from '../shared/ws.ts';
import { useWide } from '../theme.ts';
import type { AppState, ClaudeCheck, ConfigEdit, ConfigResponse, OrchestratorView } from '../types.ts';
import { ConfigStale, type SaveResult, useConfig } from './Config.tsx';
import { DeskSettings } from './DeskSettings.tsx';
import { openRules } from './RulesSheet.tsx';
import { BUILD } from './SettingsSheet.tsx';

// the browser's notification permission (Notification.permission; 'unavailable': no such API), in words
const PERMISSION: Record<string, string> = {
  default: 'Not asked yet',
  granted: 'Allowed',
  denied: 'Blocked — change it in the browser settings',
  unavailable: 'Not available in this browser',
};

const CHECK_STALE_MS = 26 * 3_600_000; // the check runs a day apart at most: older means its timer is off

/** The last Claude Code check of headless mode (scripts/claude-canary.sh), in words: when none has
 *  run or the last is over a day old, its timer is off. */
export function claudeCheckText(c: ClaudeCheck | null, now: number): string {
  if (!c) return 'none yet: the periodic check is off (sh scripts/claude-canary.sh install, then enable its timer)';
  const result = c.ok ? 'passed' : `failed (${c.failed.join(', ')})`;
  const stale = now - c.at > CHECK_STALE_MS ? ': none since, the periodic check looks off' : '';
  return `${c.version} ${result}, ${relativeTime(c.at)}${stale}`;
}

/** config.json's public_url, where the Connect phone QR points: shown as it is (whoever is connected knows it), changed
 *  in a field under its row. The bridge checks it (http(s), no user, no ? or #) and tells the PC with the address: the
 *  token goes wherever this says. `onSave`: why it couldn't be saved, or ''. */
function PublicUrl({
  value,
  locked,
  onSave,
}: {
  value: string;
  locked: boolean;
  onSave: (url: string) => Promise<string>;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const save = async (): Promise<void> => {
    setBusy(true);
    const failed = await onSave(input.current!.value.trim());
    setBusy(false);
    setError(failed);
    if (!failed) setOpen(false);
  };
  return (
    <>
      {/* its value under its name, not beside it: an address is long, and Edit stands at the right */}
      <Group
        className="settings-row min-h-11 border-b border-(--color-border) px-4 py-3.5 last:border-b-0"
        gap={12}
        wrap="nowrap"
      >
        <div className="min-w-0 flex-1">
          <Text className="settings-row-label" fz={15}>
            Public URL
          </Text>
          <Text id="config-public-url" fz={13} c="dimmed" className="wrap-anywhere">
            {value || 'Not set (Tailscale is found by itself)'}
          </Text>
        </div>
        {!open && (
          <Button
            id="btn-public-url"
            variant="default"
            h={32}
            px={12}
            fz={13}
            disabled={locked}
            onClick={() => {
              setError('');
              setOpen(true);
            }}
          >
            Edit
          </Button>
        )}
      </Group>
      {open && (
        <div id="public-url-editor" className="settings-row border-b border-(--color-border) bg-(--color-bg) px-4 py-3">
          <TextInput
            ref={input}
            aria-label="Public URL"
            description="Where the Connect phone QR points: the token goes to this address. Empty: none"
            placeholder="https://pc.example.ts.net"
            defaultValue={value}
            error={error}
            type="url"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            mb={10}
            data-field="public-url"
          />
          <Group gap={10}>
            <Button
              h={36}
              px={18}
              fz={13}
              disabled={busy || locked}
              onClick={() => {
                void save();
              }}
              data-action="public-url-save"
            >
              Save
            </Button>
            <Button
              h={36}
              px={18}
              fz={13}
              variant="default"
              onClick={() => setOpen(false)}
              data-action="public-url-cancel"
            >
              Cancel
            </Button>
          </Group>
        </div>
      )}
    </>
  );
}

type Profile = ConfigResponse['launchProfiles'][number];
const BUILTIN_PROFILES = ['claude', 'codex', 'opencode']; // internal/desk's DefaultProfiles: always there
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/; // a new one's: a word for --profile (the file may have others)

/** config.json's launch_profiles, over the built-in three. No program is refused: the token already reaches a shell.
 *  A command is typed one argument per line (no quoting to get wrong) and saved exactly as typed: an empty line, which
 *  would be an empty argument, is refused rather than dropped. Each save goes over the file as it was when its editor
 *  opened, so a change made meanwhile elsewhere is a conflict, not a loss: the editor stays, with what was typed. */
function LaunchProfiles({
  profiles,
  rev,
  locked,
  onSave,
}: {
  profiles: Profile[];
  rev: string;
  locked: boolean;
  onSave: (changes: Record<string, string[] | null>, rev: string) => Promise<SaveResult>;
}) {
  // the editor on show: the profile's name (null: one more), the file's rev as it opened, and whether its command as it
  // opened is one a line per argument shows (not an empty argument, nor one over several lines): its field holds that
  const [open, setOpen] = useState<{ name: string | null; rev: string; shown: boolean } | null>(null);
  const [errors, setErrors] = useState<{ name?: string; argv?: string; save?: string }>({});
  const [busy, setBusy] = useState(false);
  const name = useRef<HTMLInputElement>(null);
  const argv = useRef<HTMLTextAreaElement>(null);
  const send = async (changes: Record<string, string[] | null>): Promise<void> => {
    setBusy(true);
    const r = await onSave(changes, open!.rev);
    setBusy(false);
    if (r.conflict) {
      // the row above is the file now; a Save again goes over it
      setErrors({
        save: 'config.json changed meanwhile: the row above is what it has now, and what you do next goes over that.',
      });
      if (r.config) setOpen({ ...open!, rev: r.config.rev });
      return;
    }
    setErrors({ save: r.failed });
    if (!r.failed) setOpen(null);
  };
  const save = (): void => {
    const n = open!.name ?? name.current!.value.trim();
    const args = argv.current!.value.split('\n');
    const found = {
      name:
        open!.name !== null
          ? ''
          : !PROFILE_NAME.test(n)
            ? 'Letters, digits, ., - and _ (at most 32)'
            : profiles.some((p) => p.name === n)
              ? 'There is a profile of that name'
              : '',
      argv: !args[0]
        ? 'A command: the program on the first line'
        : /\s/.test(args[0])
          ? 'The program alone on the first line, each argument on a line of its own'
          : args.includes('')
            ? 'An argument on each line: no empty line, at the end either'
            : '',
    };
    setErrors(found);
    if (!found.name && !found.argv) void send({ [n]: args });
  };
  const takeOut = async (p: Profile): Promise<void> => {
    const builtin = BUILTIN_PROFILES.includes(p.name);
    if (
      await confirmModal(
        builtin ? `Put ${p.name} back as built in?` : `Take ${p.name} out of config.json?`,
        builtin
          ? `Its command is ${p.name} again once the bridge restarts.`
          : 'A worker started with it runs on. It goes once the bridge restarts.',
        builtin ? 'Put back' : 'Take out',
        !builtin,
      )
    )
      void send({ [p.name]: null });
  };
  const edit = (p: Profile | null): void => {
    setErrors({});
    setOpen({ name: p?.name ?? null, rev, shown: !p || p.argv.every((a) => a !== '' && !/[\r\n]/.test(a)) });
  };
  const off = busy || locked;
  const field = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, mb: 10 } as const;
  const editor = (p: Profile | null) => {
    const shown = open!.shown; // else, saved from here, its command would change unseen
    return (
      <div
        className="settings-row border-b border-(--color-border) bg-(--color-bg) px-4 py-3 last:border-b-0"
        data-profile-editor={p?.name}
        data-profile-new={p ? undefined : ''}
      >
        {!p && (
          <TextInput
            ref={name}
            label="Name"
            description="What agent_start and --profile name it by: it can't be changed later"
            placeholder="claude-sonnet"
            error={errors.name}
            data-field="profile-name"
            {...field}
          />
        )}
        <Textarea
          ref={argv}
          label="Command"
          description="One argument per line: the program first (claude, codex…), then each flag and value"
          placeholder={'claude\n--model\nsonnet'}
          defaultValue={p?.argv.join('\n')}
          error={errors.argv}
          rows={Math.max(3, (p?.argv.length ?? 0) + 1)}
          data-field="profile-argv"
          {...field}
          classNames={{ input: 'font-mono' }}
        />
        {errors.save && (
          <Text c="blocked" fz={13} mb={10} data-field="profile-error">
            {errors.save}
          </Text>
        )}
        {!shown && (
          <Text c="dimmed" fz={13} mb={10} data-field="profile-unshown">
            An argument of its command is empty or over several lines, which this field can’t show: change it in
            config.json at the PC.
          </Text>
        )}
        <Group gap={10}>
          <Button h={36} px={18} fz={13} disabled={off || !shown} onClick={save} data-action="profile-save">
            {p ? 'Save' : 'Add'}
          </Button>
          <Button
            h={36}
            px={18}
            fz={13}
            variant="default"
            disabled={busy}
            onClick={() => setOpen(null)}
            data-action="profile-cancel"
          >
            Cancel
          </Button>
          {p && !p.builtin && (
            <Button
              h={36}
              px={12}
              fz={13}
              variant="default"
              c="blocked"
              ml="auto"
              disabled={off}
              onClick={() => {
                void takeOut(p);
              }}
              data-action="profile-remove"
            >
              {BUILTIN_PROFILES.includes(p.name) ? 'Put back as built in…' : 'Take out…'}
            </Button>
          )}
        </Group>
      </div>
    );
  };
  return (
    <Section title="Launch profiles">
      {profiles.map((p) => (
        <Fragment key={p.name}>
          {/* its command under its name, as the public URL's: a command can be long, and Edit stands at the right */}
          <Group
            className="settings-row min-h-11 border-b border-(--color-border) px-4 py-3.5 last:border-b-0"
            gap={12}
            wrap="nowrap"
            data-profile={p.name}
          >
            <div className="min-w-0 flex-1">
              <Text className="settings-row-label" fz={15}>
                {p.name}
              </Text>
              <Text className="settings-row-value wrap-anywhere" fz={13} c="dimmed" ff="monospace">
                {p.argv.join(' ')}
              </Text>
            </div>
            {open?.name !== p.name && (
              <Button
                variant="default"
                h={32}
                px={12}
                fz={13}
                disabled={off}
                onClick={() => edit(p)}
                data-action="profile-edit"
              >
                Edit
              </Button>
            )}
          </Group>
          {open?.name === p.name && editor(p)}
        </Fragment>
      ))}
      {open && open.name === null ? (
        editor(null)
      ) : (
        <Row>
          <Button
            variant="default"
            h={36}
            px={12}
            fz={13}
            disabled={off}
            onClick={() => edit(null)}
            data-action="profile-add"
          >
            Add a profile
          </Button>
        </Row>
      )}
    </Section>
  );
}

/** The bridge's own keys of config.json. ntfy and what the bridge listens on are read only: ntfy's address is a secret,
 *  and a changed host or port would leave the phone outside. */
function Config({ state }: { state: AppState | null }) {
  const { config, error, busy, save } = useConfig(state);
  if (!config)
    return error ? (
      <Section title="Bridge">
        <Row label="config.json" value={error} />
      </Section>
    ) : null;
  const { listen } = config;
  const from = [listen.hostFrom === 'env' ? 'host' : '', listen.portFrom === 'env' ? 'port' : '']
    .filter(Boolean)
    .join(' and ');
  const editable = !config.problem;
  const toggle = async (change: Omit<ConfigEdit, 'baseRev'>): Promise<void> => {
    const { failed } = await save(change);
    if (failed) showToast('Could not save config.json', failed);
  };
  return (
    <>
      <Section title="Bridge">
        <Row label="Periodic Claude Code check" hint="The hourly timer's check of Claude Code for the Desks">
          <Switch
            id="config-canary"
            className="toggle"
            size="lg"
            withThumbIndicator={false}
            aria-label="Periodic Claude Code check"
            checked={config.canary}
            disabled={!editable || busy}
            onChange={(e) => {
              void toggle({ canary: e.currentTarget.checked });
            }}
          />
        </Row>
        <Row
          label="ntfy"
          value={config.notifyUrl ? `${config.notifyUrl.origin || 'set'}/••••` : 'Off'}
          valueId="config-ntfy"
        />
        <PublicUrl
          value={config.publicUrl}
          locked={!editable || busy}
          onSave={async (publicUrl) => (await save({ publicUrl })).failed}
        />
        <Row
          label="Listens on"
          value={`${listen.host}:${listen.port}${from ? ` (${from} from the environment)` : ''}`}
        />
      </Section>

      <LaunchProfiles
        profiles={config.launchProfiles}
        rev={config.rev}
        locked={!editable || busy}
        onSave={(launchProfiles, rev) => save({ launchProfiles }, rev)}
      />
      <Text id="config-note" fz={12} c="dimmed" px={4} mt={-10} mb={20}>
        {config.problem ||
          'config.json, the same for every device. ntfy and the address are changed at the PC; ntfy’s address is never shown.'}
      </Text>
    </>
  );
}

/** Settings' General: what is no Desk's. */
function General({ onSignedOut }: { onSignedOut: () => void }) {
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const [notif, setNotif] = useState(() => localStorage.getItem(STORAGE_NOTIF) === 'true');
  const [sound, setSound] = useState(soundsOn);
  const [termKeys, setTermKeys] = useState(terminalKeysOn);
  const [permission, setPermission] = useState(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unavailable',
  );
  const [cache, setCache] = useState<string | null>(null);

  // The SW's cache (sw.js, generated by the build): a CSS-only change keeps BUILD but
  // renames the cache, so this tells whether the phone has the new build. caches.keys()
  // lists in creation order: the newest is a just-deployed build's, whose SW may still be
  // installing; controllerchange (that SW taking over) shows it again.
  useEffect(() => {
    const show = (): void => {
      (typeof caches === 'undefined' ? Promise.resolve([]) : caches.keys()).then(
        (keys) =>
          setCache(
            keys
              .map((key) => /^herdr-yoicks-([0-9a-f]{8})$/.exec(key)?.[1])
              .filter(Boolean)
              .at(-1) ?? '-',
          ),
        () => setCache('-'),
      );
    };
    show();
    const sw = navigator.serviceWorker; // absent outside a secure context
    sw?.addEventListener('controllerchange', show);
    return () => sw?.removeEventListener('controllerchange', show);
  }, []);

  // turned on before the browser has asked: it asks now (a tap, as it requires), and anything but a yes turns it back
  // off; the status row shows its answer
  const setNotifications = (on: boolean): void => {
    localStorage.setItem(STORAGE_NOTIF, on ? 'true' : 'false');
    setNotif(on);
    if (on && permission === 'default') {
      void Notification.requestPermission().then((result) => {
        setPermission(result);
        if (result !== 'granted') setNotifications(false);
      });
    }
  };
  const signOut = (): void => {
    wsSignOut();
    setAppState(null);
    clearToken();
    onSignedOut();
  };

  return (
    <div id="settings-general">
      <Section title="Notifications">
        <Row label="Enable notifications">
          <Switch
            id="toggle-notif"
            className="toggle"
            size="lg"
            withThumbIndicator={false}
            aria-label="Enable notifications"
            checked={notif}
            onChange={(e) => setNotifications(e.currentTarget.checked)}
          />
        </Row>
        <Row label="Permission status" value={PERMISSION[permission] ?? permission} valueId="notif-permission" />
        <Row label="Play sounds" hint="A Desk’s question, reply or new to-do item, while the app is open">
          <Switch
            id="toggle-sound"
            className="toggle"
            size="lg"
            withThumbIndicator={false}
            aria-label="Play sounds"
            checked={sound}
            onChange={(e) => {
              setSounds(e.currentTarget.checked);
              setSound(e.currentTarget.checked);
            }}
          />
        </Row>
      </Section>

      <Section title="Composer">
        <Row
          label="Terminal editing keys"
          hint="On a PC: Ctrl+W, U, K, A, E and H edit as in a terminal; Ctrl+A no longer selects all. Ctrl+W only in a Chrome-family browser, as an installed app or full screen"
        >
          <Switch
            id="toggle-terminal-keys"
            className="toggle"
            size="lg"
            withThumbIndicator={false}
            aria-label="Terminal editing keys"
            checked={termKeys}
            onChange={(e) => {
              setTerminalKeys(e.currentTarget.checked);
              setTermKeys(e.currentTarget.checked);
            }}
          />
        </Row>
      </Section>

      <Section title="Connection">
        <Row label="Bridge URL" value={`${location.protocol}//${location.host}`} />
        <Row
          label="herdr version"
          value={`${state?.herdr?.version ?? '—'}${state?.herdr?.protocol == null ? '' : ` (protocol ${state.herdr.protocol})`}`}
        />
        <Row
          label="Claude Code check"
          value={claudeCheckText(state?.claudeCheck ?? null, Date.now())}
          valueId="claude-check"
        />
      </Section>

      <Config state={state} />

      <Section title="Account">
        <Row>
          <Button id="btn-clear-token" variant="default" fullWidth fw={400} fz={14} c="blocked" onClick={signOut}>
            Clear token &amp; sign out
          </Button>
        </Row>
      </Section>

      <Section title="About">
        <Row>
          <Image src="/icons/lockup.svg" alt="Yoicks" h={28} w="auto" />
        </Row>
        <Row
          label="App version"
          value={`${state?.version ?? '—'} (${BUILD})${cache === null ? '' : ` cache ${cache}`}`}
          valueId="app-version"
        />
      </Section>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper className="settings-section overflow-hidden" withBorder radius={10} bg="dark.7" mb={20}>
      <Text
        className="settings-section-title border-b border-(--color-border)"
        px={16}
        py={10}
        bg="dark.6"
        fz={11}
        fw={600}
        c="dimmed"
        tt="uppercase"
        lts="0.08em"
      >
        {title}
      </Text>
      {children}
    </Paper>
  );
}

/** The class names are the hooks e2e reads the rows by. */
function Row({
  label,
  hint,
  value,
  valueId,
  children,
}: {
  label?: string;
  hint?: string;
  value?: string;
  valueId?: string;
  children?: ReactNode;
}) {
  return (
    <Group
      className="settings-row min-h-11 border-b border-(--color-border) px-4 py-3.5 last:border-b-0"
      gap={12}
      wrap="nowrap"
    >
      {label ? (
        <Text className="settings-row-label" flex={1} fz={15}>
          {label}
          {hint ? (
            <Text span display="block" fz={12} c="dimmed" data-hint>
              {hint}
            </Text>
          ) : null}
        </Text>
      ) : null}
      {value !== undefined ? (
        <Text className="settings-row-value" id={valueId} fz={13} c="dimmed">
          {value}
        </Text>
      ) : null}
      {children}
    </Group>
  );
}

type Part = 'desks' | 'general';
const PARTS = [
  { value: 'desks', label: <span data-part="desks">Desks</span> },
  { value: 'general', label: <span data-part="general">General</span> },
];

/** Settings, in two parts: Desks (DeskPart) and General. It opens on the Desk on screen, or the one openSettings named
 *  ('+': the form for one more Desk). What config.json has that the bridge hasn't taken up (and its restart) is over
 *  both. */
export function Settings({ onSignedOut }: { onSignedOut: () => void }) {
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const wide = useWide();
  const [part, setPart] = useState<Part>('desks');
  // the Desk on show, and how many picks led to it: a pick shows that Desk afresh, one just added from its form goes on there
  const [{ desk, picked }, setShown] = useState(() => ({
    desk: settingsDesk() ?? defaultDesk(state, lastDesk())?.name ?? NEW_DESK,
    picked: 0,
  }));
  // the field openSettings asked for: the first form of the Desk it opened on takes it (DeskSettings), once; a pick of a
  // Desk or of General drops it, so it never shows later unasked
  const asked = useRef(settingsFieldAsked());
  const takeField = (): SettingsField | null => {
    const f = asked.current;
    asked.current = null;
    return f;
  };
  const showPart = (p: Part): void => {
    if (p !== 'desks') asked.current = null;
    setPart(p);
  };
  useEffect(settingsOpened, []); // read once, as it opened: not in the initializer, which StrictMode calls twice
  const desks: Pick<OrchestratorView, 'name'>[] = state?.orchestrators ?? [];
  // a Desk just added here is in config.json, not in the State until the bridge restarts: it is picked all the same
  const picks = desk === NEW_DESK || desks.some((o) => o.name === desk) ? desks : [...desks, { name: desk }];
  const pick = (name: string): void => {
    asked.current = null;
    setPart('desks');
    setShown({ desk: name, picked: picked + 1 });
  };
  const body =
    part === 'general' ? (
      <General onSignedOut={onSignedOut} />
    ) : (
      <DeskPart key={picked} name={desk} takeField={takeField} onAdded={(name) => setShown({ desk: name, picked })} />
    );
  if (wide) {
    return (
      <div id="screen-settings" className="flex h-full min-h-0">
        <nav
          className="w-[232px] shrink-0 overflow-y-auto border-r border-(--color-border) bg-(--color-surface) p-2"
          aria-label="Settings"
        >
          <Text px={12} pt={8} pb={4} fz={11} fw={700} c="dimmed" tt="uppercase" lts="0.06em">
            Desks
          </Text>
          {picks.map((p) => (
            <DeskPick key={p.name} name={p.name} on={part === 'desks' && desk === p.name} pick={pick} />
          ))}
          <NavLink
            component="button"
            className="rounded-lg"
            c="dimmed"
            fz={13}
            label="Add a Desk"
            leftSection={<span className="inline-block w-2 text-center">+</span>}
            active={part === 'desks' && desk === NEW_DESK}
            onClick={() => pick(NEW_DESK)}
            data-settings-desk={NEW_DESK}
          />
          <div className="mx-3 my-2 border-t border-(--color-border)" />
          <NavLink
            component="button"
            className="rounded-lg"
            fw={600}
            label={<span data-part="general">General</span>}
            description="This device, the bridge, launch profiles"
            leftSection={<span className="inline-block w-2 text-center text-(--color-text-dim)">&#9881;</span>}
            active={part === 'general'}
            onClick={() => showPart('general')}
          />
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto px-6 pt-5 pb-6">
          <ConfigStale state={state} />
          {body}
        </div>
      </div>
    );
  }
  return (
    <div id="screen-settings" className="flex-1 overflow-y-auto px-4 pt-4 pb-[calc(var(--safe-bottom)+16px)]">
      <ConfigStale state={state} />
      <SegmentedControl
        id="settings-parts"
        fullWidth
        radius="md"
        mb={14}
        value={part}
        onChange={(v) => showPart(v as Part)}
        data={PARTS}
      />
      {part === 'desks' && (
        <Group gap={6} wrap="nowrap" mb={14} className="overflow-x-auto [scrollbar-width:none]">
          {picks.map((p) => (
            <DeskPick key={p.name} name={p.name} on={desk === p.name} pick={pick} />
          ))}
          <ActionIcon
            className={`shrink-0 ${desk === NEW_DESK ? 'border-(--color-accent) text-(--color-text)' : 'bg-transparent text-(--color-text-dim)'}`}
            variant="default"
            radius="xl"
            size={26}
            fz={16}
            aria-label="Add a Desk"
            aria-current={desk === NEW_DESK || undefined}
            onClick={() => pick(NEW_DESK)}
            data-settings-desk={NEW_DESK}
          >
            +
          </ActionIcon>
        </Group>
      )}
      {body}
    </div>
  );
}

/** A Desk to pick in Settings: a chip on a phone, a row of the list on a PC; its status as the rail has it
 *  (none for a Desk the bridge hasn't taken up yet). */
function DeskPick({ name, on, pick }: { name: string; on: boolean; pick: (name: string) => void }) {
  const o = useSyncExternalStore(subscribe, () => store.appState)?.orchestrators?.find((x) => x.name === name);
  const dot = o && (
    <StatusDot status={orchestratorStatus(o, o.paneId ? findPane(o.paneId)?.pane : undefined, store.seenDone)} />
  );
  const label = o ? orchestratorLabel(o) : name;
  if (useWide()) {
    return (
      <NavLink
        component="button"
        className="rounded-lg"
        fw={600}
        c={o?.paneId ? undefined : 'dimmed'}
        label={label}
        leftSection={dot}
        description={!o ? 'after the bridge restarts' : o.paneId ? 'running' : 'stopped'}
        active={on}
        onClick={() => pick(name)}
        data-settings-desk={name}
      />
    );
  }
  return (
    <Button
      className={`shrink-0 ${on ? 'border-(--color-accent) text-(--color-text)' : 'bg-transparent text-(--color-text-dim)'}`}
      variant="default"
      size="compact-sm"
      radius="xl"
      fz={13}
      fw={600}
      opacity={o?.paneId ? undefined : 0.55}
      leftSection={dot}
      aria-current={on || undefined}
      onClick={() => pick(name)}
      data-settings-desk={name}
    >
      {label}
    </Button>
  );
}

/** A Desk's part: its rules and schedules (their sheets, over Settings: Back closes them), then its entry of config.json
 *  (settings/DeskSettings.tsx). A Desk the bridge hasn't taken up yet has the entry alone. */
function DeskPart({
  name,
  takeField,
  onAdded,
}: {
  name: string;
  takeField: () => SettingsField | null;
  onAdded: (name: string) => void;
}) {
  const o = useSyncExternalStore(subscribe, () => store.appState)?.orchestrators?.find((x) => x.name === name);
  const count = countText(o?.schedules ?? []);
  return (
    <>
      {o && (
        <Section title={`${orchestratorLabel(o)} · ${o.paneId ? 'running' : 'stopped'}`}>
          <LinkRow
            action="rules"
            label="Rules"
            hint="Your rules (local.md), over the built-in ones"
            value={o.headless.rulesStale && o.paneId ? 'not read yet' : ''}
            onClick={() => openRules(name)}
          />
          <LinkRow
            action="schedules"
            label="Schedules"
            hint="When it is woken up, and with what"
            value={count.text}
            danger={count.failing}
            onClick={() => openSchedules(name)}
          />
        </Section>
      )}
      <DeskSettings name={name} takeField={takeField} onAdded={onAdded} />
    </>
  );
}

function LinkRow({
  action,
  label,
  hint,
  value,
  danger,
  onClick,
}: {
  action: string;
  label: string;
  hint: string;
  value: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <UnstyledButton
      className="settings-row flex min-h-11 w-full items-center gap-3 border-b border-(--color-border) px-4 py-3.5 last:border-b-0 hover:bg-(--color-surface-2)"
      onClick={onClick}
      data-action={action}
    >
      <Text className="settings-row-label" flex={1} fz={15}>
        {label}
        <Text span display="block" fz={12} c="dimmed" data-hint>
          {hint}
        </Text>
      </Text>
      {value && (
        <Text className="settings-row-value" fz={13} c={danger ? 'blocked' : 'dimmed'}>
          {value}
        </Text>
      )}
      <Text c="dimmed" fz={20} lh={1} aria-hidden>
        &#8250;
      </Text>
    </UnstyledButton>
  );
}
