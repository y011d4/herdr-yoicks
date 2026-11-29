/** ui/Settings.tsx — #/settings (in ui/SettingsSheet.tsx): this device's notifications, the connection (the bridge,
 *  herdr and the last Claude Code check), the bridge's configuration (config.json, for every device: read from the
 *  bridge when the sheet opens, with what it masks; the keys it hasn't taken up yet, and its restart), sign-out and
 *  the app's version and build. */
import { Button, Group, Image, Paper, Stack, Switch, Text, TextInput } from '@mantine/core';
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { apiGet, apiPatch, apiPost, clearToken } from '../api.ts';
import { showToast, STORAGE_NOTIF } from '../notify.ts';
import { setAppState, store, subscribe } from '../store.ts';
import type { AppState, ClaudeCheck, ConfigEdit, ConfigResponse, ConfigSaved } from '../types.ts';
import { wsSignOut } from '../ws.ts';
import { orchestratorLabel, relativeTime } from './Dashboard.tsx';
import { confirmModal } from './Modals.tsx';

// The built JS file's content hash (assets/index-<hash>.js), shown here and in the prompt
// panel, so a stale cached bundle is immediately visible. 'dev' unbuilt.
export const BUILD = import.meta.url.match(/-([\w-]{8})\.js$/)?.[1] ?? 'dev';

// the browser's notification permission (Notification.permission; 'unavailable': no such API), in words
const PERMISSION: Record<string, string> = {
  default: 'Not asked yet', granted: 'Allowed', denied: 'Blocked — change it in the browser settings', unavailable: 'Not available in this browser',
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

// config.json's keys as the app names what they set
const KEY_NAMES: Record<string, string> = { host: 'the host', port: 'the port', notify_url: 'ntfy', pr_watch: 'the PR watch', orchestrators: 'the Homes', launch_profiles: 'the launch profiles' };

/** The bridge runs itself again (POST /api/bridge/restart), after a word on what that cuts: it takes config.json up.
 *  true once the bridge said yes. */
async function restartBridge(state: AppState | null): Promise<boolean> {
  const busy = (state?.orchestrators ?? []).filter((o) => o.headless.status === 'working' || o.headless.status === 'blocked').map(orchestratorLabel);
  const cut = busy.length ? `${busy.join(', ')} ${busy.length > 1 ? 'are' : 'is'} in the middle of a turn: it is cut short, and told so. ` : '';
  if (!(await confirmModal('Restart the bridge?', `${cut}The Homes that run are resumed on their sessions. The app reconnects in a few seconds.`, 'Restart', busy.length > 0))) return false;
  try {
    await apiPost('/api/bridge/restart');
    showToast('Restarting the bridge', 'The app reconnects in a few seconds');
    return true;
  } catch (err) {
    showToast('Could not restart the bridge', (err as Error).message);
    return false;
  }
}

/** The app's own link to the bridge (the State's `connected` is the bridge's to herdr). */
const useLink = (): boolean => useSyncExternalStore(subscribe, () => store.wsConnected);

/** What config.json has that the running bridge hasn't taken up (the State's configStale), and its restart; a
 *  changed host or port is the PC's to restart: the phone's way in goes through the old one. */
function ConfigStale({ state }: { state: AppState | null }) {
  const keys = state?.configStale ?? [];
  // a restart is on its way: no second one (it would cut the Homes just resumed) until the link has dropped and come
  // back, when the State says what is still to take up
  const [asked, setAsked] = useState(false);
  const link = useLink();
  useEffect(() => { if (!link) return () => setAsked(false); }, [link]);
  if (!keys.length) return null;
  const listen = keys.includes('host') || keys.includes('port');
  return (
    <Paper id="config-stale" withBorder radius={10} bg="dark.6" mb={20} px={16} py={12} className="border-(--color-blocked)">
      <Text fz={14}>{`config.json changed: ${keys.map((k) => KEY_NAMES[k] ?? k).join(', ')}. The bridge takes it up when it restarts.`}</Text>
      {listen
        ? <Text fz={13} c="dimmed" mt={6}>The host or port changed: restart it at the PC.</Text>
        : <Button id="btn-restart-bridge" variant="default" mt={10} h={36} fz={13} disabled={asked}
          onClick={() => { void restartBridge(state).then((yes) => { if (yes) setAsked(true); }); }}>{asked ? 'Restarting\u2026' : 'Restart the bridge\u2026'}</Button>}
    </Paper>
  );
}

type HomeFields = NonNullable<ConfigEdit['orchestrators']>[number];

const HOME_NAME = /^[A-Za-z0-9_-]{1,32}$/; // config.go's orchestratorNameRE: a directory's name, and the Home's route
/** Why a directory's path can't be saved ('' = it can; empty is "none"). */
const pathError = (path: string): string => (path === '' || path.startsWith('/') || path.startsWith('~/') ? '' : 'A path starting with / or ~/');

/** A Home's fields, under its row (or the last row, for a new one): its label and its env's two directories; a new
 *  one's name too, which then stays (its directory, its to-do list, its session and the app's own records go by it).
 *  Uncontrolled inputs, read on Save; what the bridge refuses shows under them. Move up and Move down (`moves`: which of
 *  them it has) save the fields as they are too, with its new place: what was typed isn't dropped by a move. */
function HomeEditor({ home, taken, locked, moves, onSave, onCancel, extra }:
  { home: HomeFields | null; taken: string[]; locked: boolean; moves?: { up: boolean; down: boolean };
    onSave: (h: HomeFields, move: -1 | 0 | 1) => Promise<string>; onCancel: () => void; extra?: ReactNode }) {
  const name = useRef<HTMLInputElement>(null);
  const label = useRef<HTMLInputElement>(null);
  const claude = useRef<HTMLInputElement>(null);
  const codex = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<{ name?: string; claude?: string; codex?: string; save?: string }>({});
  const [busy, setBusy] = useState(false);
  const save = async (move: -1 | 0 | 1 = 0): Promise<void> => {
    const h: HomeFields = { name: home?.name ?? name.current!.value.trim(), label: label.current!.value.trim(),
      claudeConfigDir: claude.current!.value.trim(), codexHome: codex.current!.value.trim() };
    const found = { name: home ? '' : !HOME_NAME.test(h.name) ? 'Letters, digits, - and _ (at most 32)' : taken.includes(h.name) ? 'There is a Home of that name' : '',
      claude: pathError(h.claudeConfigDir), codex: pathError(h.codexHome) };
    setErrors(found);
    if (found.name || found.claude || found.codex) return;
    setBusy(true);
    const failed = await onSave(h, move);
    if (failed) { setBusy(false); setErrors({ save: failed }); } // saved: the editor closes
  };
  const field = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, mb: 10 } as const;
  return (
    <div className="home-editor border-b border-(--color-border) bg-(--color-bg) px-4 py-3 last:border-b-0" data-home-editor={home?.name ?? ''}>
      {!home && <TextInput ref={name} label="Name" description="Its directory and its address in the app: it can't be changed later" placeholder="work" error={errors.name} data-field="name" {...field} />}
      <TextInput ref={label} label="Label" description="Its title in the app (empty: its name)" defaultValue={home?.label} maxLength={40} data-field="label" {...field} />
      <TextInput ref={claude} label="Claude account directory" description="CLAUDE_CONFIG_DIR (empty: the default account)" placeholder="~/.config/claude/work"
        defaultValue={home?.claudeConfigDir} error={errors.claude} data-field="claude" {...field} />
      <TextInput ref={codex} label="Codex home" description="CODEX_HOME, for its Codex workers (empty: none)" placeholder="~/.config/codex/work"
        defaultValue={home?.codexHome} error={errors.codex} data-field="codex" {...field} />
      {errors.save && <Text c="blocked" fz={13} mb={10} data-field="error">{errors.save}</Text>}
      <Group gap={10}>
        <Button h={36} px={18} fz={13} disabled={busy || locked} onClick={() => { void save(); }} data-action="home-save">{home ? 'Save' : 'Add'}</Button>
        <Button h={36} px={18} fz={13} variant="default" onClick={onCancel} data-action="home-cancel">Cancel</Button>
      </Group>
      {(moves || extra) && (
        <Group gap={10} mt={12} className="border-t border-(--color-border) pt-3">
          {moves && <Button variant="default" h={36} px={12} fz={13} disabled={busy || locked || !moves.up} onClick={() => { void save(-1); }} data-action="home-up">Move up</Button>}
          {moves && <Button variant="default" h={36} px={12} fz={13} disabled={busy || locked || !moves.down} onClick={() => { void save(1); }} data-action="home-down">Move down</Button>}
          {extra}
        </Group>
      )}
    </div>
  );
}

/** config.json as the bridge reads it (GET /api/config; read again when what waits for a restart changes, once the
 *  app's link to the bridge is back, and after each save), and its form: the Homes (a label, the two directories of its env, their order,
 *  one more, one fewer), the PR watch and the periodic check. Each change is saved at once over the file as read
 *  (PATCH /api/config with its rev): one made on the PC meanwhile shows the file again instead. The rest is read only:
 *  how the bridge is reached and the launch profiles are the PC's to change. */
function Config({ state }: { state: AppState | null }) {
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [error, setError] = useState('');
  const [read, setRead] = useState(0); // counts the reads asked for after a save
  // the Home on edit ('+': a new one), and the file's rev as its fields were filled in: its save is over that file, so
  // a read that brings another one in under it (an edit at the PC, another device's) makes it a conflict, not a loss
  const [editing, setEditing] = useState<{ name: string; rev: string } | null>(null);
  const [busy, setBusy] = useState(false); // a save, until the read that follows it has landed: no change over the old rev
  // the read a save asked for (`read` then), and whether its PATCH is still out: a read begun before lets nothing go
  const hold = useRef({ read: 0, patching: false });
  const stale = (state?.configStale ?? []).join();
  const link = useLink();
  useEffect(() => {
    let gone = false;
    const free = (): void => { if (!hold.current.patching && read >= hold.current.read) setBusy(false); };
    apiGet<ConfigResponse>('/api/config').then((c) => { if (!gone) { setConfig(c); setError(''); free(); } },
      (err: Error) => { if (!gone) { setError(err.message); free(); } });
    return () => { gone = true; };
  }, [stale, link, read]);
  if (!config) return error ? <Section title="Bridge"><Row label="config.json" value={error} /></Section> : null;
  const { listen } = config;
  const from = [listen.hostFrom === 'env' ? 'host' : '', listen.portFrom === 'env' ? 'port' : ''].filter(Boolean).join(' and ');
  const editable = !config.problem;
  // as the form has them: a label that is only the name's stand-in is none
  const homes: HomeFields[] = config.orchestrators.map((o) => ({ name: o.name, label: o.label === o.name ? '' : o.label, claudeConfigDir: o.claudeConfigDir, codexHome: o.codexHome }));
  const running = (name: string): boolean => !!state?.orchestrators?.find((o) => o.name === name)?.paneId;

  /** Saves `change` over the file of `rev` (as read now, or as an editor's fields were filled in); '' when saved, else
   *  why not. A file changed meanwhile is shown again. `close`: the editor's own save, which closes it; any other save
   *  leaves an open editor as it is, on the new rev. */
  const save = async (change: Omit<ConfigEdit, 'baseRev'>, rev = config.rev, close = false): Promise<string> => {
    setBusy(true);
    hold.current.patching = true;
    const reread = (): void => { // busy until that read lands
      hold.current = { read: read + 1, patching: false };
      setRead(read + 1);
    };
    try {
      const saved = await apiPatch('/api/config', { baseRev: rev, ...change }) as ConfigSaved;
      // an open editor goes on from the new rev only when its fields were of the file this save went over: one already
      // behind (a file read in under it) stays behind, and its own save is told so
      setEditing((e) => (close || !e ? null : e.rev === rev ? { ...e, rev: saved.rev } : e));
      reread();
      return '';
    } catch (err) {
      const e = err as Error & { code?: string };
      if (e.code !== 'conflict') { hold.current.patching = false; setBusy(false); return e.message; }
      showToast('config.json changed on the PC', 'It is shown as it is now: make the change again');
      setEditing(null);
      reread();
      return '';
    }
  };
  const toggle = async (change: Omit<ConfigEdit, 'baseRev'>): Promise<void> => {
    const failed = await save(change);
    if (failed) showToast('Could not save config.json', failed);
  };
  /** An editor's save: its Home's fields in the others' place, moved by `move`, over the file it was opened on. */
  const saveHome = (h: HomeFields, move: -1 | 0 | 1): Promise<string> => {
    const next = homes.some((x) => x.name === h.name) ? homes.map((x) => (x.name === h.name ? h : x)) : [...homes, h];
    const i = next.findIndex((x) => x.name === h.name);
    if (move && next[i + move]) [next[i], next[i + move]] = [next[i + move], next[i]];
    return save({ orchestrators: next }, editing?.rev, true);
  };
  const remove = async (name: string): Promise<void> => {
    if (!(await confirmModal(`Take ${name} out of config.json?`,
      'Its directory with its rules (local.md), its to-do list and its session stay on disk: the same name added again brings it back. It leaves the app when the bridge restarts.',
      'Take out', true))) return;
    const failed = await save({ orchestrators: homes.filter((h) => h.name !== name) }, config.rev, true);
    if (failed) showToast('Could not save config.json', failed);
  };

  return (
    <>
      <Section title="Homes">
        {config.orchestrators.map((o, i) => (
          <Fragment key={o.name}>
            <Stack className="settings-row border-b border-(--color-border) px-4 py-3 last:border-b-0" gap={2} data-home={o.name}>
              <Group gap={8} wrap="nowrap">
                <Text fz={15} flex={1} truncate>{o.label || o.name}{o.label && o.label !== o.name ? <Text span c="dimmed" fz={13}>{` ${o.name}`}</Text> : null}</Text>
                {editable && editing?.name !== o.name && <Button variant="default" h={32} px={12} fz={13} disabled={busy} onClick={() => setEditing({ name: o.name, rev: config.rev })} data-action="home-edit">Edit</Button>}
              </Group>
              <Text fz={13} c="dimmed" className="wrap-anywhere">{o.claudeConfigDir || 'the default account'}</Text>
              {o.codexHome && <Text fz={12} c="dimmed">{`Codex home ${o.codexHome}`}</Text>}
              {o.otherEnv.length > 0 && <Text fz={12} c="dimmed">{`env ${o.otherEnv.join(', ')}`}</Text>}
              {o.problem && <Text fz={12} c="blocked">{o.problem}</Text>}
            </Stack>
            {editing?.name === o.name && (
              <HomeEditor home={homes[i]} taken={[]} locked={busy} moves={{ up: i > 0, down: i < homes.length - 1 }} onCancel={() => setEditing(null)} onSave={saveHome}
                extra={(
                  <Button variant="default" h={36} px={12} fz={13} c="blocked" disabled={busy || homes.length === 1 || running(o.name)} onClick={() => { void remove(o.name); }}
                    data-action="home-remove">{running(o.name) ? 'Stop it to take it out' : 'Take out of config…'}</Button>
                )} />
            )}
          </Fragment>
        ))}
        {editable && (editing?.name === '+'
          ? <HomeEditor home={null} taken={homes.map((h) => h.name)} locked={busy} onCancel={() => setEditing(null)} onSave={saveHome} />
          : <Row><Button id="btn-home-add" variant="default" fullWidth fw={400} fz={14} disabled={busy} onClick={() => setEditing({ name: '+', rev: config.rev })}>Add a Home</Button></Row>)}
      </Section>

      <Section title="Bridge">
        <Row label="PR watch" hint="Each minute your gh asks GitHub about the PRs on the Homes' to-do lists">
          <Switch id="config-pr-watch" className="toggle" size="lg" withThumbIndicator={false} aria-label="PR watch" checked={config.prWatch} disabled={!editable || busy}
            onChange={(e) => { void toggle({ prWatch: e.currentTarget.checked }); }} />
        </Row>
        <Row label="Periodic Claude Code check" hint="The hourly timer's check of Claude Code for the Homes">
          <Switch id="config-canary" className="toggle" size="lg" withThumbIndicator={false} aria-label="Periodic Claude Code check" checked={config.canary} disabled={!editable || busy}
            onChange={(e) => { void toggle({ canary: e.currentTarget.checked }); }} />
        </Row>
        <Row label="ntfy" value={config.notifyUrl ? `${config.notifyUrl.origin || 'set'}/••••` : 'Off'} valueId="config-ntfy" />
        <Row label="Public URL" value={config.publicUrl || 'Not set (Tailscale is found by itself)'} />
        <Row label="Listens on" value={`${listen.host}:${listen.port}${from ? ` (${from} from the environment)` : ''}`} />
      </Section>

      <Section title="Launch profiles">
        {config.launchProfiles.map((p) => <Row key={p.name} label={p.name} value={p.argv.join(' ')} />)}
      </Section>
      <Text id="config-note" fz={12} c="dimmed" px={4} mt={-10} mb={20}>
        {config.problem || 'config.json, the same for every device. ntfy, the public URL, the address and the launch profiles are changed at the PC; ntfy’s address is never shown, nor an env value.'}
      </Text>
    </>
  );
}

export function Settings({ onSignedOut }: { onSignedOut: () => void }) {
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const [notif, setNotif] = useState(() => localStorage.getItem(STORAGE_NOTIF) === 'true');
  const [permission, setPermission] = useState(() => typeof Notification !== 'undefined' ? Notification.permission : 'unavailable');
  const [cache, setCache] = useState<string | null>(null);

  // The SW's cache (sw.js, generated by the build): a CSS-only change keeps BUILD but
  // renames the cache, so this tells whether the phone has the new build. caches.keys()
  // lists in creation order: the newest is a just-deployed build's, whose SW may still be
  // installing; controllerchange (that SW taking over) shows it again.
  useEffect(() => {
    const show = (): void => {
      (typeof caches === 'undefined' ? Promise.resolve([]) : caches.keys()).then(
        (keys) => setCache(keys.map((key) => /^herdr-yoicks-([0-9a-f]{8})$/.exec(key)?.[1]).filter(Boolean).at(-1) ?? '-'),
        () => setCache('-'));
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
    <div id="screen-settings" className="flex-1 overflow-y-auto px-4 pt-4 pb-[calc(var(--safe-bottom)+16px)]">
      <ConfigStale state={state} />
      <Section title="Notifications">
        <Row label="Enable notifications">
          <Switch id="toggle-notif" className="toggle" size="lg" withThumbIndicator={false} aria-label="Enable notifications" checked={notif} onChange={(e) => setNotifications(e.currentTarget.checked)} />
        </Row>
        <Row label="Permission status" value={PERMISSION[permission] ?? permission} valueId="notif-permission" />
      </Section>

      <Section title="Connection">
        <Row label="Bridge URL" value={`${location.protocol}//${location.host}`} />
        <Row label="herdr version" value={`${state?.herdr?.version ?? '—'}${state?.herdr?.protocol == null ? '' : ` (protocol ${state.herdr.protocol})`}`} />
        <Row label="Claude Code check" value={claudeCheckText(state?.claudeCheck ?? null, Date.now())} valueId="claude-check" />
      </Section>

      <Config state={state} />

      <Section title="Account">
        <Row><Button id="btn-clear-token" variant="default" fullWidth fw={400} fz={14} c="blocked" onClick={signOut}>Clear token &amp; sign out</Button></Row>
      </Section>

      <Section title="About">
        <Row><Image src="/icons/lockup.svg" alt="Yoicks" h={28} w="auto" /></Row>
        <Row label="App version" value={`${state?.version ?? '—'} (${BUILD})${cache === null ? '' : ` cache ${cache}`}`} valueId="app-version" />
      </Section>
    </div>
  );
}

/** A group of rows on the surface, under its title in small capitals. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper className="settings-section overflow-hidden" withBorder radius={10} bg="dark.7" mb={20}>
      <Text className="settings-section-title border-b border-(--color-border)" px={16} py={10} bg="dark.6" fz={11} fw={600} c="dimmed" tt="uppercase" lts="0.08em">
        {title}
      </Text>
      {children}
    </Paper>
  );
}

/** A row: its label at the left, its value (or what is given) at the right; a rule between rows. The class names
 *  are the hooks e2e reads the rows by. */
function Row({ label, hint, value, valueId, children }: { label?: string; hint?: string; value?: string; valueId?: string; children?: ReactNode }) {
  return (
    <Group className="settings-row min-h-11 border-b border-(--color-border) px-4 py-3.5 last:border-b-0" gap={12} wrap="nowrap">
      {label ? <Text className="settings-row-label" flex={1} fz={15}>{label}{hint ? <Text span display="block" fz={12} c="dimmed" data-hint>{hint}</Text> : null}</Text> : null}
      {value !== undefined ? <Text className="settings-row-value" id={valueId} fz={13} c="dimmed">{value}</Text> : null}
      {children}
    </Group>
  );
}
