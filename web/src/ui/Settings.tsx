/** ui/Settings.tsx — #/settings (in ui/SettingsSheet.tsx): this device's notifications, the connection (the bridge,
 *  herdr and the last Claude Code check), the bridge's own configuration (config.json's keys that are no Home's, for
 *  every device: read from the bridge when the sheet opens, with what it masks; the keys it hasn't taken up yet, and
 *  its restart), sign-out and the app's version and build. A Home's own settings are with that Home, in its ⋮
 *  (ui/HomeSettings.tsx). */
import { Button, Group, Image, Paper, Switch, Text, TextInput } from '@mantine/core';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { clearToken } from '../api.ts';
import { showToast, STORAGE_NOTIF } from '../notify.ts';
import { setAppState, store, subscribe } from '../store.ts';
import type { AppState, ClaudeCheck, ConfigEdit } from '../types.ts';
import { wsSignOut } from '../ws.ts';
import { ConfigStale, useConfig } from './Config.tsx';
import { relativeTime } from './Dashboard.tsx';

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

/** config.json's public_url, where the Connect phone QR points: shown as it is (whoever is connected knows it), changed
 *  in a field under its row. The bridge checks it (http(s), no user, no ? or #) and tells the PC with the address: the
 *  token goes wherever this says. `onSave`: why it couldn't be saved, or ''. */
function PublicUrl({ value, locked, onSave }: { value: string; locked: boolean; onSave: (url: string) => Promise<string> }) {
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
      <Group className="settings-row min-h-11 border-b border-(--color-border) px-4 py-3.5 last:border-b-0" gap={12} wrap="nowrap">
        <div className="min-w-0 flex-1">
          <Text className="settings-row-label" fz={15}>Public URL</Text>
          <Text id="config-public-url" fz={13} c="dimmed" className="wrap-anywhere">{value || 'Not set (Tailscale is found by itself)'}</Text>
        </div>
        {!open && <Button id="btn-public-url" variant="default" h={32} px={12} fz={13} disabled={locked} onClick={() => { setError(''); setOpen(true); }}>Edit</Button>}
      </Group>
      {open && (
        <div id="public-url-editor" className="settings-row border-b border-(--color-border) bg-(--color-bg) px-4 py-3">
          <TextInput ref={input} aria-label="Public URL" description="Where the Connect phone QR points: the token goes to this address. Empty: none" placeholder="https://pc.example.ts.net"
            defaultValue={value} error={error} type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} mb={10} data-field="public-url" />
          <Group gap={10}>
            <Button h={36} px={18} fz={13} disabled={busy || locked} onClick={() => { void save(); }} data-action="public-url-save">Save</Button>
            <Button h={36} px={18} fz={13} variant="default" onClick={() => setOpen(false)} data-action="public-url-cancel">Cancel</Button>
          </Group>
        </div>
      )}
    </>
  );
}

/** The bridge's own keys of config.json (useConfig), and their form: the PR watch and the periodic check, each saved at
 *  once over the file as read, and the public URL. The rest is read only: ntfy, what the bridge listens on and the
 *  launch profiles are the PC's to change. The Homes aren't here: each has its settings in its own ⋮. */
function Config({ state }: { state: AppState | null }) {
  const { config, error, busy, save } = useConfig(state);
  if (!config) return error ? <Section title="Bridge"><Row label="config.json" value={error} /></Section> : null;
  const { listen } = config;
  const from = [listen.hostFrom === 'env' ? 'host' : '', listen.portFrom === 'env' ? 'port' : ''].filter(Boolean).join(' and ');
  const editable = !config.problem;
  const toggle = async (change: Omit<ConfigEdit, 'baseRev'>): Promise<void> => {
    const { failed } = await save(change);
    if (failed) showToast('Could not save config.json', failed);
  };
  return (
    <>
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
        <PublicUrl value={config.publicUrl} locked={!editable || busy} onSave={async (publicUrl) => (await save({ publicUrl })).failed} />
        <Row label="Listens on" value={`${listen.host}:${listen.port}${from ? ` (${from} from the environment)` : ''}`} />
      </Section>

      <Section title="Launch profiles">
        {config.launchProfiles.map((p) => <Row key={p.name} label={p.name} value={p.argv.join(' ')} />)}
      </Section>
      <Text id="config-note" fz={12} c="dimmed" px={4} mt={-10} mb={20}>
        {config.problem || 'config.json, the same for every device. A Home’s own settings are in its ⋮ (Home settings…). ntfy, the address and the launch profiles are changed at the PC; ntfy’s address is never shown.'}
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
export function Section({ title, children }: { title: string; children: ReactNode }) {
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
export function Row({ label, hint, value, valueId, children }: { label?: string; hint?: string; value?: string; valueId?: string; children?: ReactNode }) {
  return (
    <Group className="settings-row min-h-11 border-b border-(--color-border) px-4 py-3.5 last:border-b-0" gap={12} wrap="nowrap">
      {label ? <Text className="settings-row-label" flex={1} fz={15}>{label}{hint ? <Text span display="block" fz={12} c="dimmed" data-hint>{hint}</Text> : null}</Text> : null}
      {value !== undefined ? <Text className="settings-row-value" id={valueId} fz={13} c="dimmed">{value}</Text> : null}
      {children}
    </Group>
  );
}
